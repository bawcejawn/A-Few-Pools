// AB-032: pools are found from the owner's history even when someone pads it with junk entries, and each
// check reads only a few pages once the saved position has caught up.
const test = require('node:test');
const assert = require('node:assert');
const koilib = require('koilib');
const { utils } = koilib;
const { makeChain } = require('../src/chain');

const POOL = '17JXKTCKbhAemkUnU7414frEXBj2X6DebR';
const OWNER = '1AWBxG97KSXZmeYKRTX8LnCRY9g3R8wjSU';
const tok = n => utils.encodeBase58(new Uint8Array([0, ...new Array(24).fill(n)]));
function created(a, b, source = POOL) {
  const x = utils.decodeBase58(a), y = utils.decodeBase58(b);
  return { source, name: 'pool.pool_created_event', data: Buffer.from([0x0a, x.length, ...x, 0x12, y.length, ...y, 0x18, 30, 0x20, 0xe8, 0x07]).toString('base64') };
}
// a fake node: `events[seq]` lists the events of history entry `seq`; real paging both ways
function node(total, events) {
  const calls = [];
  const orig = koilib.Provider.prototype.call;
  koilib.Provider.prototype.call = async function (method, params) {
    if (method === 'chain.read_contract') { const o = utils.decodeBase58(OWNER); return { result: Buffer.from([0x0a, o.length, ...o]).toString('base64url') }; }
    if (method !== 'account_history.get_account_history') throw new Error('unexpected ' + method);
    calls.push(params);
    const entry = s => ({ seq_num: String(s), trx: { transaction: { id: '0x' + s }, receipt: { events: events[s] || [] } } });
    const lim = Number(params.limit), out = [];
    if (params.ascending === false) { for (let s = params.seq_num != null ? Math.min(+params.seq_num, total - 1) : total - 1; s >= 0 && out.length < lim; s--) out.push(entry(s)); }
    else for (let s = +(params.seq_num || 0); s < Math.min(+(params.seq_num || 0) + lim, total); s++) out.push(entry(s));
    return { values: out };
  };
  return { calls, restore: () => { koilib.Provider.prototype.call = orig; } };
}

test('a pool buried under 15,000 junk entries is found once the saved position catches up; newest pools at once', async () => {
  const OLD = [tok(71), tok(72)], NEW = [tok(73), tok(74)];
  const n = node(30000, { 5: [created(...OLD), created(tok(1), tok(2), tok(9))], 29990: [created(...NEW)], 15000: [created(...OLD)] });
  try {
    const chain = makeChain(['http://127.0.0.1:1']);
    const state = {};
    const first = await chain.discoverOwnPairs(POOL, ['http://127.0.0.1:2'], state);
    assert.ok(first.some(p => p.join() === NEW.join()), 'the newest pool is found on the first check');
    assert.ok(first.some(p => p.join() === OLD.join()), 'the oldest pool is found on the first check');
    assert.ok(!first.some(p => p[0] === tok(1)), 'an event from another contract is ignored');
    assert.strictEqual(first.filter(p => p.join() === OLD.join()).length, 1, 'no duplicates');
    assert.strictEqual(state.seq, 10000);
    // later checks continue from the saved position and catch up
    for (let i = 0; i < 2; i++) await chain.discoverOwnPairs(POOL, ['http://127.0.0.1:2'], state);
    assert.strictEqual(state.seq, 30000);
    // caught up: one check now reads only a couple of pages
    n.calls.length = 0;
    const again = await chain.discoverOwnPairs(POOL, ['http://127.0.0.1:2'], state);
    assert.ok(n.calls.length <= 3, `read ${n.calls.length} pages`);
    assert.strictEqual(again.length, 2);
  } finally { n.restore(); }
});

test('a pool created between the newest pages and the saved position is still found by the forward read', async () => {
  const MID = [tok(75), tok(76)];
  const n = node(25000, { 12000: [created(...MID)] });
  try {
    const chain = makeChain(['http://127.0.0.1:1']);
    const state = {};
    let found = [];
    for (let i = 0; i < 3; i++) found = await chain.discoverOwnPairs(POOL, ['http://127.0.0.1:2'], state);
    assert.ok(found.some(p => p.join() === MID.join()));
  } finally { n.restore(); }
});

const { discover } = require('../src/pool-discovery');
const { Contract } = koilib;
const POOL_ABI = require('../../contracts/pool/build/pool-abi.json');
const decode = e => new Contract({ id: POOL, abi: POOL_ABI }).decodeEvent(e);
function fake(total, events, over = {}) {
  const entry = s => ({ seq_num: String(s), trx: { receipt: { events: events[s] || [] } } });
  return async (m, p) => {
    if (over.fail) throw new Error('node down');
    const lim = Number(p.limit), out = [];
    if (p.ascending === false) { for (let s = p.seq_num != null ? Math.min(+p.seq_num, total - 1) : total - 1; s >= 0 && out.length < lim; s--) out.push(entry(s)); }
    else for (let s = +(p.seq_num || 0); s < Math.min(+(p.seq_num || 0) + lim, total); s++) out.push(entry(s));
    if (over.lie && p.ascending) return { values: out.map((v, i) => (i === out.length - 1 ? { ...v, seq_num: '999999999' } : v)) };
    return { values: out };
  };
}

test('a damaged saved position (wrong shape, other owner) is ignored and discovery starts over', async () => {
  const P = [tok(71), tok(72)];
  for (const bad of [null, { pairs: {} }, { pairs: [1], seq: 0, owner: OWNER }, { seq: 'x', pairs: [], owner: OWNER }, { seq: 1.5, pairs: [], owner: OWNER }, { seq: 20000, pairs: [], owner: '1SomeoneElsexxxxxxxxxxxxxxxxxxxxx' }]) {
    const state = bad && typeof bad === 'object' ? JSON.parse(JSON.stringify(bad)) : {};
    const pairs = await discover({ call: fake(12000, { 5: [created(...P)] }), decode, owner: OWNER, contract: POOL, state });
    assert.deepStrictEqual(pairs, [P], JSON.stringify(bad));
    assert.strictEqual(state.owner, OWNER);
  }
});

test('a node reporting a huge history number cannot push the saved position past the real newest entry', async () => {
  const state = {};
  await discover({ call: fake(3000, {}, { lie: true }), decode, owner: OWNER, contract: POOL, state });
  assert.ok(state.seq <= 3000, `position ${state.seq}`);
});

test('if the history node fails, the pools already found are still returned', async () => {
  const P = [tok(71), tok(72)];
  const state = {};
  await discover({ call: fake(100, { 5: [created(...P)] }), decode, owner: OWNER, contract: POOL, state });
  const again = await discover({ call: fake(100, {}, { fail: true }), decode, owner: OWNER, contract: POOL, state });
  assert.deepStrictEqual(again, [P]);
  await assert.rejects(discover({ call: fake(100, {}, { fail: true }), decode, owner: OWNER, contract: POOL, state: {} }), /node down/);
});

test('the bot keeps its position in data/own-pools.json, survives a damaged file, and starts over for a new contract', async () => {
  const os = require('os'), fs = require('fs'), path = require('path');
  const { Bot } = require('../src/bot');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ownpools-'));
  fs.writeFileSync(path.join(dir, 'own-pools.json'), 'null');
  const seen = [];
  const chain = { async discoverOwnPairs(c, u, state) { seen.push(JSON.parse(JSON.stringify(state))); state.owner = OWNER; state.seq = 42; state.pairs = [[tok(71), tok(72)]]; return state.pairs; } };
  const mk = contract => new Bot({ mode: 'paper', rpc: [], producerAddress: '1DAHmrQJMAbn4FmMMrew78wPUizjVdbBrd', reserveKoin: 100, lowBalanceKoin: 150, pollMs: 3000, vhp: { enabled: false }, loops: { enabled: false }, paper: { startKoin: 1000 }, ownPools: { contract, pairs: [] } }, { chain, dataDir: dir, notifier: { async send() { return true; }, dailyDue() { return null; } } });
  const a = mk(POOL);
  assert.deepStrictEqual(await a.ownPairs(), [[tok(71), tok(72)]], 'a damaged file does not stop discovery');
  assert.deepStrictEqual(JSON.parse(fs.readFileSync(path.join(dir, 'own-pools.json'), 'utf8')).state.seq, 42);
  const b = mk(POOL); await b.ownPairs();
  assert.strictEqual(seen[1].seq, 42, 'a restart continues from the saved position');
  const c = mk('1OtherContractxxxxxxxxxxxxxxxxxxxx'); await c.ownPairs();
  assert.deepStrictEqual(seen[2], {}, 'another contract starts over');
});
