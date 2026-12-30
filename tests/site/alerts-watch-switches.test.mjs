// The alerts worker's contract watch also tells the pool's owner switches (fee wallet, Share lock, guardian, pool fees,
// pause, limits), what is waiting to be switched on, and new code of the tokens in our pools that can be updated.
import test from 'node:test';
import assert from 'node:assert';
import fs from 'node:fs';
import { createHash } from 'node:crypto';
import { TARGETS, ENTRY, notesIn, look, base58, unbase58 } from '../../workers/alerts/chain-watch.mjs';
import * as worker from '../../workers/alerts/worker.mjs';

const root = new URL('../../', import.meta.url), text = f => fs.readFileSync(new URL(f, root), 'utf8');
const T0 = Date.parse('2026-12-30T15:00:00Z'), MIN = 60e3;
const OWNER = '1AWBxG97KSXZmeYKRTX8LnCRY9g3R8wjSU', OTHER = '1KoxeNMCRjwYTmigXYrmmpXr7Gt3z7L4dL', POOL = TARGETS[0].contract;
const TOKENS = TARGETS.filter(t => t.codeOnly);

const vint = n => { const o = []; n = BigInt(n); do { let b = Number(n & 127n); n >>= 7n; if (n) b |= 128; o.push(b); } while (n); return Buffer.from(o); };
const msg = o => Buffer.concat(Object.entries(o).filter(([, v]) => v || v === '').map(([k, v]) => (typeof v === 'string' ? Buffer.concat([vint(k * 8 + 2), vint(v ? 25 : 0), v ? Buffer.from(unbase58(v)) : Buffer.alloc(0)]) : Buffer.concat([vint(k * 8), vint(v)]))));
const txid = s => '0x1220' + createHash('sha256').update(String(s)).digest('hex');
let n = 0;
const entry = (...events) => ({ transaction: { id: txid(++n), operations: [] }, receipt: { events: events.map(([name, data, source = POOL]) => ({ source, name, ...(data ? { data: msg(data).toString('base64url') } : {}) })) } });

// the pool as v4 or v5, both nodes the same
function setup(version = 5) {
  const p = { version, owner: OWNER, fee: OWNER, paused: false, nextFee: '', lock: '', nextLock: '', guardian: '', broken: '' }, code = {}, hist = {}, asked = [];
  const read = {
    get_owner: () => ({ 1: p.owner }), get_pending_owner: () => ({}), get_upgrade: () => ({}), get_version: () => ({ 1: p.version }),
    get_fee_settings: () => ({ 1: p.fee, 2: p.fee }), get_paused: () => ({ 1: p.paused ? 1 : 0 }),
    get_pending_fee_settings: () => (p.nextFee ? { 1: p.nextFee, 2: p.nextFee, 3: T0, 4: T0 + 7 * 864e5 } : { 1: '', 2: '' }), get_share_lock: () => ({ 1: p.lock }),
    get_pending_share_lock: () => (p.nextLock ? { 1: p.nextLock, 2: T0, 3: T0 + 7 * 864e5 } : { 1: '' }), get_guardian: () => ({ 1: p.guardian }),
  };
  const V5 = ['get_pending_fee_settings', 'get_share_lock', 'get_pending_share_lock', 'get_guardian'];
  let now = T0, height = 1000;
  const add = (who, trx) => (hist[who] = hist[who] || []).push({ seq_num: String(hist[who].length), trx });
  for (const t of TARGETS) { code[t.contract] = 1; if (!t.codeOnly) for (let i = 0; i < 5; i++) add(t.contract, entry()); }
  for (let i = 0; i < 40; i++) add(OWNER, entry());
  const fetchFn = async (url, { body }) => {
    const { method, params: q } = JSON.parse(body), ok = result => ({ json: async () => ({ result }) });
    if (method === 'chain.get_head_info') return ok({ head_topology: { height: String(height) }, head_block_time: String(now) });
    if (method === 'chain.invoke_system_call') {
      const o = Buffer.concat([Buffer.from([10, 34, 0x12, 0x20]), Buffer.alloc(32, code[base58(Buffer.from(q.args, 'base64url').subarray(2))]), Buffer.from([24, 1, 32, 1, 40, 1])]);
      return ok({ value: Buffer.concat([Buffer.from([10, o.length]), o]).toString('base64url') });
    }
    if (method === 'chain.read_contract') {
      const m = Object.keys(ENTRY).find(k => ENTRY[k] === q.entry_point);
      if (m === 'get_settings') return ok({ result: msg({ 1: OWNER }).toString('base64url') });
      if (p.broken === m || (V5.includes(m) && p.version && p.version < 5)) return { json: async () => ({ error: { message: 'exit error' } }) };
      return ok({ result: msg(read[m]()).toString('base64url') });
    }
    asked.push(q.address);
    const h = hist[q.address] || [];
    return ok({ values: q.ascending ? h.slice(Number(q.seq_num), Number(q.seq_num) + 50) : h.slice(-q.limit).reverse() });
  };
  const sent = [], data = new Map(), ctx = { storage: { get: async k => structuredClone(data.get(k)), put: async (k, v) => { data.set(k, structuredClone(v)); } } };
  const box = new worker.AlertLimiter(ctx), call = (u, v) => box.fetch(new Request('https://limiter' + u, { method: 'POST', body: JSON.stringify(v ?? null) }));
  const lim = { take: async b => (await call('/take?b=' + b)).ok, refund: async b => { await call('/refund?b=' + b); }, get: async k => (await call('/get?k=' + k)).json(), put: async (k, v) => { await call('/put?k=' + k, v); } };
  const env = { ALERT_TO: 'owner@example.com', ALERT_FROM: 'bot-alerts@afewpools.com', EMAIL: { send: async m => { sent.push(m.raw); } } };
  const deps = { EmailMessage: class { constructor(f, t, raw) { this.raw = raw; } }, limiter: () => lim, fetch: fetchFn };
  const subj = raw => /Subject: ((?:=\?UTF-8\?B\?[^?]+\?=(?:\r\n )?)+)/.exec(raw)[1].split('\r\n ').map(w => Buffer.from(w.slice(10, -2), 'base64').toString('utf8')).join('');
  const last = () => ({ title: subj(sent.at(-1)), body: Buffer.from(sent.at(-1).split('\r\n\r\n')[1], 'base64').toString('utf8').replace(/\r\n/g, '\n') });
  return { p, code, hist, add, asked, sent, data, lim, last, run: async () => { now += 5 * MIN; height += 100; return worker.chainCheck(env, deps, now); } };
}

const EVENTS = [
  ['pool.fee_settings_event', { 1: OTHER, 2: OTHER }, /fee wallet settings changed/, new RegExp(`Fee wallet: ${OTHER}\nCollector: ${OTHER}`)],
  ['pool.fee_settings_announce_event', { 1: OTHER, 3: T0, 4: T0 + 7 * 864e5 }, /fee wallet change announced/, /Can be switched on, from Dec 30, 2026.* to Jan 6, 2027/],
  ['pool.share_lock_event', { 1: OTHER }, /Share lock contract changed/, new RegExp(`Share lock: ${OTHER}`)],
  ['pool.share_lock_announce_event', { 1: OTHER, 2: T0, 3: T0 + 1 }, /Share lock change announced/, new RegExp(`Next Share lock: ${OTHER}`)],
  ['pool.guardian_event', { 1: OTHER }, /guardian changed/, new RegExp(OTHER)],
  ['pool.pool_fees_event', { 1: OWNER, 2: OTHER, 3: 30, 4: 300, 5: 1000, 6: 2000 }, /pool fees changed/, /Swap fee: 0\.3%, now 3%\nOwner share of it: 10%, now 20%/],
  ['pool.paused_event', { 1: 1 }, /paused or resumed/, /were PAUSED/],
  ['pool.token_paused_event', { 1: OTHER, 2: 1, 3: OWNER }, /token paused or resumed/, new RegExp(`Token ${OTHER} was PAUSED, by ${OWNER}`)],
  ['pool.limits_event', { 1: 2000, 3: 1800 }, /safety limits changed/, /Outflow: 20%\nPrice move: off\nWindow: 30 minutes/],
];

test('every pool switch event is emailed once, with what it was set to', async () => {
  for (const [name, d, title, words] of EVENTS) {
    const s = setup(); await s.run(); assert.equal(s.sent.length, 1);
    const e = entry([name, d]); s.add(OWNER, e); s.add(POOL, e); await s.run();
    assert.equal(s.sent.length, 2, name); assert.match(s.last().title, title); assert.match(s.last().body, words); assert.ok(s.last().body.includes(e.transaction.id));
    await s.run(); assert.equal(s.sent.length, 2, name + ' once');
  }
});

test('the watched switch events are exactly the ones the pool contract sends', () => {
  const src = text('contracts/pool/assembly/Pool.ts'), all = new Set([...src.matchAll(/@event (pool\.\w+)/g)].map(m => m[1]));
  const quiet = ['pool.pool_created_event', 'pool.liquidity_event', 'pool.shares_transfer_event', 'pool.claimable_event', 'pool.swap_event', 'pool.sync_event', 'pool.owner_fees_event', 'pool.claim_event'];
  const told = [...all].filter(name => notesIn({ seq_num: '1', trx: entry([name, {}]) }).length);
  assert.deepEqual([...all].filter(x => !told.includes(x) && !quiet.includes(x)), [], 'a new event must be told, or listed as not needing it');
  for (const [name] of EVENTS) assert.ok(told.includes(name) && all.has(name), name);
});

test('pause and resume in one transaction are two notes; an event that can\'t be read still tells; another contract\'s event does not', () => {
  const two = notesIn({ seq_num: '1', trx: entry(['pool.paused_event', { 1: 1 }], ['pool.paused_event']) });
  assert.equal(two.length, 2); assert.match(two[0].detail, /PAUSED/); assert.match(two[1].detail, /resumed/);
  const bad = entry(['pool.guardian_event']); bad.receipt.events[0].data = 'ChkA';
  assert.match(notesIn({ seq_num: '1', trx: bad })[0].detail, /could not be read/);
  assert.equal(notesIn({ seq_num: '1', trx: entry(['pool.guardian_event', { 1: OTHER }, OTHER]) }).length, 0);
  assert.equal(notesIn({ seq_num: '1', trx: { ...entry(['pool.guardian_event', { 1: OTHER }]), receipt: { reverted: true } } }).length, 0);
});

test('each switch is also read from the contract itself, so a change is told when the history shows nothing', async () => {
  for (const [k, v, title] of [['fee', OTHER, /fee wallet settings changed/], ['nextFee', OTHER, /waiting fee wallet change/], ['lock', OTHER, /Share lock contract changed/], ['nextLock', OTHER, /waiting Share lock change/], ['guardian', OTHER, /guardian changed/], ['paused', true, /is PAUSED/]]) {
    const s = setup(); await s.run(); s.p[k] = v; await s.run();
    assert.equal(s.sent.length, 2, k); assert.match(s.last().title, title); if (v === OTHER) assert.ok(s.last().body.includes(OTHER));
    await s.run(); assert.equal(s.sent.length, 2, k + ' once');
  }
});

test('a waiting change that is dropped or used says so: the contract writes "none" as an empty field', async () => {
  for (const [name, d, words] of [['pool.fee_settings_announce_event', { 1: '', 2: '' }, /No fee wallet change is waiting/], ['pool.share_lock_announce_event', { 1: '' }, /No Share lock change is waiting/]])
    assert.match(notesIn({ seq_num: '1', trx: entry([name, d]) })[0].detail, words);
  assert.match(notesIn({ seq_num: '1', trx: entry(['pool.guardian_event', { 1: '' }]) })[0].detail, /none \(removed\)/);
  for (const k of ['nextFee', 'nextLock']) {
    const s = setup(); s.p[k] = OTHER; await s.run(); assert.match(s.last().body, /WAITING .*, from Dec 30, 2026.* to Jan 6, 2027/);
    assert.match(Object.values((await s.lim.get('contracts')).targets.pool.switches).join(), new RegExp(` @${T0}-`), 'times are kept as numbers, not as formatted text');
    s.p[k] = ''; await s.run(); assert.match(s.last().body, /Before: .*from Dec 30, 2026.*\nNow: none/); assert.doesNotMatch(s.last().body, /1969|1970/);
  }
});

test('an empty version answer is a failed read, not an older pool', async () => {
  const s = setup(); s.p.lock = OTHER; await s.run(); s.p.version = 0; await s.run();
  assert.equal(s.sent.length, 1); assert.deepEqual((await s.lim.get('contracts')).failing, ['Pool']);
  s.p.version = 5; await s.run(); assert.equal(s.sent.length, 1);
});

test('pool v4 has no Share lock, guardian or waiting settings: not asked, no failure; they are told from v5 on', async () => {
  const s = setup(4); await s.run(); await s.run();
  assert.deepEqual((await s.lim.get('contracts')).failing, []); assert.equal(s.sent.length, 1);
  s.p.version = 5; s.p.lock = OTHER; await s.run(); assert.match(s.last().title, /Share lock contract changed/);
});

test('a switch that can\'t be read is "failing", never "changed", and hides no owner change', async () => {
  const s = setup(); s.p.guardian = OTHER; await s.run();
  s.p.broken = 'get_guardian'; await s.run(); assert.equal(s.sent.length, 1); assert.deepEqual((await s.lim.get('contracts')).failing, ['Pool']);
  s.p.owner = OTHER; s.hist[OTHER] = []; s.add(OTHER, entry()); await s.run(); assert.match(s.last().title, /OWNER CHANGED/);
  s.p.broken = ''; await s.run(); assert.equal(s.sent.length, 2); assert.deepEqual((await s.lim.get('contracts')).failing, []);
});

test('new code of a token in our pools is emailed with its own advice, and its long history is never read', async () => {
  assert.deepEqual(TOKENS.map(t => t.id), ['koindx', 'veth', 'vusdt', 'vusdc', 'flour']);
  const s = setup(); await s.run();
  for (const t of TOKENS) { s.code[t.contract] = 9; await s.run(); assert.ok(s.last().title.includes(`${t.name} CODE CHANGED`)); assert.match(s.last().body, /A TOKEN'S CONTRACT CHANGED/); assert.doesNotMatch(s.last().body, /IF YOU DID NOT DO THIS/); assert.ok(!s.asked.includes(t.contract)); }
  assert.equal(s.sent.length, 1 + TOKENS.length);
  const official = text('js/official-tokens.js'); for (const t of TOKENS.slice(0, 4)) assert.ok(official.includes(`'${t.contract}'`), t.name);
});

test('the update itself: notes saved by the version before stay quiet about old switches, tell new ones, and name the added tokens', async () => {
  const s = setup(4); s.add(OWNER, entry(['pool.paused_event', { 1: 1 }])); s.add(POOL, entry(['pool.pool_fees_event', { 1: OWNER, 2: OTHER, 3: 1, 4: 2 }]));
  await s.run();
  const st = s.data.get('contracts'); // as the version before saved it
  for (const t of TOKENS) delete st.targets[t.id]; delete st.targets.pool.switches;
  for (const h of Object.values(st.histories)) { delete h.v; h.seen = []; }
  await s.run(); assert.equal(s.sent.length, 2); assert.match(s.last().title, /Contract watch is ON/); for (const t of TOKENS) assert.ok(s.last().body.includes(t.contract));
  s.add(OWNER, entry(['pool.paused_event'])); await s.run(); assert.equal(s.sent.length, 3); assert.match(s.last().body, /resumed/);
  // a switch that lands between the last run of the version before and the first run of this one is told
  const old = s.data.get('contracts'); for (const h of Object.values(old.histories)) { delete h.v; h.seen = []; }
  s.add(OWNER, entry(['pool.paused_event', { 1: 1 }])); await s.run(); assert.equal(s.sent.length, 4);
  assert.match(s.last().title, /paused or resumed$/, 'only the new one');
});

test('many pauses use a small allowance of their own: the waiting ones go out together, and never hold back an owner change', async () => {
  const s = setup(); await s.run();
  for (let i = 0; i < 6; i++) { s.add(OWNER, entry(['pool.token_paused_event', { 1: OTHER, 2: 1, 3: OWNER }])); await s.run(); }
  assert.equal(s.sent.length, 3, 'two an hour'); assert.equal(worker.LIMITS.switch.perDay, 24 * worker.LIMITS.switch.perHour, 'so one never waits longer than an hour');
  s.p.owner = OTHER; s.hist[OTHER] = []; s.add(OTHER, entry()); await s.run();
  assert.equal(s.sent.length, 4); assert.match(s.last().title, /ALERT: Pool OWNER CHANGED \(and 4 more\)/);
  await s.run(); assert.equal(s.sent.length, 4);
});

test('the entry points are the real ones, and a recorded live answer is read right', async () => {
  const w = {}; new Function('window', text('js/poolabi.js'))(w); const m = Object.values(w)[0].methods;
  for (const k of Object.keys(ENTRY).filter(k => k !== 'get_settings')) assert.equal(Number(m[k].entry_point ?? m[k]['entry-point']), ENTRY[k], k);
  // recorded 2026-12-30 from the live pool (v4)
  const live = { get_version: 'CAQ=', get_fee_settings: 'ChkAS1qQSx5VOvAU2Xji6KwlniyEn7f9dyKzEhkAS1qQSx5VOvAU2Xji6KwlniyEn7f9dyKz', get_owner: msg({ 1: OWNER }).toString('base64url') };
  const rpc = async (method, q) => (method === 'chain.invoke_system_call' ? { value: 'CioKIhIgqM8aVI3hdQSEcU-i1V_ofq9lHzNsV2byp9veCABjjH8YASABKAE=' } : { result: live[Object.keys(ENTRY).find(k => ENTRY[k] === q.entry_point)] });
  const bot = '17sSArs9dkLDbDjt9Vj3vjKz3Uw3o7pvQJ';
  assert.deepEqual((await look(rpc, TARGETS[0])).now.switches, { fees: `fee wallet ${bot}, collector ${bot}`, paused: '', nextFees: '', lock: '', nextLock: '', guardian: '' });
  const ev = notesIn({ seq_num: '469', trx: { transaction: { id: txid('x') }, receipt: { events: [{ source: POOL, name: 'pool.pool_fees_event', data: 'ChkAEGpqf_pwf7znl1R8btCdpOlEEigi1F3oEhkAWrG7DutiUIS3gYyjz82aGDNnN76l-vLAGKwCIPoBKOgHMOgH' }] } } });
  assert.match(ev[0].detail, /12VoHz41a4HtfiyhTWbg9RXqGMRbYk6pXh \/ 19GYjDBVXU7keLbYvMLazsGQn3GTWHjHkK\nSwap fee: 3%, now 2\.5%/);
});
