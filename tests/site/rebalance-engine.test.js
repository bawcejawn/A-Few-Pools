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
// every middle token's code is read before a transaction is built and pinned (AB-045): a fixed, readable code record
const CODE_READER = { invokeGetContractMetadata: async () => ({ value: { hash: '0x1220' + 'cd'.repeat(32) } }) };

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
  vm.runInContext(src('js/token-safety.js'), ctx); // as on the page: the middle-token code check needs it
  ctx.AFP = {
    T: Object.fromEntries(['AAA', 'MID'].map(id => [id, { id, sym: id, dec: 8 }])), pools: own || [], KDX_RAW: kdx || [], KDX_DONE: true, fmt: x => String(x), fromRaw: (r, d) => Number(r) / 10 ** d,
    slipBps: () => 50n, wallet: 'ME', CONTRACT: 'OWNPOOL', PERIPHERY: 'PERI', pool: { id: 'OWNPOOL' }, periphery: { id: 'PERI' },
    addAbi() {}, provider: CODE_READER, op: async (c, name, args) => ({ c: c.id, name, args }),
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
  // two steps: the first gives up half of the room between the quote and the route's minimum (swap-hop-room.test.js)
  const step1 = (m, p) => String(m - m * (p.out - p.out * k / 10000n) / (p.out * 2n));
  assert.strictEqual(ops[1].args.min_out, step1(m1, a));
  assert.strictEqual(ops[5].args.min_out, step1(m2, b), 'second route: priced after the first moved our pool');
  assert.strictEqual(ops[5].args.amount_in, String(b.amt));
  assert.strictEqual(ops[3].args.amountIn, step1(m1, a), 'the KoinDX segment takes only the guaranteed amount');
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
  assert.ok(!/setPools|POOLS\s*=|FEE_TO\s*=|FROM\s*=/.test(eng), 'the public engine cannot change pools, the fee wallet or the swap box');
  assert.match(s, /if \(window\.AFP_TEST === true\) window\.AFPSwapTest = /);
  assert.match(s, /const \{ ops, leftovers \} = await legOps\(r\);/, 'the swap box builds its transaction through the shared legOps');
});

test('batchOps: one fee transfer for the whole transaction, then each leg without its own fee', async () => {
  const { S, E } = load([pair('p1', 'KOIN', 'AAA', 10000, 10000), pair('p2', 'KOIN', 'BBB', 10000, 10000)]);
  const legs = await S.planLegs('KOIN', [{ to: 'AAA', amt: 100n * E8 }, { to: 'KOIN', amt: 50n * E8 }, { to: 'BBB', amt: 200n * E8 }], { rough: true });
  const { ops, feeIn } = await E.batchOps(legs);
  assert.strictEqual(ops.map(o => o.name).join(), 'transfer,approve,swap_tokens_in,approve,swap_tokens_in');
  assert.strictEqual(feeIn, 300n * E8 / 1000n, '0.1% of the swapped legs only (the kept leg pays nothing)');
  assert.strictEqual(ops[0].args.to, 'FEEWALLET'); assert.strictEqual(ops[0].args.value, String(feeIn));
  assert.strictEqual(ops[2].args.amountOutMin, String(legs[0].r.out * 9950n / 10000n));
  assert.strictEqual(ops[4].args.amountOutMin, String(legs[2].r.out * 9950n / 10000n));
  assert.strictEqual(E.segCount(legs[0].r), 1);
});

// ---------- the rebalance page (js/rebalance.js) ----------
function loadPage() {
  const L = load([pair('p1', 'KOIN', 'AAA', 10000, 10000), pair('p2', 'AAA', 'BBB', 10000, 10000)]);
  vm.runInContext(src('js/official-tokens.js'), L.ctx);
  vm.runInContext(src('js/rebalance.js'), L.ctx);
  return { ...L, R: L.ctx.AFPRebalanceTest };
}

test('rebalance page: the amounts of all targets add up exactly to what you put in', () => {
  const { R } = loadPage();
  R.set('KOIN', [{ to: 'AAA', pct: '33.33' }, { to: 'BBB', pct: '33.33' }, { to: 'KOIN', pct: '33.34' }]);
  assert.strictEqual(R.problems(), '');
  const amt = 1234567891n, legs = R.legsFor(amt);
  assert.strictEqual(legs.reduce((s, l) => s + l.amt, 0n), amt);
  assert.strictEqual(legs[0].amt, amt * 3333n / 10000n);
});

test('rebalance page: bad inputs are caught before anything is priced', () => {
  const { R } = loadPage();
  R.set('KOIN', []); assert.match(R.problems(), /Add a target/);
  R.set('KOIN', [{ to: 'AAA', pct: '50' }, { to: 'AAA', pct: '50' }]); assert.match(R.problems(), /only be listed once/);
  R.set('KOIN', [{ to: 'AAA', pct: '50' }, { to: 'BBB', pct: '' }]); assert.match(R.problems(), /every target a percentage/);
  R.set('KOIN', [{ to: 'AAA', pct: '50' }, { to: 'BBB', pct: '40' }]); assert.match(R.problems(), /add up to 100%/);
  assert.strictEqual(R.pctBps('101'), 0); assert.strictEqual(R.pctBps('-5'), 0); assert.strictEqual(R.pctBps('12,5'), 1250);
});

test('rebalance page: Baskets add up to 100% and use only official tokens', () => {
  const { R, ctx } = loadPage();
  const off = new Set(ctx.OFFICIAL_TOKENS.koinos.map(t => t.sym));
  assert.ok(R.BASKETS.length >= 4);
  for (const b of R.BASKETS) {
    assert.strictEqual(b.mix.reduce((s, [, p]) => s + p, 0), 100, b.name);
    // an entry is an official symbol, or a token pinned by its address (used only while KoinDX lists it)
    for (const [e] of b.mix) {
      if (typeof e === 'string') assert.ok(off.has(e), `${b.name}: ${e} is official`);
      else { assert.match(e.id, /^1[1-9A-HJ-NP-Za-km-z]{25,40}$/, `${b.name}: ${e.sym} pinned by address`); assert.ok(!off.has(e.sym), `${b.name}: ${e.sym} is not an official symbol`); }
    }
  }
});

test('rebalance page: a Basket pinning a token by address shows only while that token is on a token list (AB-003)', () => {
  const { R, ctx } = loadPage();
  const ALT = '1QaxTokenAddressxxxxxxxxxxxxxxx', UP = ctx.OFFICIAL_TOKENS.koinos.find(t => t.sym === 'UP').id;
  const b = { mix: [['UP', 60], [{ sym: 'ALT', id: ALT }, 40]] };
  assert.strictEqual(R.readyRows(b).length, 0, 'unknown token: the whole Basket is hidden, never shown short of 100%');
  ctx.AFPSwapTest.addTok({ id: ALT, sym: 'ALT', dec: 8, listed: false });
  assert.strictEqual(R.readyRows(b).length, 0, 'a token that is known but not listed is not enough');
  ctx.AFPSwapTest.addTok({ id: ALT, sym: 'ALT', dec: 8, listed: true });
  assert.strictEqual(R.readyRows(b).map(r => `${r.to}:${r.pct}`).join(), `${UP}:60,${ALT}:40`);
  assert.strictEqual(R.readyRows({ mix: [[{ sym: 'X', id: 'not an address' }, 100]] }).length, 0, 'a bad address is refused');
  assert.strictEqual(R.readyRows({ mix: [[{ sym: 'UP', id: UP }, 100]] }).length, 0, 'an official token must be named by its symbol');
});

test('rebalance page: legs are grouped into transactions of at most 4 swaps, in order', async () => {
  const { S, R } = loadPage();
  const legs = await S.planLegs('KOIN', ['AAA', 'BBB', 'AAA', 'BBB', 'AAA', 'BBB'].map(to => ({ to, amt: 10n * E8 })), { rough: true });
  // KOIN -> AAA is one swap; KOIN -> BBB goes through two KoinDX pools in ONE swap call
  const bs = R.batchesOf(legs);
  assert.strictEqual(bs.map(b => b.length).join(), '4,2');
  assert.strictEqual(bs.flat().map(l => l.to).join(), 'AAA,BBB,AAA,BBB,AAA,BBB');
  assert.ok(R.manaFor(4, true) > 5, 'a 4-swap transaction needs more than the usual 5 KOIN mana limit');
});

test('rebalance page: re-prices later transactions, stops past slippage, and raises the mana limit within a cap', () => {
  const s = src('js/rebalance.js'), p = src('js/pools.js');
  assert.match(s, /E\(\)\.fresh\(\); await A\(\)\.loadPools\(\);\s*const re = await E\(\)\.planLegs/);
  assert.match(s, /l\.r\.out < b0\[j\]\.r\.out \* K \/ 10000n\) throw/);
  assert.match(s, /if \(l\.r\.fee && !b0\[j\]\.r\.fee\) throw/, 'a leg that was fee-free when confirmed never starts paying the fee');
  assert.match(s, /l\.floor = b0\[j\]\.r\.out \* K \/ 10000n/, 'later transactions keep the confirmed "at least"');
  assert.match(s, /!\(res && res\.confirmed\)\) throw/, 'the next transaction waits for the previous one to confirm');
  assert.match(p, /return \{ id, confirmed \};/);
  const go = s.slice(s.indexOf('async function go()'), s.indexOf('// ---------- wiring'));
  assert.strictEqual((go.match(/\bFROM\b/g) || []).length, 2, 'go() reads the start token once and keeps it (plus one comment)');
  assert.match(go, /lock\(true\)/); assert.match(go, /lock\(false\)/);
  assert.match(s, /await A\(\)\.review\(/);
  assert.match(s, /A\(\)\.send\(ops, [^;]*\{ rcMax: /);
  assert.match(p, /rc_limit: String\(manaLimit\(rc, ops, opts\.rcMax\)\)/);
  assert.match(p, /const rcCap = \(rc, nOps, rcMax\) => Math\.min\(rc, 30e8, [^\n]*Math\.min\(\+rcMax \|\| 0, 30e8\)\)\);/, 'capped at 30 KOIN and the wallet\'s mana');
  assert.match(s, /if \(window\.AFP_TEST === true\) window\.AFPRebalanceTest = /);
});

test('legOps floor: each route\'s minimum is raised to its share of the confirmed "at least", never above its quote', async () => {
  const { S, E } = load([pair('p1', 'AAA', 'MID', 1000, 1000), pair('p2', 'MID', 'BBB', 1000, 1000), pair('q1', 'AAA', 'MID', 1000, 1000), pair('q2', 'MID', 'BBB', 1000, 1000)]);
  const r = await S.best('AAA', 'BBB', 300n * E8, { rough: true });
  assert.ok(r.split);
  const floor = r.out * 9990n / 10000n; // stricter than 0.5% slippage
  const { ops } = await E.batchOps([{ r, base: null, floor }]);
  const mins = ops.filter(o => o.name === 'swap_tokens_in').map(o => BigInt(o.args.amountOutMin));
  assert.ok(mins.reduce((a, b) => a + b, 0n) >= floor, 'together the routes guarantee the floor');
  for (const [i, p] of r.parts.entries()) assert.ok(mins[i] <= p.out && mins[i] > p.out * 9950n / 10000n);
  const plain = (await E.batchOps([{ r, base: null }])).ops.filter(o => o.name === 'swap_tokens_in').map(o => o.args.amountOutMin);
  assert.strictEqual(plain.join(), r.parts.map(p => String(p.out * 9950n / 10000n)).join(), 'no floor: the usual minimums');
});

test('batchOps with a mix: only the legs that avoid our pools pay the fee', async () => {
  // AAA is not one of the six fee tokens, so the KOIN leg's fee is 0.1% of the KOIN it gets, after the swaps (Carl 2026-12-04)
  const own = [{ A: 'AAA', B: 'MID', ra: 10000n * E8, rb: 10000n * E8, fee: 30 }];
  const { S, E } = load([pair('p2', 'AAA', 'KOIN', 10000, 10000)], own);
  const legs = await S.planLegs('AAA', [{ to: 'MID', amt: 100n * E8 }, { to: 'KOIN', amt: 200n * E8 }], { rough: true });
  assert.strictEqual(legs[0].r.fee, null, 'our own pool: no fee');
  assert.ok(legs[1].r.fee && legs[1].r.fee.after);
  const { ops, feeIn } = await E.batchOps(legs);
  assert.strictEqual(feeIn, legs[1].r.gross / 1000n);
  assert.strictEqual(ops.map(o => o.name).join(), 'approve,swap,approve,swap_tokens_in,transfer');
  assert.strictEqual(ops[4].args.value, String(feeIn)); assert.strictEqual(ops[4].args.to, 'FEEWALLET');
});

test('rebalance from a token that is not one of the six: each leg into KOIN or one of the six pays in what it gets, after the swaps; a leg into another token pays none', async () => {
  const { S, E } = load([pair('p1', 'AAA', 'KOIN', 10000, 10000), pair('p2', 'AAA', 'BBB', 10000, 10000)]);
  const legs = await S.planLegs('AAA', [{ to: 'KOIN', amt: 100n * E8 }, { to: 'BBB', amt: 200n * E8 }], { rough: true });
  assert.ok(legs[0].r.fee.after); assert.strictEqual(legs[0].r.fee.token, 'KOIN');
  assert.strictEqual(legs[1].r.fee, null);
  const { ops, fees } = await E.batchOps(legs);
  assert.strictEqual(ops.map(o => o.name).join(), 'approve,swap_tokens_in,approve,swap_tokens_in,transfer');
  assert.strictEqual(ops[4].c, 'KOIN'); assert.strictEqual(ops[4].args.value, String(legs[0].r.fee.feeIn));
  assert.strictEqual(fees.length, 1);
});

// ---------- the whole send flow of the rebalance page, with a fake wallet ----------
function loadFlow({ onSend, confirmed = true, official = [], search = '', store = null, view = undefined } = {}) {
  const els = {};
  const el = id => {
    if (els[id]) return els[id];
    const e = els[id] = { id, value: '', textContent: '', hidden: false, disabled: false, className: '', addEventListener() {}, querySelector: () => ({}), setAttribute() {}, classList: { toggle() {}, remove() {}, contains: () => false } };
    // like a real page: writing a box's HTML replaces the elements inside it (the safety box's "I checked" tick)
    let html = ''; Object.defineProperty(e, 'innerHTML', { get: () => html, set: v => { html = v; if (id === 'rbSafety') delete els.rbOk; } });
    return e;
  };
  const ctx = { AFP_TEST: true, console, setTimeout: () => 0, clearTimeout() {}, URLSearchParams, location: { search, origin: 'https://afewpools.com', pathname: '/' },
    localStorage: store ? { getItem: k => (k in store ? store[k] : null), setItem: (k, v) => { store[k] = v; } } : { getItem: () => null, setItem() {} },
    document: { getElementById: el, addEventListener() {}, querySelector: () => null, querySelectorAll: () => [], readyState: 'complete' }, fetch: async () => { throw new Error('offline'); } };
  ctx.window = ctx; ctx.globalThis = ctx; if (view) ctx.AFP_VIEW = view;
  ctx.POOLS_CONFIG = { tokens: [{ sym: 'KOIN', id: 'KOIN' }], feeTo: 'FEEWALLET' };
  ctx.Contract = function (o) { this.id = o.id; }; ctx.TOKEN_ABI = {};
  vm.createContext(ctx);
  vm.runInContext(src('js/loopcore.js'), ctx);
  vm.runInContext(src('js/token-safety.js'), ctx); // loads before swap.js, as on the page (the copycat block needs it)
  const syms = ['KOIN', 'AAA', 'BBB', 'CCC', 'DDD', 'EEE'];
  const R0 = 100000n * E8;
  const pools = syms.slice(1).map(s => ({ A: 'KOIN', B: s, ra: R0, rb: R0, fee: 30 }));
  const sends = [], reviews = [];
  ctx.AFP = {
    T: Object.fromEntries(syms.map(s => [s, { id: s, sym: s, dec: 8 }])), pools, KDX_RAW: [], KDX_DONE: true,
    fmt: x => String(x), fromRaw: (r, d) => Number(r) / 10 ** d, toRaw: (x, d = 8) => BigInt(Math.round(parseFloat(x) * 10 ** d)), pxOf: () => 0,
    slipBps: () => 50n, wallet: 'ME', CONTRACT: 'OWNPOOL', PERIPHERY: 'PERI', pool: { id: 'OWNPOOL' }, periphery: { id: 'PERI' },
    W: { address: 'ME', bal: { KOIN: 10000n * E8 }, mana: 9999 }, addAbi() {}, provider: CODE_READER, lookupToken: async id => ({ id, sym: id, dec: 8 }) /* the token's own contract (AB-044) */, op: async (c, name, args) => ({ c: c.id, name, args }),
    ensureConnected: async () => true, upgradeCheck: async () => {}, loadPools: async () => {}, toast() {}, guarded: f => f, onRefresh: [],
    review: async o => { reviews.push(o); return true; },
    send: async (ops, label, opts) => { sends.push({ ops, label, opts }); if (onSend) onSend(sends.length, ctx); return { id: 'tx' + sends.length, confirmed }; },
  };
  vm.runInContext(src('js/swap.js'), ctx);
  for (const s of syms) ctx.AFPSwapTest.addTok({ id: s, sym: s, dec: 8, listed: true });
  ctx.OFFICIAL_TOKENS = { koinos: official };
  vm.runInContext(src('js/rebalance.js'), ctx);
  const R = ctx.AFPRebalanceTest;
  if (official.length || search) return { R, ctx, sends, reviews, el };
  R.set('KOIN', ['AAA', 'BBB', 'CCC', 'DDD', 'EEE'].map(to => ({ to, pct: '20' })));
  el('rbIn').value = '1000';
  return { R, ctx, sends, reviews, el };
}
const swapsOf = s => s.ops.filter(o => o.name === 'swap');

test('send flow: one confirm, then 2 transactions; the second keeps the confirmed minimums and a raised mana limit', async () => {
  const F = loadFlow();
  await F.R.go();
  assert.strictEqual(F.reviews.length, 1);
  assert.strictEqual(F.sends.length, 2, '5 one-swap legs = 4 + 1');
  assert.strictEqual(swapsOf(F.sends[0]).length, 4); assert.strictEqual(swapsOf(F.sends[1]).length, 1);
  for (const s of F.sends) { assert.ok(s.opts.rcMax > 5e8 && s.opts.rcMax <= 30e8, `rcMax ${s.opts.rcMax}`); assert.ok(s.ops.every(o => o.name !== 'transfer'), 'our own pools: no fee'); }
  const promised = F.reviews[0].rows.find(r => /^EEE/.test(r[0]))[1];
  const atLeast = promised.match(/at least ([\d.e+-]+)/)[1];
  assert.ok(Number(swapsOf(F.sends[1])[0].args.min_out) / 1e8 >= Number(atLeast) - 1e-8, 'never below the "at least" shown');
  assert.match(F.el('rbStatus').textContent, /Rebalance done/);
});

test('send flow: prices moved past the slippage limit after the first transaction: the rest is not sent', async () => {
  const F = loadFlow({ onSend: (n, ctx) => { if (n === 1) ctx.AFP.pools.find(p => p.B === 'EEE').rb /= 2n; } });
  await assert.rejects(F.R.go(), /moved more than your slippage/);
  assert.strictEqual(F.sends.length, 1);
  assert.match(F.el('rbStatus').textContent, /Stopped\. Already done: AAA, BBB, CCC, DDD/);
});

test('send flow: changing the start token while sending changes nothing that is sent', async () => {
  const F = loadFlow({ onSend: (n, ctx) => { if (n === 1) ctx.AFPRebalanceTest.set('AAA', [{ to: 'BBB', pct: '100' }]); } });
  await F.R.go();
  assert.strictEqual(F.sends.length, 2);
  const ap = F.sends[1].ops.find(o => o.name === 'approve');
  assert.strictEqual(ap.c, 'KOIN', 'the second transaction still spends KOIN, the token you confirmed');
  assert.strictEqual(F.sends[1].ops.find(o => o.name === 'swap').args.token_out, 'EEE');
});

test('send flow: an unconfirmed transaction stops the next one, and the last one is not called done', async () => {
  const F = loadFlow({ confirmed: false });
  await assert.rejects(F.R.go(), /not confirmed yet/);
  assert.strictEqual(F.sends.length, 1);
  assert.doesNotMatch(F.el('rbStatus').textContent, /Already done/, 'an unconfirmed transaction is not called done');
  const G = loadFlow({ confirmed: false });
  G.R.set('KOIN', [{ to: 'AAA', pct: '50' }, { to: 'BBB', pct: '50' }]);
  await G.R.go();
  assert.strictEqual(G.sends.length, 1);
  assert.match(G.el('rbStatus').textContent, /not confirmed yet/);
});

// ---------- polish: share links, your own Baskets ----------
test('share links: official tokens only, must add up to 100%, and round-trip', () => {
  const { R, ctx } = loadPage();
  ctx.location = { origin: 'https://afewpools.com', pathname: '/' };
  const id = s => ctx.OFFICIAL_TOKENS.koinos.find(t => t.sym === s).id;
  const rows = R.parseShare('KOIN:60,VHP:40');
  assert.strictEqual(rows.map(r => r.to).join(), [id('KOIN'), id('VHP')].join());
  for (const bad of ['KOIN:60,VHP:30', 'KOIN:60,FAKE:40', 'KOIN:50,KOIN:50', 'KOIN:100,VHP:0', `${id('KOIN')}:100`, 'KOIN:60;VHP:40', '<img>:100', '', null, 'A:1,'.repeat(11), 'KOIN:10,VHP:10,vETH:10,vUSDT:10,vUSDC:10,UP:10,KOIN:10,VHP:10,vETH:10,vUSDT:10,vUSDC:10'])
    assert.strictEqual(R.parseShare(bad), null, `rejected: ${bad}`);
  const link = R.shareLink([{ to: id('vUSDT'), pct: '50' }, { to: id('vUSDC'), pct: '50' }]);
  assert.strictEqual(link, 'https://afewpools.com/?view=rebalance&rb=vUSDT:50,vUSDC:50#rebalance');
  assert.strictEqual(R.parseShare(new URLSearchParams(link.split('?')[1].split('#')[0]).get('rb')).length, 2);
  assert.strictEqual(R.shareLink([{ to: 'AAA', pct: '100' }]), '', 'a token that is not official is never put in a link');
});

test('your own Baskets: only well-formed ones are used', () => {
  const { R, ctx } = loadPage();
  const A1 = '1N8iYrYEJdCVK1rhbqv3qZUzHcpoeKmFnj', A2 = '12VoHz41a4HtfiyhTWbg9RXqGMRbYk6pXh';
  const saved = [
    { name: 'Mine', mix: [[A1, 30], [A2, 70]] },
    { name: 'Bad sum', mix: [[A1, 30], [A2, 60]] },
    { name: 'Dup', mix: [[A1, 50], [A1, 50]] },
    { name: 'Not an address', mix: [['<script>', 100]] },
    { name: '', mix: [[A1, 100]] },
    { name: 'x'.repeat(41), mix: [[A1, 100]] },
    'junk', null,
  ];
  ctx.localStorage = { getItem: () => JSON.stringify(saved), setItem() {} };
  assert.strictEqual(R.mine().map(b => b.name).join(), 'Mine');
  ctx.localStorage = { getItem: () => '{not json', setItem() {} };
  assert.strictEqual(R.mine().length, 0);
  ctx.localStorage = { getItem() { throw new Error('blocked'); }, setItem() {} };
  assert.strictEqual(R.mine().length, 0, 'blocked storage: no crash');
});

// official tokens for the page-level tests below (same ids as the fake pools: KOIN plus AAA..EEE)
const OFFL = ['KOIN', 'AAA', 'BBB', 'CCC', 'DDD', 'EEE'].map(s => ({ sym: s, id: s, dec: 8 }));

test('a share link fills in the mix at start and sends nothing; a bad link falls back to a Basket', async () => {
  const F = loadFlow({ official: OFFL, search: '?rb=AAA:60,BBB:40' });
  assert.strictEqual(F.R.rows().map(r => `${r.to}:${r.pct}`).join(), 'AAA:60,BBB:40');
  assert.match(F.el('rbNote').textContent, /shared link/);
  assert.strictEqual(F.sends.length + F.reviews.length, 0, 'opening a link never reviews or sends');
  for (const q of ['?rb=AAA:60,FAKE:40', '?rb=1N8iYrYEJdCVK1rhbqv3qZUzHcpoeKmFnj:100', '?rb=AAA:50,BBB:40']) {
    const G = loadFlow({ official: OFFL, search: q });
    assert.ok(!G.R.rows().some(r => r.to === 'FAKE' || r.to.startsWith('1N8')), q);
    assert.doesNotMatch(G.el('rbNote').textContent, /shared link/, q);
  }
});

test('a saved Basket with a token that is no longer listed: the token is left out, you are told, and sending is blocked', () => {
  const UNL = '1UnListedTokenAddressXXXXXXXXXXXXa'.replace(/[^1-9A-HJ-NP-Za-km-z]/g, 'z');
  const A1 = '1N8iYrYEJdCVK1rhbqv3qZUzHcpoeKmFnj';
  const off2 = [...OFFL, { sym: 'vUSDC', id: A1, dec: 8 }];
  const store2 = { 'afp.rbBaskets': JSON.stringify([{ name: 'Old', mix: [[A1, 70], [UNL, 30]] }]) };
  const G = loadFlow({ official: off2, store: store2 });
  G.R.useBasket('m0');
  assert.strictEqual(G.R.rows().map(r => r.to).join(), A1);
  assert.match(G.el('rbNote').textContent, /1 token in this Basket is no longer on a token list/);
  assert.match(G.R.problems(), /add up to 100%/);
  assert.doesNotMatch(G.el('rbBaskets').innerHTML, /UNL|>zUnListed/, 'the unlisted token is not shown by a name');
  assert.match(G.el('rbBaskets').innerHTML, /unlisted /);
});

test('save, replace and delete your own Basket', () => {
  const store = {};
  const F = loadFlow({ official: OFFL.concat([{ sym: 'vUSDC', id: '1N8iYrYEJdCVK1rhbqv3qZUzHcpoeKmFnj', dec: 8 }, { sym: 'vUSDT', id: '12VoHz41a4HtfiyhTWbg9RXqGMRbYk6pXh', dec: 8 }]), store });
  F.ctx.AFPSwapTest.addTok({ id: '1N8iYrYEJdCVK1rhbqv3qZUzHcpoeKmFnj', sym: 'vUSDC', dec: 8, listed: true });
  F.ctx.AFPSwapTest.addTok({ id: '12VoHz41a4HtfiyhTWbg9RXqGMRbYk6pXh', sym: 'vUSDT', dec: 8, listed: true });
  F.R.set('KOIN', [{ to: '1N8iYrYEJdCVK1rhbqv3qZUzHcpoeKmFnj', pct: '50' }, { to: '12VoHz41a4HtfiyhTWbg9RXqGMRbYk6pXh', pct: '50' }]);
  F.el('rbName').value = 'Dollars';
  F.R.saveCurrent();
  assert.match(F.el('rbNote').textContent, /Saved "Dollars"/);
  assert.strictEqual(F.R.mine().length, 1);
  F.el('rbName').value = 'Dollars'; F.R.saveCurrent();
  assert.match(F.el('rbNote').textContent, /Replaced "Dollars"/);
  assert.strictEqual(F.R.mine().length, 1);
  F.el('rbName').value = ''; F.R.saveCurrent();
  assert.match(F.el('rbNote').textContent, /name first/);
  F.R.set('KOIN', [{ to: 'AAA', pct: '50' }]); F.el('rbName').value = 'Bad'; F.R.saveCurrent();
  assert.match(F.el('rbNote').textContent, /add up to 100%/);
  assert.strictEqual(F.R.mine().length, 1, 'an unfinished mix is not saved');
  assert.match(F.el('rbBaskets').innerHTML, /Dollars/);
  F.el('rbBaskets').onclick({ target: { closest: sel => (sel === 'button[data-del]' ? { dataset: { del: 'm0' } } : null) } });
  assert.strictEqual(F.R.mine().length, 0, 'deleted');
  assert.doesNotMatch(F.el('rbBaskets').innerHTML, /Dollars/);
});

// ---------- custom token addresses as Rebalance targets ----------
const PASTE = '1PasteTokenAddrXXXXXXXXXXXXXXXXXa'.replace(/[^1-9A-HJ-NP-Za-km-z]/g, 'z');
function loadPaste(extra = {}) {
  const store = extra.store || {};
  const F = loadFlow({ official: OFFL, store });
  F.ctx.AFP.lookupToken = async id => ({ id, sym: 'NEWT', name: 'New token', dec: 8 });
  // a KoinDX-style pool for the pasted token, so it can be reached (as an end token only)
  F.ctx.AFP.pools.push({ A: 'KOIN', B: 'NEWT', ra: 100000n * E8, rb: 100000n * E8, fee: 30 });
  F.ctx.AFP.T.NEWT = { id: PASTE, sym: 'NEWT', dec: 8 };
  return { ...F, store };
}

test('pasting an address adds it as a target with its safety card, and sending needs the "I checked" tick', async () => {
  const F = loadPaste();
  F.R.set('KOIN', [{ to: 'AAA', pct: '50' }]);
  F.el('rbAddr').value = '  ' + PASTE + ' ';
  await F.R.addAddress();
  const rows = F.R.rows();
  assert.strictEqual(rows[1].to, PASTE);
  assert.match(F.el('rbNote').textContent, /not on a token list/);
  assert.ok(JSON.parse(F.store['afp-custom-tokens']).some(t => t.id === PASTE), 'remembered like the swap box pastes');
  rows[1].pct = '50';
  F.R.set('KOIN', rows); F.R.paintSafety();
  F.el('rbOk').checked = false;
  assert.match(F.R.problems(), /Tick "I checked"/);
  await assert.rejects(F.R.go(), /Tick "I checked"/);
  assert.strictEqual(F.sends.length, 0, 'nothing is sent without the tick');
});

test('a bad address is refused, and pasted tokens are never offered as the start token', async () => {
  const F = loadPaste();
  F.el('rbAddr').value = 'not-an-address';
  await assert.rejects(F.R.addAddress(), /not a Koinos token address/);
  F.el('rbAddr').value = PASTE; await F.R.addAddress();
  assert.ok(F.R.options('AAA').includes('Unlisted (check them)'), 'offered as a target');
  assert.ok(!F.R.options('KOIN', { targets: false }).includes(PASTE), 'not offered as the start token');
});

test('a pasted token is only ever the end of a route, never a hop in the middle', async () => {
  const F = loadPaste();
  F.el('rbAddr').value = PASTE; await F.R.addAddress();
  // the only way from KOIN to AAA that is not direct would go through the pasted token: never used
  F.ctx.AFP.pools.push({ A: 'NEWT', B: 'AAA', ra: 100000n * E8, rb: 100000n * E8, fee: 30 });
  F.ctx.AFPSwapEngine.tokens(); // rebuild the pool graph
  const paths = F.ctx.AFPSwapTest.paths('KOIN', 'AAA');
  assert.ok(paths.length >= 1);
  assert.ok(paths.every(r => r.hops.every(h => h.to !== PASTE && h.from !== PASTE)), 'no route through the pasted token');
  assert.ok(F.ctx.AFPSwapTest.paths('KOIN', PASTE).length >= 1, 'but it can be the token you get');
});

test('your saved Basket keeps a token you pasted yourself; share links still refuse it', async () => {
  const store = { 'afp.rbBaskets': JSON.stringify([{ name: 'Mine', mix: [[PASTE, 100]] }]) };
  const F = loadPaste({ store });
  F.el('rbAddr').value = PASTE; await F.R.addAddress();
  F.R.useBasket('m0');
  assert.strictEqual(F.R.rows().map(r => r.to).join(), PASTE);
  F.ctx.location.origin = 'https://afewpools.com';
  assert.strictEqual(F.R.shareLink(F.R.rows()), '');
});

const PASTE2 = '1SecondPastedXXXXXXXXXXXXXXXXXXXb'.replace(/[^1-9A-HJ-NP-Za-km-z]/g, 'z');
test('a tick given for one unlisted token never covers a newly added one; with the tick, it prices and sends', async () => {
  const F = loadPaste();
  F.el('rbAddr').value = PASTE; await F.R.addAddress();
  F.R.set('KOIN', [{ to: 'AAA', pct: '50' }, { to: PASTE, pct: '50' }]); F.R.paintSafety();
  assert.match(F.el('rbSafety').innerHTML, /could take other tokens from your wallet/);
  F.el('rbOk').checked = true;
  assert.strictEqual(F.R.problems(), '', 'ticked: ready');
  F.R.paintSafety(); assert.strictEqual(F.el('rbOk').checked, true, 'same tokens: the tick stays');
  F.el('rbAddr').value = PASTE2; await F.R.addAddress();
  F.R.set('KOIN', [{ to: 'AAA', pct: '40' }, { to: PASTE, pct: '30' }, { to: PASTE2, pct: '30' }]); F.R.paintSafety();
  assert.match(F.R.problems(), /Tick "I checked"/, 'a new unlisted token needs a new tick');
  // tick again and send: the review names the unlisted token with its address
  F.R.set('KOIN', [{ to: 'AAA', pct: '50' }, { to: PASTE, pct: '50' }]); F.R.paintSafety(); F.el('rbOk').checked = true;
  F.el('rbIn').value = '100';
  await F.R.go();
  assert.strictEqual(F.sends.length, 1);
  assert.ok(F.reviews[0].rows.some(r => r[0].startsWith(`NEWT (unlisted ${PASTE.slice(0, 6)}`)), 'the confirm screen shows it is unlisted');
});

test('a planted "listed" entry in the pasted-token memory stays unlisted; malformed entries are ignored', () => {
  const store = { 'afp-custom-tokens': JSON.stringify([{ id: PASTE, sym: 'KOIN', dec: 8, listed: true }, { id: 'koin', sym: 'X', dec: 8 }, { id: PASTE2, sym: 'Y', dec: 99 }, null, 'junk']) };
  const F = loadFlow({ official: OFFL, store });
  const E = F.ctx.AFPSwapEngine;
  assert.strictEqual(E.isCustom(PASTE), true);
  assert.strictEqual(E.isCustom('koin'), false, 'not an address');
  assert.strictEqual(E.isCustom(PASTE2), false, 'impossible decimals');
  assert.match(F.R.label(PASTE), /unlisted/, 'even when it calls itself KOIN');
  assert.notStrictEqual(E.tok(PASTE).listed, true, 'never listed');
  assert.strictEqual(E.tok('KOIN').sym, 'KOIN', 'the real KOIN entry is untouched');
  assert.strictEqual(E.isCustom(['x']), false);
});

test('a pasted token reporting impossible decimals is refused', async () => {
  const F = loadPaste();
  F.ctx.AFP.lookupToken = async id => ({ id, sym: 'BAD', name: 'Bad', dec: 255 });
  F.el('rbAddr').value = PASTE2;
  await assert.rejects(F.R.addAddress(), /255 decimals/);
  assert.ok(!F.R.rows().some(r => r.to === PASTE2));
});

// ---------- Balance the rest (locks) ----------
test('balance the rest: locked targets keep their %, the rest share what is left, total exactly 100%', () => {
  const { R } = loadFlow();
  const pct = rows => rows.map(r => r.pct).join(',');
  const sum = rows => rows.reduce((t, r) => t + R.pctBps(r.pct), 0);
  let b = R.balanceRest([{ to: 'AAA', pct: '70', lock: true }, { to: 'BBB', pct: '' }, { to: 'CCC', pct: '5' }]);
  assert.strictEqual(pct(b.rows), '70,15,15'); assert.strictEqual(sum(b.rows), 10000);
  assert.strictEqual(b.rows[0].lock, true); assert.ok(!b.rows[1].lock, 'filled rows stay unlocked');
  b = R.balanceRest([{ to: 'AAA', pct: '50', lock: true }, { to: 'BBB', pct: '' }, { to: 'CCC', pct: '' }, { to: 'DDD', pct: '' }]);
  assert.strictEqual(sum(b.rows), 10000, 'odd remainder: the last unlocked row takes the leftover'); assert.strictEqual(b.rows[3].pct, '16.68');
  b = R.balanceRest([{ to: 'AAA', pct: '30' }, { to: 'BBB', pct: '30', lock: true }, { to: 'CCC', pct: '20', lock: true }]);
  assert.strictEqual(pct(b.rows), '50,30,20', 'unlocked rows are refilled even if they had a %');
  // nothing to fill, or locks already too big: refused with a reason, nothing changed
  assert.match(R.balanceRest([{ to: 'AAA', pct: '60', lock: true }, { to: 'BBB', pct: '40', lock: true }]).err, /Every target is locked/);
  assert.match(R.balanceRest([{ to: 'AAA', pct: '80', lock: true }, { to: 'BBB', pct: '30', lock: true }, { to: 'CCC', pct: '' }]).err, /110%, more than 100%/);
  assert.match(R.balanceRest([{ to: 'AAA', pct: '100', lock: true }, { to: 'BBB', pct: '' }]).err, /too little to share/);
  assert.match(R.balanceRest([{ to: 'AAA', pct: '', lock: true }, { to: 'BBB', pct: '' }]).err, /locked target needs a percentage between 0.01 and 100/);
  const input = [{ to: 'AAA', pct: '70', lock: true }, { to: 'BBB', pct: '1' }];
  R.balanceRest(input); assert.strictEqual(input[1].pct, '1', 'the input rows are not changed in place');
});

test('balance the rest: a balanced mix passes the 100% check and can be sent', async () => {
  const F = loadFlow();
  F.R.set('KOIN', [{ to: 'AAA', pct: '70', lock: true }, { to: 'BBB', pct: '' }, { to: 'CCC', pct: '' }]);
  assert.match(String(F.R.problems()), /percentage|100/);
  const b = F.R.balanceRest(F.R.rows());
  F.R.set('KOIN', b.rows);
  assert.ok(!F.R.problems(), String(F.R.problems()));
  await F.R.go();
  assert.strictEqual(F.reviews.length, 1); assert.strictEqual(F.sends.length, 1);
});

test('balance the rest: typing locks a row, the lock box and Split evenly change locks, the button refuses without changing anything', () => {
  const F = loadFlow();
  F.R.set('KOIN', [{ to: 'AAA', pct: '' }, { to: 'BBB', pct: '' }, { to: 'CCC', pct: '' }]);
  assert.strictEqual(F.R.typePct(0, '70'), true, 'typing a % ticks its lock');
  assert.strictEqual(F.R.rows()[0].lock, true);
  assert.strictEqual(F.R.typePct(1, ''), false, 'clearing the box unticks it');
  assert.strictEqual(F.R.typePct(1, '0'), false, 'typing 0 unticks it');
  F.R.restClick();
  assert.strictEqual(F.R.rows().map(r => r.pct).join(','), '70,15,15');
  // the lock box: untick the 70 and lock BBB instead
  F.R.setLock(0, false); F.R.setLock(1, true); F.R.typePct(1, '50');
  F.R.restClick();
  assert.strictEqual(F.R.rows().map(r => r.pct).join(','), '25,50,25');
  // a refusal says why in the note line and leaves the mix alone
  F.R.typePct(0, '60'); F.R.typePct(2, '60');
  const before = JSON.stringify(F.R.rows());
  F.R.restClick();
  assert.match(F.el('rbNote').textContent, /Every target is locked/);
  assert.strictEqual(JSON.stringify(F.R.rows()), before);
  // a later success clears only that refusal, never another message (like a shared-link warning)
  F.R.setLock(1, false); F.R.setLock(2, false); F.R.restClick();
  assert.strictEqual(F.el('rbNote').textContent, '');
  F.el('rbNote').textContent = 'Mix from a shared link. Nothing is sent until you confirm.';
  F.R.restClick();
  assert.match(F.el('rbNote').textContent, /shared link/);
  // Split evenly clears every lock
  F.R.splitEven();
  assert.ok(F.R.rows().every(r => !r.lock));
  assert.strictEqual(F.R.rows().reduce((t, r) => t + F.R.pctBps(r.pct), 0), 10000);
});

test('AltKoins: UP 50, RLE 30, KOINDX 20 (all official, named by symbol); hidden until all three are known', () => {
  const UPID = '17t977jJZ7DYKPQsjqtStbpvmde1DditXW', RLE = '1Ee4FLRyLWEhmhGZzwiRe82yXtJmq5J7yJ', KDXT = '1DdERbxQte8XCwLQT8KVDyq1NJo5EGhpdg';
  const F = loadFlow({ official: [{ sym: 'KOIN', id: 'KOIN', dec: 8 }, { sym: 'UP', id: UPID, dec: 8 }, { sym: 'RLE', id: RLE, dec: 8 }, { sym: 'KOINDX', id: KDXT, dec: 8 }] });
  const alt = F.R.BASKETS.find(b => b.key === 'alt');
  assert.strictEqual(alt.name, 'AltKoins');
  assert.strictEqual(alt.mix.map(m => `${m[0]}:${m[1]}`).join(), 'UP:50,RLE:30,KOINDX:20', 'official tokens are named by symbol');
  assert.strictEqual(F.R.readyRows(alt).map(r => r.to).join(), [UPID, RLE, KDXT].join());
  F.ctx.AFPSwapTest.addTok({ id: UPID, sym: 'UP', dec: 8, listed: true });
  F.ctx.AFPSwapTest.addTok({ id: RLE, sym: 'RLE', dec: 8, listed: true });
  F.ctx.AFPSwapTest.addTok({ id: KDXT, sym: 'KOINDX', dec: 8, listed: true });
  F.R.useBasket('alt');
  assert.strictEqual(F.R.rows().map(r => `${r.to}:${r.pct}`).join(), `${UPID}:50,${RLE}:30,${KDXT}:20`);
  assert.strictEqual(F.R.label(RLE), 'RLE', 'RLE shows as an official token, not "unlisted"');
  assert.strictEqual(F.R.label(KDXT), 'KOINDX');
  F.R.paintSafety();
  assert.doesNotMatch(F.R.problems(), /Tick "I checked"/, 'official tokens need no "I checked" tick');
  // an official token missing from the list (e.g. the list failed to load) hides the whole Basket, never short of 100%
  const G = loadFlow({ official: [{ sym: 'KOIN', id: 'KOIN', dec: 8 }, { sym: 'UP', id: UPID, dec: 8 }, { sym: 'RLE', id: RLE, dec: 8 }] });
  assert.strictEqual(G.R.readyRows(G.R.BASKETS.find(b => b.key === 'alt')).length, 0);
});

// ---------- Baskets from the Baskets contract (js/baskets.js) and browsing them ----------
const OFF2 = [{ sym: 'KOIN', id: 'KOIN' }, { sym: 'vUSDT', id: 'VUSDT' }];
// the Baskets contract answers with what the test set
function answers(B) {
  const has = (list, key) => async () => ({ result: { [key]: B.get()[list], total: B.get()[list].length } });
  B.setC({ id: 'BASKETS', functions: { get_settings: async () => ({ result: B.get().settings }), get_sponsored: has('sponsored', 'requests'), get_waiting: has('waiting', 'requests'), get_baskets: has('wallet', 'baskets') } });
}
function loadBaskets(over = {}) {
  const F = loadFlow({ official: OFF2 });
  const { ctx, el } = F;
  ctx.console = { log() {}, warn() {}, error() {} }; ctx.setInterval = () => 0; ctx.TextEncoder = TextEncoder;
  ctx.POOLS_CONFIG.baskets = 'BASKETS'; ctx.BASKETS_ABI = { methods: {} };
  vm.runInContext(src('js/baskets.js'), ctx);
  const B = ctx.AFPBasketsTest;
  B.set({ settings: { owner: 'OWNER', pay_token: 'VUSDT', price_per_week: '1000000000', request_fee: '100000000', max_active: 50 }, sponsored: [], waiting: [], wallet: [], who: 'ME', ...over });
  answers(B);
  return { ...F, B };
}
const spon = (id, name, entries, days = 3) => ({ id: String(id), start: Date.now() - 86400000, end: Date.now() + days * 86400000, basket: { name, entries } });

test('Baskets from the contract show only when every token is official or listed, the key is safe and it adds up to 100%', () => {
  const { R, B } = loadBaskets();
  B.set({ sponsored: [
    spon(1, 'Good', [{ token: 'AAA', bps: 6000 }, { token: 'VUSDT', bps: 4000 }]),
    spon(2, 'Unlisted token', [{ token: '1Unlistedxxxxxxxxxxxxxxxxxxx', bps: 10000 }]),
    spon(3, 'Short', [{ token: 'AAA', bps: 9000 }]),
    { ...spon(4, 'Ended', [{ token: 'AAA', bps: 10000 }]), end: Date.now() - 1000 },
  ], wallet: [{ slot: 2, basket: { name: 'Saved', entries: [{ token: 'BBB', bps: 10000 }] } }] });
  const names = [...R.allBaskets().filter(b => b.kind === 'sponsored' || b.kind === 'wallet').map(b => b.name)];
  assert.deepStrictEqual(names, ['Good', 'Saved']);
  const w = R.allBaskets().find(b => b.name === 'Saved');
  assert.strictEqual(w.key, 'w2'); assert.strictEqual(typeof w.onDelete, 'function');
});

test('a wallet\'s saved Baskets show only for that wallet', () => {
  const { R, B, ctx } = loadBaskets();
  B.set({ who: 'SOMEONE', wallet: [{ slot: 0, basket: { name: 'Theirs', entries: [{ token: 'AAA', bps: 10000 }] } }] });
  assert.ok(!R.allBaskets().some(b => b.name === 'Theirs'));
  ctx.AFP.wallet = 'SOMEONE';
  assert.ok(R.allBaskets().some(b => b.name === 'Theirs'));
});

test('browsing: tabs, token filter, search and sort', () => {
  const { R, B } = loadBaskets();
  B.set({ sponsored: [
    spon(1, 'Old mix', [{ token: 'AAA', bps: 2000 }, { token: 'BBB', bps: 8000 }], 1),
    { ...spon(2, 'New mix', [{ token: 'AAA', bps: 7000 }, { token: 'CCC', bps: 3000 }], 20), start: Date.now() },
  ] });
  const all = R.allBaskets();
  Object.assign(R.BROWSE, { tab: 'sponsored', q: '', tok: '', sort: 'default' });
  assert.deepStrictEqual([...R.browse(all).map(b => b.name)], ['Old mix', 'New mix']);
  R.BROWSE.sort = 'newest'; assert.deepStrictEqual([...R.browse(all).map(b => b.name)], ['New mix', 'Old mix']);
  R.BROWSE.sort = 'timeLeft'; assert.strictEqual(R.browse(all)[0].name, 'New mix');
  Object.assign(R.BROWSE, { tok: 'BBB', sort: 'default' }); assert.deepStrictEqual([...R.browse(all).map(b => b.name)], ['Old mix']);
  Object.assign(R.BROWSE, { tok: 'AAA', sort: 'share' }); assert.deepStrictEqual([...R.browse(all).map(b => b.name)], ['New mix', 'Old mix']);
  Object.assign(R.BROWSE, { tok: '', sort: 'default', q: 'ccc' }); assert.deepStrictEqual([...R.browse(all).map(b => b.name)], ['New mix']);
  Object.assign(R.BROWSE, { tab: 'ours', q: '' }); assert.ok(R.browse(all).every(b => b.kind === 'ours'));
  Object.assign(R.BROWSE, { tab: 'all' });
});

const mixOf = (R, el, name = 'My mix') => { R.set('KOIN', [{ to: 'AAA', pct: '60' }, { to: 'VUSDT', pct: '40' }]); el('rbName').value = name; el('bkWeeks').value = '2'; };

test('sponsor: approves exactly price x weeks + fee to the Baskets contract and passes the same total as max_pay', async () => {
  const { R, B, el, sends, reviews } = loadBaskets();
  mixOf(R, el);
  await B.sponsor();
  assert.strictEqual(reviews.length, 1);
  assert.strictEqual(sends.length, 1);
  const [ap, rq] = sends[0].ops;
  assert.strictEqual(ap.name, 'approve'); assert.strictEqual(ap.c, 'VUSDT');
  assert.deepStrictEqual(JSON.parse(JSON.stringify(ap.args)), { owner: 'ME', spender: 'BASKETS', value: '2100000000' });
  assert.strictEqual(rq.name, 'request_sponsor'); assert.strictEqual(rq.c, 'BASKETS');
  assert.strictEqual(rq.args.max_pay, '2100000000'); assert.strictEqual(rq.args.weeks, 2); assert.strictEqual(rq.args.sponsor, 'ME');
  assert.deepStrictEqual(JSON.parse(JSON.stringify(rq.args.basket)), { name: 'My mix', entries: [{ token: 'AAA', bps: 6000 }, { token: 'VUSDT', bps: 4000 }] });
});

test('sponsor: refused when the contract takes another token, for odd weeks, or for an unlisted token', async () => {
  let L = loadBaskets(); mixOf(L.R, L.el);
  L.B.set({ settings: { ...L.B.get().settings, pay_token: 'AAA' } });
  await assert.rejects(L.B.sponsor(), /does not take vUSDT/); assert.strictEqual(L.sends.length, 0);
  L = loadBaskets(); mixOf(L.R, L.el); L.el('bkWeeks').value = '3';
  await assert.rejects(L.B.sponsor(), /1, 2 or 4 weeks/); assert.strictEqual(L.sends.length, 0);
  L = loadBaskets(); mixOf(L.R, L.el, 'x'.repeat(30) + 'éééééé');
  await assert.rejects(L.B.sponsor(), /shorter name/); assert.strictEqual(L.sends.length, 0);
});

test('save to wallet: first free place, or the place with the same name', async () => {
  let L = loadBaskets({ wallet: [{ slot: 0, basket: { name: 'A', entries: [] } }, { slot: 1, basket: { name: 'My mix', entries: [] } }] });
  mixOf(L.R, L.el); await L.B.saveWallet();
  assert.strictEqual(L.sends[0].ops[0].name, 'save_basket'); assert.strictEqual(L.sends[0].ops[0].args.slot, 1); assert.strictEqual(L.sends[0].ops[0].args.owner, 'ME');
  L = loadBaskets({ wallet: [{ slot: 0, basket: { name: 'A', entries: [] } }] });
  mixOf(L.R, L.el); await L.B.saveWallet(); assert.strictEqual(L.sends[0].ops[0].args.slot, 1);
});

test('approve / refuse: only the owner wallet; withdraw: only your own request', async () => {
  const req = { id: '7', sponsor: 'SPONSOR', weeks: 1, paid: '1000000000', basket: { name: 'R', entries: [{ token: 'AAA', bps: 10000 }] } };
  let L = loadBaskets({ waiting: [req] });
  await assert.rejects(L.B.decide('7', true), /Only the owner/); assert.strictEqual(L.sends.length, 0);
  await assert.rejects(L.B.withdraw('7'), /no longer waiting/); assert.strictEqual(L.sends.length, 0);
  L.ctx.AFP.wallet = 'OWNER';
  await L.B.decide('7', true); assert.strictEqual(L.sends[0].ops[0].name, 'approve_sponsor'); assert.strictEqual(L.sends[0].ops[0].args.id, '7');
  L = loadBaskets({ waiting: [req] }); L.ctx.AFP.wallet = 'SPONSOR';
  await L.B.withdraw('7'); assert.strictEqual(L.sends[0].ops[0].name, 'withdraw_sponsor');
});

test('baskets.js keeps its test hooks off the live site and the page knows the live Baskets contract', () => {
  assert.match(src('js/baskets.js'), /if \(window\.AFP_TEST === true\) window\.AFPBasketsTest = /);
  assert.match(src('js/pools-config.js'), /baskets: '175Wqv9SybhhC4j27wRYqFGRHmQ3k153Ch'/);
  const html = src('index.html');
  assert.ok(html.indexOf('js/basketsabi.js') < html.indexOf('js/baskets.js') && html.indexOf('js/rebalance.js') < html.indexOf('js/baskets.js'));
});

test('owner: a request with a token the site would never show cannot be approved, and the list says so', async () => {
  const bad = { id: '8', sponsor: 'SPONSOR', weeks: 1, paid: '1000000000', basket: { name: 'Fake', entries: [{ token: '1LookAlikexxxxxxxxxxxxxxxxxx', bps: 10000 }] } };
  const L = loadBaskets({ waiting: [bad] }); L.ctx.AFP.wallet = 'OWNER';
  await assert.rejects(L.B.decide('8', true), /never show it/); assert.strictEqual(L.sends.length, 0);
  L.B.paint();
  assert.ok(!/data-ok=/.test(L.el('bkWaitBody').innerHTML)); assert.match(L.el('bkWaitBody').innerHTML, /Never shown/);
  await L.B.decide('8', false); assert.strictEqual(L.sends[0].ops[0].name, 'refuse_sponsor');
});

test('names and tokens from the contract are escaped everywhere they are shown', () => {
  const evil = '<img src=x onerror=alert(1)>';
  const req = { id: '9', sponsor: 'ME', weeks: 1, paid: '1000000000', basket: { name: evil, entries: [{ token: 'AAA', bps: 10000 }] } };
  const L = loadBaskets({ waiting: [req], sponsored: [spon(1, evil, [{ token: 'AAA', bps: 10000 }])] }); L.ctx.AFP.wallet = 'OWNER';
  L.B.paint(); L.R.paintBaskets();
  L.ctx.AFP.wallet = 'ME'; L.B.set({ settings: { ...L.B.get().settings } }); L.B.paint();
  for (const id of ['bkWaitBody', 'bkMine', 'rbBaskets']) { assert.ok(!/<img/i.test(L.el(id).innerHTML), id); }
  assert.match(L.el('rbBaskets').innerHTML, /&lt;img/); assert.match(L.el('bkMine').innerHTML, /&lt;img/);
});

test('deleting a Basket saved in the wallet sends delete_basket for its place', async () => {
  const L = loadBaskets({ wallet: [{ slot: 3, basket: { name: 'Old', entries: [{ token: 'AAA', bps: 10000 }] } }] });
  const w = L.R.allBaskets().find(b => b.key === 'w3');
  await w.onDelete();
  assert.strictEqual(L.sends[0].ops[0].name, 'delete_basket'); assert.strictEqual(L.sends[0].ops[0].args.slot, 3); assert.strictEqual(L.sends[0].ops[0].args.owner, 'ME');
});

test('sponsor reads the price fresh even while a background read is running', async () => {
  const L = loadBaskets(); mixOf(L.R, L.el);
  await new Promise(r => setImmediate(r)); // the page's first read (offline here) has ended
  let price = '1000000000', release;
  const slow = new Promise(r => { release = r; });
  let first = true;
  L.B.setC({ functions: new Proxy({}, { get: (t, fn) => async () => {
    const seen = price; // the price at the moment the read reaches the chain
    if (first && fn === 'get_settings') { first = false; await slow; }
    if (fn === 'get_settings') return { result: { owner: 'OWNER', pay_token: 'VUSDT', price_per_week: seen, request_fee: '100000000', max_active: 50 } };
    return { result: { total: 0, requests: [], baskets: [] } };
  } }) });
  const bg = L.B.load(true);          // the 60 s refresh, still reading the old price
  price = '500000000';                // the owner lowered the price meanwhile
  const sp = L.B.sponsor();
  await new Promise(r => setImmediate(r)); // sponsor reaches its own read while the slow one still runs
  release(); await bg; await sp;
  assert.strictEqual(L.sends[0].ops[0].args.value, String(5n * 10n ** 8n * 2n + 10n ** 8n), 'approve uses the new price');
});

test('swap box (legOps): selling a token that is not one of the six into KOIN sends the KOIN fee last; selling KOIN sends it first', async () => {
  const { S, E } = load([pair('p1', 'AAA', 'KOIN', 10000, 10000)]);
  const r = await S.quoteWithFee('AAA', 'KOIN', 10n * E8, { rough: true });
  assert.ok(r.fee.after); assert.strictEqual(r.out, r.gross - r.fee.feeIn);
  const { ops } = await E.legOps(r, null);
  assert.strictEqual(ops.map(o => o.name).join(), 'approve,swap_tokens_in,transfer');
  assert.strictEqual(ops[0].args.value, String(10n * E8), 'the whole amount is swapped');
  assert.ok(BigInt(ops[1].args.amountOutMin) >= r.out * 9950n / 10000n + r.fee.feeIn, 'the minimum covers the at-least and the fee');
  assert.strictEqual(ops[2].c, 'KOIN'); assert.strictEqual(ops[2].args.value, String(r.fee.feeIn));
  const k = await S.quoteWithFee('KOIN', 'AAA', 10n * E8, { rough: true });
  assert.strictEqual(k.fee.token, 'KOIN'); assert.ok(!k.fee.after);
  assert.strictEqual((await E.legOps(k, null)).ops[0].name, 'transfer');
});

// ---------- the Baskets page (?view=baskets) and its one-tap buy on Rebalance (?view=rebalance&bk=<key>) ----------
const SHOP_A1 = '1N8iYrYEJdCVK1rhbqv3qZUzHcpoeKmFnj';
const SHOP_OFF = [...OFFL, { sym: 'vUSDC', id: SHOP_A1, dec: 8 }];
const SHOP_STORE = { 'afp.rbBaskets': JSON.stringify([{ name: 'Mine', mix: [[SHOP_A1, 100]] }]) };
function withBaskets(F) {
  const { ctx } = F;
  ctx.console = { log() {}, warn() {}, error() {} }; ctx.setInterval = () => 0; ctx.TextEncoder = TextEncoder;
  ctx.POOLS_CONFIG.baskets = 'BASKETS'; ctx.BASKETS_ABI = { methods: {} };
  vm.runInContext(src('js/baskets.js'), ctx);
  const B = ctx.AFPBasketsTest;
  B.set({ settings: { owner: 'OWNER', pay_token: 'VUSDT', price_per_week: '1000000000', request_fee: '100000000', max_active: 50 }, sponsored: [], waiting: [], wallet: [], who: 'ME' });
  answers(B);
  return B;
}

test('Baskets page: tapping a Basket opens Rebalance with its key; nothing is picked, quoted or sent there', () => {
  const F = loadFlow({ official: SHOP_OFF, view: 'baskets', store: { ...SHOP_STORE } });
  assert.strictEqual(F.R.rows().length, 0, 'the shop window does not fill in a default Basket');
  assert.match(F.el('rbBaskets').innerHTML, /<small class="bkBuy">Buy this Basket<\/small>/);
  const tap = key => F.el('rbBaskets').onclick({ target: { closest: q => (q === 'button[data-b]' ? { dataset: { b: key } } : null) } });
  tap('core');
  assert.strictEqual(F.ctx.location.href, './?view=rebalance&bk=core#rebalance');
  F.ctx.location.href = undefined;
  tap('a"b<c'); // never put anything odd in the address
  assert.strictEqual(F.ctx.location.href, undefined);
  assert.strictEqual(F.sends.length + F.reviews.length, 0);
});

test('?bk= fills in a Sponsored Basket once it has loaded, and sends nothing', () => {
  const F = loadFlow({ official: OFF2, search: '?view=rebalance&bk=s7' });
  assert.strictEqual(F.R.rows().length, 0, 'waits for the sponsored Baskets instead of showing a different mix');
  assert.match(F.el('rbNote').textContent, /Loading the Basket you picked/);
  const B = withBaskets(F);
  B.set({ sponsored: [spon(7, 'Picked', [{ token: 'AAA', bps: 6000 }, { token: 'VUSDT', bps: 4000 }])] });
  F.R.paintBaskets();
  assert.strictEqual(F.R.rows().map(r => `${r.to}:${r.pct}`).join(), 'AAA:60,VUSDT:40');
  assert.match(F.el('rbNote').textContent, /filled in from the Baskets page/);
  assert.strictEqual(F.sends.length + F.reviews.length, 0);
});

test('?bk=: a mix the person types meanwhile wins; a saved key fills in at once; a bad key falls back', () => {
  const F = loadFlow({ official: OFF2, search: '?bk=s7' });
  const B = withBaskets(F);
  F.R.set('KOIN', [{ to: 'BBB', pct: '' }]); F.R.typePct(0, '100'); // the person types their own mix while it loads
  B.set({ sponsored: [spon(7, 'Late', [{ token: 'AAA', bps: 10000 }])] });
  F.R.paintBaskets();
  assert.strictEqual(F.R.rows().map(r => r.to).join(), 'BBB', 'a late Basket never replaces what the person typed');
  const G = loadFlow({ official: SHOP_OFF, search: '?bk=m0', store: { ...SHOP_STORE } });
  assert.strictEqual(G.R.rows().map(r => r.to).join(), SHOP_A1, 'a Basket saved in this browser fills in at once');
  for (const q of ['?bk=<script>', '?bk=' + 'x'.repeat(21)]) assert.doesNotMatch(loadFlow({ official: OFFL, search: q }).el('rbNote').textContent, /Loading/, q + ' is ignored (the usual Basket instead)');
});

// Carl 2026-12-04: "Sponsor this mix" asked for a name again after he had saved and picked his Basket, because the
// name box was emptied on save and never filled when a Basket was picked. Now the picked Basket's name fills the box.
test('a saved Basket can be sponsored straight away: picking it fills its name, saving keeps the name', async () => {
  const off = [...SHOP_OFF, { sym: 'vUSDT', id: 'VUSDT', dec: 8 }];
  const F = loadFlow({ official: off, store: { ...SHOP_STORE } });
  const B = withBaskets(F);
  F.R.useBasket('m0');
  assert.strictEqual(F.el('rbName').value, 'Mine', 'picking a Basket puts its name in the box');
  F.el('bkWeeks').value = '2';
  await B.sponsor();
  assert.strictEqual(F.reviews.length, 1); assert.strictEqual(F.sends.length, 1);
  const [ap, rq] = F.sends[0].ops;
  assert.strictEqual(ap.name, 'approve'); assert.strictEqual(ap.args.value, '2100000000', 'exactly 2 weeks x 10 + 1 fee');
  assert.strictEqual(rq.name, 'request_sponsor');
  assert.deepStrictEqual(JSON.parse(JSON.stringify(rq.args)), { sponsor: 'ME', basket: { name: 'Mine', entries: [{ token: SHOP_A1, bps: 10000 }] }, weeks: 2, max_pay: '2100000000' });
  // a mix you type and save keeps its name in the box too, so Sponsor works right after Save
  F.R.set('KOIN', [{ to: 'AAA', pct: '100' }]); F.el('rbName').value = 'Typed';
  F.R.saveCurrent();
  assert.strictEqual(F.el('rbName').value, 'Typed');
  await B.sponsor();
  assert.strictEqual(F.sends[1].ops[1].args.basket.name, 'Typed');
});

test('the filled-in name: only for your own Baskets, and editing the mix clears it (a typed name stays)', () => {
  const F = loadFlow({ official: SHOP_OFF, store: { ...SHOP_STORE } });
  F.R.useBasket('m0');
  assert.strictEqual(F.el('rbName').value, 'Mine');
  F.R.splitEven(); // any edit of the mix
  assert.strictEqual(F.el('rbName').value, '', 'an edited mix is not saved over, or sponsored as, the original');
  const B = withBaskets(F);
  B.set({ sponsored: [spon(3, 'Theirs', [{ token: 'AAA', bps: 10000 }])] });
  F.R.useBasket('m0'); F.R.useBasket('s3');
  assert.deepStrictEqual(F.R.rows().map(r => r.to), ['AAA']);
  assert.strictEqual(F.el('rbName').value, '', 'one of ours (or someone else\'s sponsored one) starts unnamed');
  F.el('rbName').value = 'My own'; F.R.splitEven();
  assert.strictEqual(F.el('rbName').value, 'My own', 'a name you typed is kept');
});
