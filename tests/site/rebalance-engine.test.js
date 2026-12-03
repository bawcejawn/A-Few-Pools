// Phase 2, rebalance engine: one start token split into several target tokens, all in one transaction.
// Each leg must be priced AFTER the legs before it have moved the pools they share, or the later legs
// fail their minimums when sent. The swap box and the rebalance page share this engine.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const ROOT = path.join(__dirname, '..', '..');
const src = f => fs.readFileSync(path.join(ROOT, f), 'utf8');
const E8 = 10n ** 8n;

function load(kdx, own) {
  const ctx = { AFP_TEST: true, console, setTimeout: () => 0, URLSearchParams, localStorage: { getItem: () => null, setItem() {} },
    document: { getElementById: () => null, addEventListener() {} }, fetch: async () => { throw new Error('offline'); } };
  ctx.window = ctx; ctx.globalThis = ctx;
  ctx.POOLS_CONFIG = { tokens: [{ sym: 'KOIN', id: 'KOIN' }], feeTo: 'FEEWALLET' };
  // a stand-in for koilib's Contract and the page's op builder: ops come back as plain records to inspect
  ctx.Contract = function (o) { this.id = o.id; };
  ctx.TOKEN_ABI = {};
  vm.createContext(ctx);
  vm.runInContext(src('js/loopcore.js'), ctx);
  ctx.AFP = {
    T: Object.fromEntries(['AAA', 'MID'].map(id => [id, { id, sym: id, dec: 8 }])), pools: own || [], KDX_RAW: kdx || [], KDX_DONE: true, fmt: x => String(x), fromRaw: (r, d) => Number(r) / 10 ** d,
    slipBps: () => 50n, wallet: 'ME', CONTRACT: 'OWNPOOL', PERIPHERY: 'PERI', pool: { id: 'OWNPOOL' }, periphery: { id: 'PERI' },
    addAbi() {}, provider: {}, op: async (c, name, args) => ({ c: c.id, name, args }),
  };
  vm.runInContext(src('js/swap.js'), ctx);
  for (const id of ['KOIN', 'AAA', 'BBB', 'CCC', 'MID']) ctx.AFPSwapTest.addTok({ id, sym: id, dec: 8, listed: true });
  return { S: ctx.AFPSwapTest, E: ctx.AFPSwapEngine, ctx };
}
const pair = (id, a, b, ra, rb) => ({ id, token0: { id: a, symbol: a, decimals: 8 }, token1: { id: b, symbol: b, decimals: 8 }, reserve0: String(ra), reserve1: String(rb), reserveUSD: '100000' });
// KoinDX hop with its 0.25% fee, as LoopCore prices it
const hop = (rin, rout, x) => { const xi = x * 9975n; return rout * xi / (rin * 10000n + xi); };

test('a later leg is priced on the pools the earlier legs already moved', async () => {
  // KOIN -> AAA directly; KOIN -> BBB only through AAA, so both legs use the KOIN/AAA pool
  const { S } = load([pair('p1', 'KOIN', 'AAA', 10000, 10000), pair('p2', 'AAA', 'BBB', 10000, 10000)]);
  const legs = await S.planLegs('KOIN', [{ to: 'AAA', amt: 500n * E8 }, { to: 'BBB', amt: 500n * E8 }], { rough: true });
  const alone = await S.quoteWithFee('KOIN', 'BBB', 500n * E8, { rough: true });
  assert.ok(legs[1].r.out < alone.out, 'the second leg gets less than it would alone: the first leg moved KOIN/AAA');
  // by hand: leg 1 (0.1% fee taken first, no own pool) moves p1, leg 2 runs through moved p1 then p2
  const R = 10000n * E8, net = 500n * E8 - 500n * E8 / 1000n;
  const a1 = hop(R, R, net), r1 = [R + net, R - a1];
  const mid = hop(r1[0], r1[1], net), want = hop(R, R, mid);
  assert.strictEqual(legs[0].r.out, a1);
  assert.strictEqual(legs[1].r.out, want, 'second leg = the exact result after the first leg');
  assert.ok(legs[1].base.get('p1'), 'the second leg keeps the pool state it was priced on');
  assert.strictEqual(legs[0].base.size, 0, 'the first leg is priced on untouched pools');
});

test('a target that is the start token is kept, and an empty leg is skipped', async () => {
  const { S } = load([pair('p1', 'KOIN', 'AAA', 10000, 10000)]);
  const legs = await S.planLegs('KOIN', [{ to: 'KOIN', amt: 100n * E8 }, { to: 'AAA', amt: 0n }, { to: 'AAA', amt: 10n * E8 }], { rough: true });
  assert.strictEqual(legs[0].keep, true); assert.strictEqual(legs[0].r, null);
  assert.strictEqual(legs[1].keep, false); assert.strictEqual(legs[1].r, null);
  assert.ok(legs[2].r && legs[2].r.out > 0n);
  assert.strictEqual(legs[2].base.size, 0, 'kept and empty legs do not move any pool');
});

test('a leg with no route comes back with no quote instead of throwing', async () => {
  const { S } = load([pair('p1', 'KOIN', 'AAA', 10000, 10000)]);
  const legs = await S.planLegs('KOIN', [{ to: 'CCC', amt: 10n * E8 }, { to: 'AAA', amt: 10n * E8 }], { rough: true });
  assert.strictEqual(legs[0].r, null);
  assert.ok(legs[1].r.out > 0n);
});

test('the operations of all legs: fee transfer, exact approvals, and minimums that match the plan', async () => {
  const { S, E } = load([pair('p1', 'KOIN', 'AAA', 10000, 10000), pair('p2', 'AAA', 'BBB', 10000, 10000)]);
  const legs = await S.planLegs('KOIN', [{ to: 'AAA', amt: 500n * E8 }, { to: 'BBB', amt: 500n * E8 }], { rough: true });
  const k = 10000n - 50n;
  const all = [];
  for (const l of legs) { const { ops } = await E.legOps(l.r, l.base); all.push(...ops); }
  assert.deepStrictEqual(all.map(o => o.name), ['transfer', 'approve', 'swap_tokens_in', 'transfer', 'approve', 'swap_tokens_in']);
  assert.strictEqual(all[0].args.to, 'FEEWALLET'); assert.strictEqual(all[0].args.value, String(500n * E8 / 1000n));
  assert.strictEqual(all[1].args.spender, 'PERI'); assert.strictEqual(all[1].args.value, all[2].args.amountIn, 'approve exactly what the swap takes');
  // the final minimum of each leg is its planned result minus the slippage, so a plan priced in order is sendable
  assert.strictEqual(all[2].args.amountOutMin, String(legs[0].r.out * k / 10000n));
  assert.strictEqual(all[5].args.amountOutMin, String(legs[1].r.out * k / 10000n));
  assert.strictEqual(JSON.stringify(all[5].args.path), JSON.stringify(['koin', 'AAA', 'BBB']), 'two KoinDX hops in one call');
});

test('split routes that share a pool are priced one after another (no overstated total)', async () => {
  // AAA -> MID (one pool, shared) -> BBB (two pools): the split uses p1 twice
  const { S } = load([pair('p1', 'AAA', 'MID', 1000000, 1000000), pair('p2', 'MID', 'BBB', 1000, 1000), pair('p3', 'MID', 'BBB', 1000, 1000)]);
  const amt = 400n * E8;
  const r = await S.best('AAA', 'BBB', amt, { rough: true });
  assert.ok(r.split && r.parts.length === 2, 'the trade is split across p2 and p3');
  // by hand, in order: part 1 through p1 then its pool; part 2 through the moved p1 then the other pool
  const R1 = 1000000n * E8, R2 = 1000n * E8;
  const [a, b] = r.parts;
  const m1 = hop(R1, R1, a.amt), o1 = hop(R2, R2, m1);
  const m2 = hop(R1 + a.amt, R1 - m1, b.amt), o2 = hop(R2, R2, m2);
  assert.strictEqual(a.out, o1); assert.strictEqual(b.out, o2);
  assert.strictEqual(r.out, o1 + o2);
});

test('legOps gives later split routes the pool state the earlier ones left', async () => {
  const { S, E } = load([pair('p1', 'AAA', 'MID', 1000, 1000), pair('p2', 'MID', 'BBB', 1000, 1000), pair('q1', 'AAA', 'MID', 1000, 1000), pair('q2', 'MID', 'BBB', 1000, 1000)]);
  S.addTok({ id: 'MID', sym: 'MID', dec: 8, listed: true });
  const r = await S.best('AAA', 'BBB', 300n * E8, { rough: true });
  assert.ok(r.split, 'split');
  const { ops } = await E.legOps(r);
  const swaps = ops.filter(o => o.name === 'swap_tokens_in');
  for (const [i, p] of r.parts.entries()) assert.strictEqual(swaps[i].args.amountOutMin, String(p.out * 9950n / 10000n));
});

test('split across venues sharing our pool: the second route\'s own-pool minimum is priced on the moved pool', async () => {
  // AAA -> MID in our own pool (shared), then MID -> BBB in one of two KoinDX pools: each route is two segments
  const own = [{ A: 'AAA', B: 'MID', ra: 1000000n * E8, rb: 1000000n * E8, fee: 30 }];
  const { S, E, ctx } = load([pair('p2', 'MID', 'BBB', 1000, 1000), pair('p3', 'MID', 'BBB', 1000, 1000)], own);
  const r = await S.best('AAA', 'BBB', 400n * E8, { rough: true });
  assert.ok(r.split && r.parts.length === 2, 'split across p2 and p3');
  const { ops, leftovers } = await E.legOps(r);
  assert.deepStrictEqual(ops.map(o => o.name).join(), 'approve,swap,approve,swap_tokens_in,approve,swap,approve,swap_tokens_in');
  const k = 9950n, R = 1000000n * E8, [a, b] = r.parts;
  const ownHop = (rin, rout, x) => ctx.LoopCore.hopOut({ rin, rout, venue: 'own', feeBps: 30 }, x);
  const m1 = ownHop(R, R, a.amt), m2 = ownHop(R + a.amt, R - m1, b.amt);
  assert.strictEqual(ops[0].args.spender, 'OWNPOOL'); assert.strictEqual(ops[0].args.value, ops[1].args.amount_in);
  assert.strictEqual(ops[1].args.min_out, String(m1 * k / 10000n));
  assert.strictEqual(ops[5].args.min_out, String(m2 * k / 10000n), 'second route: priced after the first moved our pool');
  assert.strictEqual(ops[5].args.amount_in, String(b.amt));
  assert.strictEqual(ops[3].args.amountIn, String(m1 * k / 10000n), 'the KoinDX segment takes only the guaranteed amount');
  assert.strictEqual(ops[3].args.amountOutMin, String(a.out * k / 10000n));
  assert.strictEqual(leftovers.length, 2);
});

test('legOps always uses the user\'s own slippage; a bad leg amount is rejected', async () => {
  const { S, E, ctx } = load([pair('p1', 'KOIN', 'AAA', 10000, 10000)]);
  const r = await S.quoteWithFee('KOIN', 'AAA', 10n * E8, { rough: true });
  ctx.AFP.slipBps = () => 100n;
  const { ops } = await E.legOps(r, null, 0n); // an extra argument is ignored
  assert.strictEqual(ops.find(o => o.name === 'swap_tokens_in').args.amountOutMin, String(r.out * 9900n / 10000n));
  await assert.rejects(S.planLegs('KOIN', [{ to: 'AAA', amt: 5 }]), /BigInt/);
});

test('the engine is public for the rebalance page; the test hooks stay test-only', () => {
  const s = src('js/swap.js');
  assert.match(s, /window\.AFPSwapEngine = \{/);
  const eng = s.slice(s.indexOf('window.AFPSwapEngine = {'), s.indexOf('async function doSwap'));
  assert.ok(!/setPools|POOLS\s*=|FEE_TO|FROM\s*=/.test(eng), 'the public engine cannot change pools, the fee wallet or the swap box');
  assert.match(s, /if \(window\.AFP_TEST === true\) window\.AFPSwapTest = /);
  assert.match(s, /const \{ ops, leftovers \} = await legOps\(r\);/, 'the swap box builds its transaction through the shared legOps');
});
