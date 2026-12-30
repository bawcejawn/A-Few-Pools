// AB-100: the alerts worker's own read-only contract watch (workers/alerts/chain-watch.mjs). While the bot is off, any
// upgrade announcement, code upload or owner change on the pool, Baskets or Votes must still reach the inbox.
import test from 'node:test';
import assert from 'node:assert';
import fs from 'node:fs';
import { createHash } from 'node:crypto';
import { TARGETS, RPCS, ENTRY, CHAIN, changes, look, base58, unbase58, fields } from '../../workers/alerts/chain-watch.mjs';
import * as worker from '../../workers/alerts/worker.mjs';

const root = new URL('../../', import.meta.url);
const text = f => fs.readFileSync(new URL(f, root), 'utf8');
const T0 = Date.parse('2026-12-22T15:00:00Z'), MIN = 60e3;
const OWNER = '1AWBxG97KSXZmeYKRTX8LnCRY9g3R8wjSU', THIEF = '1KoxeNMCRjwYTmigXYrmmpXr7Gt3z7L4dL';
const [POOL, BASKETS, VOTES] = TARGETS.map(t => t.contract);

// a tiny protobuf writer, only for the fake chain
const unb58 = s => Buffer.from(unbase58(s));
const vint = n => { const o = []; n = BigInt(n); do { let b = Number(n & 127n); n >>= 7n; if (n) b |= 128; o.push(b); } while (n); return Buffer.from(o); };
const msg = o => Buffer.concat(Object.entries(o).filter(([, v]) => v !== '' && v !== 0).map(([k, v]) => (typeof v === 'string' ? Buffer.concat([vint(k * 8 + 2), vint(unb58(v).length), unb58(v)]) : Buffer.concat([vint(k * 8), vint(v)]))));

// a chain with our four contracts; both nodes answer from it unless listed in `down`
function fakeChain() {
  const c = { down: new Set(), old: new Set(), height: 1000, now: T0, calls: [], hist: Object.fromEntries([OWNER, ...TARGETS.map(t => t.contract)].map(a => [a, []])), meta: {}, state: {} };
  TARGETS.forEach((t, i) => { c.meta[t.contract] = { f: true }; c.state[t.contract] = { owner: OWNER, pending: '', announced: 0 }; });
  c.code = (id, n) => { c.meta[id].hash = Buffer.concat([Buffer.from([0x12, 0x20]), Buffer.alloc(32, n)]); };
  TARGETS.forEach((t, i) => c.code(t.contract, i + 1));
  c.add = (who, trx) => { const h = c.hist[who] = c.hist[who] || []; h.push({ seq_num: String(h.length), trx: { receipt: {}, ...trx } }); };
  c.event = (who, source, name, extra = {}) => c.add(who, { transaction: { id: txid(name + c.hist[who].length), operations: [] }, receipt: { events: [{ source, name }], ...extra } });
  c.upload = (who, id) => c.add(who, { transaction: { id: txid('up' + who + c.hist[who].length), operations: [{ upload_contract: { contract_id: id } }] } });
  for (let i = 0; i < 60; i++) c.add(OWNER, { transaction: { id: '0xold' + i, operations: [] } });
  c.fetch = async (url, { body }) => {
    const { method, params: p } = JSON.parse(body); c.calls.push(method);
    if (c.down.has(url)) throw new Error('down');
    const ok = result => ({ json: async () => ({ jsonrpc: '2.0', id: 1, result }) });
    if (method === 'chain.get_head_info') return ok({ head_topology: { height: String(c.old.has(url) ? 5 : c.height) }, head_block_time: String(c.stuck && c.stuck.has(url) ? c.now - 3600e3 : c.now - 3000) });
    if (method === 'chain.invoke_system_call') {
      assert.equal(p.name, 'get_contract_metadata');
      const m = c.meta[base58(Buffer.from(p.args, 'base64url').subarray(2))], f = m.f ? [24, 1, 32, 1, 40, 1] : [];
      const o = Buffer.concat([Buffer.from([10, m.hash.length]), m.hash, Buffer.from(f)]);
      return ok({ value: Buffer.concat([Buffer.from([10, o.length]), o]).toString('base64url') });
    }
    if (method === 'chain.read_contract') {
      const s = c.state[p.contract_id], t = TARGETS.find(x => x.contract === p.contract_id), of = Object.keys(ENTRY).find(k => ENTRY[k] === p.entry_point);
      const v5 = x => { if ((s.version || 4) < 5) throw new Error('v4 has no such method'); return x; };
      const out = { get_owner: () => msg({ 1: s.owner }), get_pending_owner: () => msg({ 1: s.pending }), get_upgrade: () => msg({ 1: s.announced }), get_settings: () => msg({ 1: s.owner, [t.pendingField]: s.pending }),
        get_version: () => msg({ 1: s.version || 4 }), get_fee_settings: () => msg({ 1: s.fee || OWNER, 2: s.fee || OWNER }), get_paused: () => msg({ 1: s.paused ? 1 : 0 }),
        get_pending_fee_settings: () => v5(msg(s.nextFee ? { 1: s.nextFee, 2: s.nextFee, 3: T0, 4: T0 + 7 * 864e5 } : {})), get_share_lock: () => v5(msg({ 1: s.lock || '' })),
        get_pending_share_lock: () => v5(msg(s.nextLock ? { 1: s.nextLock, 2: T0, 3: T0 + 7 * 864e5 } : {})), get_guardian: () => v5(msg({ 1: s.guardian || '' })) }[of]();
      return ok(out.length ? { result: out.toString('base64url') } : {});
    }
    if (method === 'account_history.get_account_history') {
      const h = c.hist[p.address] || [];
      return ok({ values: p.ascending ? h.slice(Number(p.seq_num), Number(p.seq_num) + Math.min(50, p.limit)) : h.slice(-p.limit).reverse() });
    }
    throw new Error('unexpected call ' + method);
  };
  return c;
}

const txid = s => '0x1220' + createHash('sha256').update(s).digest('hex');
class FakeMsg { constructor(from, to, raw) { this.raw = raw; } }
const body = raw => Buffer.from(raw.split('\r\n\r\n')[1], 'base64').toString('utf8').replace(/\r\n/g, '\n');
const subject = raw => /Subject: ((?:=\?UTF-8\?B\?[^?]+\?=(?:\r\n )?)+)/.exec(raw)[1].split('\r\n ').map(w => Buffer.from(w.slice(10, -2), 'base64').toString('utf8')).join('');
function setup() {
  const chain = fakeChain(), sent = [], data = new Map();
  const ctx = { storage: { get: async k => structuredClone(data.get(k)), put: async (k, v) => { data.set(k, structuredClone(v)); } } };
  const box = new worker.AlertLimiter(ctx), call = (p, v) => box.fetch(new Request('https://limiter' + p, { method: 'POST', body: JSON.stringify(v ?? null) }));
  const lim = { take: async b => (await call('/take?b=' + b)).ok, refund: async b => { await call('/refund?b=' + b); }, get: async k => (await call('/get?k=' + k)).json(), put: async (k, v) => { assert.ok((await call('/put?k=' + k, v)).ok, 'stored'); } };
  const env = { ALERT_TO: 'owner@example.com', ALERT_FROM: 'bot-alerts@afewpools.com', EMAIL: { send: async m => { if (env.broken) throw new Error('mail down'); sent.push(m.raw); } } };
  const deps = { EmailMessage: FakeMsg, limiter: () => lim, fetch: chain.fetch };
  let now = T0;
  return { chain, sent, env, deps, lim, run: (at = (now += 5 * MIN)) => { chain.now = at; chain.height += 100; return worker.chainCheck(env, deps, at); } };
}

test('the first run says the watch is on, with each code hash and owner; then silence while nothing changes', async () => {
  const s = setup();
  await s.run();
  assert.equal(s.sent.length, 1);
  assert.match(subject(s.sent[0]), /Contract watch is ON/);
  for (const t of TARGETS) assert.ok(body(s.sent[0]).includes(t.contract), t.name);
  assert.ok(body(s.sent[0]).includes('01'.repeat(32)) && body(s.sent[0]).includes(OWNER));
  for (let i = 0; i < 20; i++) await s.run();
  assert.equal(s.sent.length, 1);
});

test('AB-100: an announcement, a code change, a flag change and an owner change or proposal on each contract is emailed', async () => {
  for (const [id, name] of [[POOL, 'Pool'], [BASKETS, 'Baskets'], [VOTES, 'Roadmap votes']]) {
    const s = setup(); await s.run(); const st = s.chain.state[id];
    const next = async re => { const n = s.sent.length; await s.run(); assert.equal(s.sent.length, n + 1, `${name} ${re}`); assert.match(subject(s.sent.at(-1)), re); assert.ok(subject(s.sent.at(-1)).includes(name)); };
    st.announced = T0; await next(/ALERT: .*upgrade ANNOUNCED/); assert.match(body(s.sent.at(-1)), /Dec 22, 2026, 10:00.AM New York time/);
    st.announced = 0; await next(/announcement closed/);
    s.chain.code(id, 99); await next(/ALERT: .*CODE CHANGED/); assert.ok(body(s.sent.at(-1)).includes('63'.repeat(32)));
    s.chain.meta[id].f = false; await next(/permission flags changed/);
    st.pending = THIEF; await next(/a new owner is proposed/); assert.ok(body(s.sent.at(-1)).includes(THIEF));
    s.chain.hist[THIEF] = []; s.chain.add(THIEF, { transaction: { id: '0xt', operations: [] } });
    st.pending = ''; st.owner = THIEF; await next(/ALERT: .*OWNER CHANGED/);
    await s.run(); assert.equal(s.sent.length, 7, 'each change once');
  }
});

test('announce + upload + put back between two runs is still seen, from the owner wallet\'s history', async () => {
  const s = setup(); await s.run();
  s.chain.event(OWNER, POOL, 'pool.upgrade_event'); s.chain.upload(OWNER, POOL); s.chain.upload(OWNER, POOL);
  await s.run();
  assert.equal(s.sent.length, 2, 'one email for the whole run');
  assert.match(subject(s.sent[1]), /ALERT: new code UPLOADED to Pool \(and 2 more\)/, 'the upload is named first');
  await s.run(); assert.equal(s.sent.length, 2);
  // a refused upload, another contract's upload and other events are not alerts
  s.chain.add(OWNER, { transaction: { id: txid('r'), operations: [{ upload_contract: { contract_id: POOL } }] }, receipt: { reverted: true } });
  s.chain.upload(OWNER, THIEF); s.chain.event(OWNER, POOL, 'pool.swap_event'); s.chain.event(OWNER, THIEF, 'pool.owner_event');
  await s.run(); assert.equal(s.sent.length, 2);
});

test('an upload paid by the new owner in the same gap as the handover, and the old owner\'s last moves, are both seen', async () => {
  const s = setup(); await s.run();
  s.chain.event(OWNER, POOL, 'pool.owner_event'); s.chain.hist[THIEF] = []; s.chain.upload(THIEF, POOL);
  s.chain.state[POOL].owner = THIEF;
  await s.run();
  const b = body(s.sent[1]);
  assert.match(b, /Pool OWNER CHANGED/); assert.match(b, /Pool owner change proposed or completed/); assert.match(b, /new code UPLOADED to Pool/);
});

test('a refused or failed email is tried again on the next run: nothing is marked as told before it went out', async () => {
  const s = setup(); await s.run();
  s.chain.state[POOL].announced = T0; s.chain.event(OWNER, POOL, 'pool.upgrade_event');
  s.env.broken = true; await s.run(); await s.run(); assert.equal(s.sent.length, 1);
  s.env.broken = false; await s.run(); assert.equal(s.sent.length, 2); assert.match(body(s.sent[1]), /upgrade ANNOUNCED[\s\S]*announced, cancelled or used/);
  // the allowance is used up: also held until there is room
  s.chain.state[POOL].announced = 0; const take = s.lim.take; s.lim.take = async () => false;
  await s.run(); assert.equal(s.sent.length, 2); s.lim.take = take; await s.run(); assert.equal(s.sent.length, 3);
});

test('one contract that can\'t be read never hides another; no old news after an outage; a dead watch is emailed', async () => {
  const s = setup(); await s.run();
  const good = s.chain.meta[BASKETS]; s.chain.meta[BASKETS] = { hash: Buffer.alloc(0) }; s.chain.state[POOL].announced = T0;
  await s.run(); assert.match(subject(s.sent[1]), /Pool upgrade ANNOUNCED/);
  assert.deepEqual((await s.lim.get('contracts')).failing, ['Baskets']);
  s.chain.meta[BASKETS] = good; await s.run(); assert.equal(s.sent.length, 2);
  s.chain.down.add(RPCS[0]); s.chain.state[VOTES].announced = T0; await s.run(); assert.match(subject(s.sent[2]), /Roadmap votes upgrade ANNOUNCED/, 'the second node is used');
  s.chain.down.add(RPCS[1]); const okAt = (await s.lim.get('contracts')).okAt;
  await s.run(okAt + CHAIN.staleMs + MIN); assert.equal(s.sent.length, 3, 'unreadable is not a change');
  const cron = await worker.cronCheck(s.env, s.deps, okAt + CHAIN.staleMs + MIN);
  assert.ok(cron.includes('chain')); assert.ok(s.sent.some(r => /Contract watch is NOT working/.test(subject(r))));
  s.chain.down.clear(); const n = s.sent.length; await s.run(okAt + CHAIN.staleMs + 6 * MIN); assert.equal(s.sent.length, n);
});

test('a first run that could not read an owner does not report old uploads later; a node a little behind repeats nothing', async () => {
  const s = setup(); s.chain.upload(OWNER, POOL);
  const st = s.chain.state; s.chain.state = {}; await s.run(); s.chain.state = st; await s.run();
  assert.ok(!s.sent.some(r => /ALERT/.test(subject(r))));
  s.chain.upload(OWNER, POOL); await s.run(); const n = s.sent.length; assert.match(subject(s.sent.at(-1)), /UPLOADED/);
  const h = s.chain.hist[OWNER]; s.chain.hist[OWNER] = h.slice(0, -30); await s.run();
  assert.deepEqual((await s.lim.get('contracts')).failing, ['owner history'], 'an index that is behind is not a good check'); s.chain.hist[OWNER] = h; await s.run();
  assert.equal(s.sent.length, n);
});

test('it only reads: four public read calls, no key, and no caller can use its allowance or its notes', async () => {
  const s = setup(); await s.run();
  assert.deepEqual([...new Set(s.chain.calls)].sort(), ['account_history.get_account_history', 'chain.get_head_info', 'chain.invoke_system_call', 'chain.read_contract']);
  assert.doesNotMatch(text('workers/alerts/chain-watch.mjs'), /submit_transaction|broadcast|privateKey|(bot|pause|alert)\.key|env\./);
  const src = text('workers/alerts/worker.mjs');
  assert.doesNotMatch(src.slice(src.indexOf('export async function handle'), src.indexOf('export async function cronCheck')), /'chain'/);
});

test('it watches the live contracts the site uses, with the real entry points, on the 5-minute cron', () => {
  const cfg = text('js/pools-config.js'), abi = f => JSON.parse(text(f)).methods, w = {};
  for (const c of [POOL, BASKETS, VOTES]) assert.ok(cfg.includes(`'${c}'`), c);
  new Function('window', text('js/poolabi.js'))(w);
  const pool = Object.values(w)[0].methods, b = abi('bot/src/baskets-abi.json'), v = abi('bot/src/votes-abi.json');
  for (const [k, m] of [['get_owner', pool], ['get_pending_owner', pool], ['get_upgrade', pool], ['get_upgrade', b], ['get_upgrade', v], ['get_settings', b], ['get_settings', v]]) assert.equal(Number(m[k].entry_point ?? m[k]['entry-point']), ENTRY[k], k);
  const toml = text('workers/alerts/wrangler.toml');
  assert.ok(toml.includes(`crons = ["*/30 * * * *", "*/5 * * * *"]`));
  assert.match(text('workers/alerts/worker.mjs'), /^const CHAIN_CRON = '\*\/5 \* \* \* \*';$/m);
  assert.match(text('workers/alerts/worker.mjs'), /event\.cron === CHAIN_CRON\) ctx\.waitUntil\(chainCheck\(/);
  assert.equal(base58(unbase58(OWNER)), OWNER);
  assert.throws(() => fields(Uint8Array.from([10, 25, 1])), /bad protobuf/);
});

test('a real node answer for the live pool is read right (recorded 2026-12-21)', async () => {
  const real = { 'chain.invoke_system_call': { value: 'CioKIhIgqM8aVI3hdQSEcU-i1V_ofq9lHzNsV2byp9veCABjjH8YASABKAE=' } };
  const s = setup(), rpc = async (method, params) => real[method] || (await (await s.chain.fetch(RPCS[0], { body: JSON.stringify({ method, params }) })).json()).result;
  const { window: _, switches: __, ...now } = (await look(rpc, TARGETS[0])).now;
  assert.deepEqual(now, { code: 'a8cf1a548de1750484714fa2d55fe87eaf651f336c5766f2a7dbde0800638c7f', flags: '111', owner: OWNER, pending: '', announced: '0' });
});

test('the v5 runbook switches the delay on, and proves it with status, before it unpauses', () => {
  const doc = text('docs/pool-v5-upload.md'), deploy = text('contracts/pool/deploy.js');
  const at = s => { const i = doc.indexOf(s); assert.ok(i > 0, s); return i; };
  const order = ['pause swaps and deposits', '"Announce upgrade"', 'Plug in the contract key stick', 'deploy.js upgrade', 'Unplug the key stick now', '"Send prepared upgrade"', 'deploy.js confirm', 'enable_upgrade_delay', 'Prove it is ON', 'If the delay does not say ON, do not unpause', 'Unpause only now'].map(at);
  assert.deepEqual(order, [...order].sort((a, b) => a - b));
  for (const s of ['upgrade delay (48 h up to v4, 24 h from v5): ', 'ON (for good)', 'Paused: ', 'PREFLIGHT OK', 'CONFIRMED', 'POOL_KEY']) { at(s); assert.ok(deploy.includes(s), 'deploy.js prints or reads: ' + s); }
});

test('review 1: new code that no longer answers get_owner or get_upgrade is still reported at once, and stays "failing"', async () => {
  for (const id of [POOL, BASKETS, VOTES]) {
    const s = setup(); await s.run();
    s.chain.code(id, 99); s.chain.state[id] = null; await s.run();
    assert.equal(s.sent.length, 2); assert.match(subject(s.sent[1]), /CODE CHANGED/);
    assert.equal((await s.lim.get('contracts')).failing.length, 1);
    await s.run(); assert.equal(s.sent.length, 2, 'once');
  }
});

test('review 1: an upload listed only in the contract\'s own history is seen; one listed in both places is told once', async () => {
  const s = setup(); await s.run();
  s.chain.upload(POOL, POOL); s.chain.upload(POOL, POOL); await s.run();
  assert.match(subject(s.sent[1]), /new code UPLOADED to Pool \(and 1 more\)/);
  const trx = { transaction: { id: txid('both'), operations: [{ upload_contract: { contract_id: POOL } }] } };
  s.chain.add(POOL, trx); await s.run(); s.chain.add(OWNER, trx); await s.run();
  assert.equal(s.sent.length, 3); assert.equal(subject(s.sent[2]), '[A Few Pools bot] ALERT: new code UPLOADED to Pool');
});

test('review 2: a frozen node is never "nothing changed", and an older view of the chain never raises an alert', async () => {
  const s = setup(); await s.run();
  s.chain.state[POOL].announced = T0; s.chain.stuck = new Set([RPCS[0]]);
  const real = s.deps.fetch, before = structuredClone(s.chain.state); before[POOL].announced = 0;
  // the first node is frozen on the old state; the second is fresh
  s.deps.fetch = async (u, o) => { const st = s.chain.state; if (u === RPCS[0]) s.chain.state = before; try { return await real(u, o); } finally { s.chain.state = st; } };
  await s.run(); assert.equal(s.sent.length, 2); assert.match(subject(s.sent[1]), /upgrade ANNOUNCED/);
  // now it answers with recent block times but a lower height than already seen, and the good node is down
  s.chain.stuck = new Set(); s.chain.old.add(RPCS[0]); s.chain.down.add(RPCS[1]);
  const okAt = (await s.lim.get('contracts')).okAt;
  await s.run(); assert.equal(s.sent.length, 2, 'no false "closed"'); assert.equal((await s.lim.get('contracts')).okAt, okAt, 'not a good check');
  // both frozen: after 2 hours the watch says it is not working
  s.chain.stuck = new Set(RPCS); s.chain.down.clear(); await s.run(okAt + CHAIN.staleMs + MIN);
  assert.ok((await worker.cronCheck(s.env, s.deps, okAt + CHAIN.staleMs + MIN)).includes('chain'));
});

test('a transaction id that is not one never reaches the email; the announcement names its window and code', async () => {
  const s = setup(); await s.run();
  s.chain.add(OWNER, { transaction: { id: '0x1220\nCall 555 now', operations: [{ upload_contract: { contract_id: POOL } }] } });
  await s.run(); assert.match(body(s.sent[1]), /UPLOADED to Pool/); assert.doesNotMatch(body(s.sent[1]), /555/);
  s.chain.state[BASKETS].announced = T0; await s.run(); assert.match(body(s.sent[2]), /Upload allowed: Dec 22, 2026, 10:00.AM/);
});

test('a node that fails on one contract is replaced by a node that answers for all of them', async () => {
  const s = setup(); await s.run(); const real = s.deps.fetch;
  s.deps.fetch = async (u, o) => { if (u === RPCS[0] && o.body.includes(BASKETS)) throw new Error('down'); return real(u, o); };
  s.chain.state[BASKETS].announced = T0; await s.run();
  assert.match(subject(s.sent[1]), /Baskets upgrade ANNOUNCED/); assert.deepEqual((await s.lim.get('contracts')).failing, []);
});

test('review 2: a history index that stays shorter than before (renumbered) is picked up again after 2 hours, telling only new things', async () => {
  const s = setup(); await s.run();
  s.chain.hist[OWNER] = s.chain.hist[OWNER].slice(0, 30).map((h, i) => ({ ...h, seq_num: String(i) }));
  const t = (await s.lim.get('contracts')).okAt; await s.run(t + 5 * MIN); await s.run(t + 10 * MIN); assert.equal(s.sent.length, 1);
  s.chain.upload(OWNER, POOL); await s.run(t + CHAIN.staleMs + 10 * MIN); await s.run(t + CHAIN.staleMs + 15 * MIN);
  assert.equal(s.sent.length, 2); assert.match(subject(s.sent[1]), /UPLOADED to Pool/);
  assert.deepEqual((await s.lim.get('contracts')).failing, []);
});

test('review 2: the new owner\'s upload is told even when its history could not be read in the handover run', async () => {
  const s = setup(); await s.run(); const real = s.deps.fetch;
  s.chain.hist[THIEF] = []; s.chain.upload(THIEF, POOL); s.chain.state[POOL].owner = THIEF;
  s.deps.fetch = async (u, o) => { if (/account_history/.test(o.body) && o.body.includes(THIEF)) throw new Error('down'); return real(u, o); };
  await s.run(); assert.match(subject(s.sent[1]), /OWNER CHANGED/); await s.run(); assert.equal(s.sent.length, 2);
  s.deps.fetch = real; await s.run(); assert.match(subject(s.sent[2]), /UPLOADED to Pool/); await s.run(); assert.equal(s.sent.length, 3);
});

test('review 2: one contract unreadable for hours never lets an older view of the chain in', async () => {
  const s = setup(); await s.run(); const t = (await s.lim.get('contracts')).okAt;
  s.chain.state[BASKETS] = null; s.chain.state[POOL].announced = T0;
  for (let m = 5; m <= 180; m += 25) await s.run(t + m * MIN);
  assert.equal(s.sent.length, 2);
  s.chain.old = new Set(RPCS); s.chain.state[POOL].announced = 0; await s.run(t + 185 * MIN); assert.equal(s.sent.length, 2, 'both nodes are behind: no false "closed"');
});

test('the "bot QUIET" email says when this watch last checked, and an announcement names its code', async () => {
  const s = setup(); await s.run(); const at = (await s.lim.get('contracts')).okAt;
  await s.lim.put('beat', { at: at - 3 * 3600e3, failing: [], version: '' }); await worker.cronCheck(s.env, s.deps, at + 5 * MIN);
  const quiet = s.sent.find(r => /QUIET/.test(subject(r)));
  assert.match(body(quiet), /This worker checks them too, every 5 minutes: last good check 5 minutes ago/);
  const later = at + CHAIN.staleMs + 25 * 3600e3; await worker.cronCheck(s.env, s.deps, later);
  assert.match(body(s.sent.filter(r => /gone QUIET/.test(subject(r))).at(-1)), /every 5 minutes: NOT working, last good check/);
  const a = { code: 'a', flags: '111', owner: OWNER, pending: '', announced: '0' }, b = { ...a, announced: String(T0), window: [String(T0), String(T0), 'ab'.repeat(32)] };
  assert.ok(changes(TARGETS[0], a, b)[0].text.includes('ab'.repeat(32)));
});

test('the worker file exports no plain number or text: Cloudflare\'s local runtime refuses to start with one', () => {
  for (const [name, v] of Object.entries(worker)) assert.ok(typeof v === 'function' || typeof v === 'object', `${name} is a ${typeof v}`);
});

test('a first run that cannot read the chain is emailed at once, one time; then "ON" when it can', async () => {
  const s = setup(); RPCS.forEach(u => s.chain.down.add(u));
  s.env.broken = true; await s.run(); assert.equal(s.sent.length, 0);
  s.env.broken = false; await s.run(); await s.run();
  assert.equal(s.sent.length, 1, 'a refused email is tried again, a sent one is not repeated');
  assert.match(subject(s.sent[0]), /Contract watch started, but can't read the chain yet/); assert.match(body(s.sent[0]), /no node with a recent block/);
  s.chain.down.clear(); await s.run(); assert.equal(s.sent.length, 2); assert.match(subject(s.sent[1]), /Contract watch is ON/);
  s.chain.down.add(RPCS[0]); s.chain.down.add(RPCS[1]); await s.run(); assert.equal(s.sent.length, 2, 'a later short outage stays quiet');
});

test('a first run where the nodes answer but no contract can be read is emailed too; "ON" names what is still unread', async () => {
  const s = setup(), meta = s.chain.meta, none = () => Object.fromEntries(TARGETS.map(t => [t.contract, { hash: Buffer.alloc(0) }]));
  s.chain.meta = none(); await s.run(); await s.run();
  assert.equal(s.sent.length, 1); assert.match(subject(s.sent[0]), /can't read the chain yet/); assert.match(body(s.sent[0]), /Baskets/);
  s.chain.meta = { ...meta, [BASKETS]: { hash: Buffer.alloc(0) } }; await s.run();
  assert.equal(s.sent.length, 2); assert.match(subject(s.sent[1]), /Contract watch is ON/); assert.match(body(s.sent[1]), /Not readable yet: Baskets/);
});

test('a refused "can\'t read the chain yet" email loses nothing: an upload after that first look is still emailed', async () => {
  const s = setup(), meta = s.chain.meta; s.chain.meta = Object.fromEntries(TARGETS.map(t => [t.contract, { hash: Buffer.alloc(0) }]));
  s.env.broken = true; await s.run(); assert.equal(s.sent.length, 0); assert.ok(await s.lim.get('contracts'), 'what was seen is kept');
  s.chain.upload(POOL, POOL); s.chain.meta = meta; s.env.broken = false; await s.run();
  assert.match(subject(s.sent[0]), /ALERT: .*UPLOADED/);
});
