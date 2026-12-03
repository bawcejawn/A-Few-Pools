// AB-032: the website's pool finder (js/pool-discovery.js) finds the owner's pools even when someone pads the
// owner's history, decoding pool_created_event with the pool ABI (koilib). Lives here because it needs koilib.
const test = require('node:test');
const assert = require('node:assert');
const path = require('path');
const ROOT = path.join(__dirname, '..', '..');
const { discover } = require(path.join(ROOT, 'js', 'pool-discovery.js'));
const { Contract, utils } = require('koilib');
const POOL_ABI = require(path.join(ROOT, 'contracts', 'pool', 'build', 'pool-abi.json'));

const POOL = '17JXKTCKbhAemkUnU7414frEXBj2X6DebR';
const OWNER = '1AWBxG97KSXZmeYKRTX8LnCRY9g3R8wjSU';
const tok = n => utils.encodeBase58(new Uint8Array([0, ...new Array(24).fill(n)]));
const pc = new Contract({ id: POOL, abi: POOL_ABI });
const decode = e => pc.decodeEvent(e);
function created(a, b, source = POOL) {
  const x = utils.decodeBase58(a), y = utils.decodeBase58(b);
  return { source, name: 'pool.pool_created_event', data: Buffer.from([0x0a, x.length, ...x, 0x12, y.length, ...y, 0x18, 30, 0x20, 0xe8, 0x07]).toString('base64') };
}
function node(total, events) {
  const calls = [];
  const entry = s => ({ seq_num: String(s), trx: { receipt: { events: events[s] || [] } } });
  const call = async (method, p) => {
    calls.push(p);
    const lim = Number(p.limit), out = [];
    if (p.ascending === false) { for (let s = p.seq_num != null ? Math.min(+p.seq_num, total - 1) : total - 1; s >= 0 && out.length < lim; s--) out.push(entry(s)); }
    else for (let s = +(p.seq_num || 0); s < Math.min(+(p.seq_num || 0) + lim, total); s++) out.push(entry(s));
    return { values: out };
  };
  return { call, calls };
}

test('a pool created after 10,500 junk owner-history entries shows on the first visit', async () => {
  const n = node(10501, { 10500: [created(tok(71), tok(72))] });
  const pairs = await discover({ call: n.call, decode, owner: OWNER, contract: POOL, state: {} });
  assert.deepStrictEqual(pairs, [[tok(71), tok(72)]]);
});

test('a pool buried in the middle of a long history is found within a few visits; events from other contracts are ignored', async () => {
  const n = node(30000, { 15000: [created(tok(73), tok(74)), created(tok(1), tok(2), tok(9))] });
  const state = {};
  let pairs = [];
  for (let i = 0; i < 3; i++) pairs = await discover({ call: n.call, decode, owner: OWNER, contract: POOL, state });
  assert.deepStrictEqual(pairs, [[tok(73), tok(74)]]);
  n.calls.length = 0;
  await discover({ call: n.call, decode, owner: OWNER, contract: POOL, state });
  assert.ok(n.calls.length <= 3, 'caught up: a visit reads only a couple of pages');
});

