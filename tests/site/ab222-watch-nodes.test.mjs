// AB-222: the contract watch and a node that lies, froze or renumbered its history; an item opened for votes; an old heartbeat.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash, webcrypto } from 'node:crypto';
import { chainWatch, notesIn, TARGETS, RPCS, ENTRY, CHAIN, base58, unbase58 } from '../../workers/alerts/chain-watch.mjs';
import * as worker from '../../workers/alerts/worker.mjs';

const MIN = 60e3, T0 = Date.UTC(2026, 11, 31, 12), OWNER = '1AWBxsQhxPFGVvo3Zv5bwpmk1u7ycEYMJB', TOKEN = TARGETS.find(t => t.id === 'koindx').contract;
const POOL = TARGETS[0].contract, VOTES = TARGETS.find(t => t.id === 'votes').contract;
const vint = n => { const o = []; n = BigInt(n); do { let b = Number(n & 127n); n >>= 7n; if (n) b |= 128; o.push(b); } while (n); return Buffer.from(o); };
const len = (k, b) => Buffer.concat([vint(k * 8 + 2), vint(b.length), b]), num = (k, n) => Buffer.concat([vint(k * 8), vint(n)]), adr = (k, a) => len(k, Buffer.from(unbase58(a)));
const txid = s => '0x1220' + createHash('sha256').update(s).digest('hex');

function setup() {
  const node = () => ({ down: false, height: 0, lag: 0, ahead: 0, noOwner: false, feeTo: null, v: 4, code: Object.fromEntries(TARGETS.map((t, i) => [t.contract, i + 1])), announced: 0 });
  const nodes = Object.fromEntries(RPCS.map(u => [u, node()])), hist = Object.fromEntries([OWNER, ...TARGETS.map(t => t.contract)].map(a => [a, []]));
  const s = { nodes, hist, now: T0, height: 1000, sent: [], state: null, reads: [] };
  s.add = (who, trx) => hist[who].push({ seq_num: String(hist[who].length), trx: { receipt: {}, ...trx } });
  for (const a of Object.keys(hist)) for (let i = 0; i < 60; i++) s.add(a, { transaction: { id: txid(a + i), operations: [] } });
  const fetchFn = async (url, { body }) => {
    const { method, params: q } = JSON.parse(body), n = nodes[url], ok = result => ({ json: async () => ({ result }) });
    s.reads.push([url, method]);
    if (n.down) throw new Error('down');
    if (method === 'chain.get_head_info') return ok({ head_topology: { height: String(n.height || s.height - n.lag + n.ahead) }, head_block_time: String(s.now - n.lag * 3000) });
    if (method === 'chain.invoke_system_call') { const o = Buffer.concat([Buffer.from([10, 34, 0x12, 0x20]), Buffer.alloc(32, n.code[base58(Buffer.from(q.args, 'base64url').subarray(2))]), Buffer.from([24, 1, 32, 1, 40, 1])]); return ok({ value: len(1, o).toString('base64url') }); }
    if (method === 'chain.read_contract') {
      const m = Object.keys(ENTRY).find(k => ENTRY[k] === q.entry_point);
      if (n.noOwner && m === 'get_owner' && q.contract_id === POOL) throw new Error('unread');
      const out = n.feeTo && m === 'get_fee_settings' ? adr(1, n.feeTo) : n.owner && m === 'get_owner' ? adr(1, n.owner) : m === 'get_owner' || m === 'get_settings' ? adr(1, OWNER) : m === 'get_version' ? num(1, 4) : m === 'get_upgrade' && q.contract_id === POOL && n.announced ? num(1, n.announced) : Buffer.alloc(0);
      return ok({ result: out.toString('base64url') });
    }
    const h = hist[q.address];
    return ok({ values: q.ascending ? h.slice(Number(q.seq_num), Number(q.seq_num) + 50) : h.slice(-q.limit).reverse() });
  };
  const store = { get: async () => structuredClone(s.state), put: async (k, v) => { s.state = structuredClone(v); } };
  s.run = async (step = 5 * MIN) => { s.now += step; s.height += step / 3000; return chainWatch({ fetch: fetchFn, store, mail: async (title, text, small) => { if (s.refuse) return false; s.sent.push({ title, text, small }); return true; }, now: s.now }); };
  s.alerts = () => s.sent.filter(m => /^ALERT/.test(m.title));
  return s;
}

test('two nodes that agree: no email, however long', async () => {
  const s = setup(); for (let i = 0; i < 4; i++) await s.run();
  assert.deepEqual(s.sent.map(m => m.title), ['Contract watch is ON']);
});
test('two nodes that disagree for two runs in a row: one email that names both answers, not one every run', async () => {
  for (const [what, change] of [[/code/, n => { n.code[POOL] = 99; }], [/announced/, n => { n.announced = T0; }]]) {
    const s = setup(); await s.run(); change(s.nodes[RPCS[1]]);
    await s.run(); assert.equal(s.alerts().length, 0, 'one run can be the moment between two blocks');
    for (let i = 0; i < 4; i++) await s.run();
    assert.equal(s.alerts().length, 1); assert.match(s.alerts()[0].title, /nodes disagree about Pool/); assert.match(s.alerts()[0].text, what);
    assert.match(s.alerts()[0].text, /api\.koinos\.io[\s\S]*api\.koinosblocks\.com/);
  }
});
test('a lasting difference is told once, also when a node drops out in between or the other one is read first', async () => {
  const s = setup(), [a, b] = RPCS.map(u => s.nodes[u]); await s.run(); b.code[POOL] = 99; await s.run(); await s.run(); assert.equal(s.alerts().length, 1);
  b.down = true; await s.run(); b.down = false; await s.run(); await s.run();
  b.height = 5; await s.run(); b.height = 0; await s.run(); await s.run(); assert.equal(s.alerts().length, 1);
  // it ends only when they agree; after that a new difference counts again
  b.code[POOL] = a.code[POOL]; await s.run(); assert.deepEqual(s.state.split, {});
  b.code[POOL] = 98; await s.run(); await s.run(); assert.equal(s.alerts().length, 2);
});
test('a disagreement says what it is, comes before a small change, and is told later if the email was refused', async () => {
  const s = setup(); await s.run(); s.nodes[RPCS[1]].code[TOKEN] = 99; await s.run();
  s.refuse = true; await s.run(); assert.equal(s.alerts().length, 0); s.refuse = false;
  const pause = { source: POOL, name: 'pool.paused_event', data: num(1, 1).toString('base64url') };
  s.add(POOL, { transaction: { id: txid('p'), operations: [] }, receipt: { events: [pause] } }); await s.run();
  assert.equal(s.alerts().length, 1); const m = s.alerts()[0];
  assert.match(m.title, /nodes disagree/); assert.equal(m.small, false); assert.doesNotMatch(m.text, /A TOKEN'S CONTRACT CHANGED/); assert.match(m.text, /Do nothing on the chain yet/);
  const o = setup(); await o.run(); o.nodes[RPCS[1]].code[POOL] = 99; await o.run(); await o.run(); assert.doesNotMatch(o.alerts()[0].text, /take your liquidity out|Cancel upgrade/);
});
test('items opened before this version was put live are old news, later ones are told', async () => {
  const open = id => ({ transaction: { id: txid(id), operations: [] }, receipt: { events: [{ source: VOTES, name: 'votes.rule_event', data: len(1, Buffer.from(id)).toString('base64url') }] } });
  const s = setup(); s.add(VOTES, open('old-item')); await s.run();
  for (const h of Object.values(s.state.histories)) { h.v = 2; h.seen = []; }
  await s.run(); assert.equal(s.alerts().length, 0); s.add(VOTES, open('new-item')); await s.run(); assert.equal(s.alerts().length, 1); assert.match(s.alerts()[0].text, /new-item/);
});
test('a second node that is down, or far behind, has no say', async () => {
  for (const f of [n => { n.down = true; }, n => { n.lag = 400; n.code[POOL] = 99; }]) { const s = setup(); f(s.nodes[RPCS[1]]); for (let i = 0; i < 3; i++) await s.run(); assert.equal(s.alerts().length, 0); }
});
test('a height the chain can\'t have reached is not believed: the other node is read, and nothing is shut out', async () => {
  const s = setup(); await s.run();
  s.nodes[RPCS[0]].height = 1e12; await s.run(); assert.ok(s.state.height < 1e6);
  s.nodes[RPCS[0]].down = true; s.nodes[RPCS[1]].announced = T0; await s.run();
  assert.ok(s.alerts().some(m => /Pool upgrade ANNOUNCED/.test(m.title)));
  // after an outage of hours the real, much higher block is taken
  const o = setup(); await o.run(); await o.run(10 * 3600e3); assert.deepEqual(o.state.failing, []); assert.equal(o.state.height, o.height);
});
test('a history that was renumbered shorter: what happened meanwhile is told, and nothing twice', async () => {
  const s = setup(); s.add(OWNER, { transaction: { id: txid('told'), operations: [{ upload_contract: { contract_id: POOL } }] } }); await s.run();
  s.add(OWNER, { transaction: { id: txid('told2'), operations: [{ upload_contract: { contract_id: POOL } }] } }); await s.run();
  assert.equal(s.alerts().length, 1);
  s.hist[OWNER] = [...s.hist[OWNER].slice(0, 10), s.hist[OWNER].at(-1)].map((h, i) => ({ ...h, seq_num: String(i) }));
  s.add(OWNER, { transaction: { id: txid('new'), operations: [{ upload_contract: { contract_id: VOTES } }] } });
  for (let i = 0; i < 30; i++) s.add(OWNER, { transaction: { id: txid('filler' + i), operations: [] } });
  await s.run(); await s.run(CHAIN.staleMs + MIN); await s.run();
  assert.deepEqual(s.alerts().slice(1).map(m => m.title), ['ALERT: new code UPLOADED to Roadmap votes']);
});
test('an item opened for votes is told, with how its votes count', () => {
  const ev = (data, source = VOTES, name = 'votes.rule_event') => notesIn({ seq_num: '1', trx: { transaction: { id: txid('r'), operations: [] }, receipt: { events: [{ source, name, data: data.toString('base64url') }] } } });
  const item = len(1, Buffer.from('mobile-app'));
  const plain = ev(item), weighted = ev(Buffer.concat([item, num(2, 1), adr(3, TOKEN)]));
  assert.match(plain[0].title, /Roadmap votes item opened/); assert.match(plain[0].detail, /mobile-app[\s\S]*One wallet, one vote/);
  assert.match(weighted[0].detail, new RegExp(`balance of the token ${TOKEN}`));
  assert.deepEqual(ev(item, POOL), [], 'only from the contract the event belongs to'); assert.deepEqual(ev(item, VOTES, 'pool.guardian_event'), []);
});

test('a copy of an old heartbeat never makes a stopped bot look alive', async () => {
  const k = await webcrypto.subtle.generateKey({ name: 'Ed25519' }, true, ['sign', 'verify']), data = new Map();
  const env = { ALERT_TO: 'o@example.com', ALERT_FROM: 'b@example.com', ALERT_SECRET: 's'.repeat(40), BOT_PUBKEY: Buffer.from(await webcrypto.subtle.exportKey('raw', k.publicKey)).toString('base64') };
  const deps = { limiter: () => ({ get: async n => data.get(n), put: async (n, v) => { data.set(n, v); } }) };
  const post = async (sentAt, at) => {
    const text = JSON.stringify({ sentAt, watchOkAt: sentAt, failing: [], emails: true, paused: false, version: 'abc' });
    const sig = Buffer.from(await webcrypto.subtle.sign({ name: 'Ed25519' }, k.privateKey, new TextEncoder().encode(worker.botMessage('beat', text)))).toString('base64'), real = Date.now;
    Date.now = () => at; try { return (await worker.handle(new Request('https://w/beat', { method: 'POST', headers: { authorization: `Bearer ${env.ALERT_SECRET}`, 'x-afp-sig': sig }, body: text }), env, deps)).status; } finally { Date.now = real; }
  };
  assert.equal(await post(T0, T0 + 1000), 200); assert.equal(data.get('beat').at, T0);
  assert.equal(await post(T0, T0 + 4 * MIN), 200); assert.equal(data.get('beat').at, T0, 'the copy changes nothing');
  assert.equal(await post(T0 + 5 * MIN, T0 + 5 * MIN), 200); assert.equal(data.get('beat').at, T0 + 5 * MIN, 'the next real one does');
  await post(T0, T0 + 5 * MIN); assert.equal(data.get('beat').at, T0 + 5 * MIN, 'an older one never goes back');
  await post(T0 + 13 * MIN, T0 + 10 * MIN); assert.equal(data.get('beat').at, T0 + 10 * MIN, 'a PC clock that runs ahead: never later than now');
});

test('a node that names blocks too far ahead: told at the second run, once, even while it shuts the honest one out', async () => {
  const s = setup(), [a, b] = RPCS.map(u => s.nodes[u]); await s.run();
  a.ahead = 350; b.code[POOL] = 99; for (let i = 0; i < 5; i++) await s.run();
  assert.deepEqual(s.alerts().map(m => m.title), ['ALERT: the two Koinos nodes disagree about the newest block']);
  const o = setup(); await o.run(); o.nodes[RPCS[0]].ahead = 4000; await o.run(); assert.equal(o.state.height, o.height, 'thousands of blocks too many are not believed');
});
test('a node that lags honestly is told only when it stays so', async () => {
  const s = setup(); s.nodes[RPCS[1]].lag = 100; for (let i = 0; i < 5; i++) await s.run(); assert.equal(s.alerts().length, 0);
  await s.run(); await s.run(); await s.run(); assert.equal(s.alerts().length, 1); s.nodes[RPCS[1]].lag = 0; await s.run(); assert.deepEqual(s.state.split, {});
});
test('a fee wallet that only one node shows is told', async () => {
  const s = setup(); await s.run(); s.nodes[RPCS[1]].feeTo = TOKEN; await s.run(); await s.run(); await s.run();
  assert.equal(s.alerts().length, 1); assert.match(s.alerts()[0].text, new RegExp(`fee wallet: none \\(api\\.koinos\\.io\\), fee wallet ${TOKEN}`));
});
test('two differences told once stay told when one of them can\'t be read for a while', async () => {
  const s = setup(), b = s.nodes[RPCS[1]]; await s.run(); b.code[POOL] = 99; b.owner = TOKEN; await s.run(); await s.run(); assert.equal(s.alerts().length, 1);
  for (let i = 0; i < 3; i++) { b.noOwner = true; await s.run(); await s.run(); b.noOwner = false; await s.run(); await s.run(); } assert.equal(s.alerts().length, 1);
});
