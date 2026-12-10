// RED-TEAM (THIEF), fix-check run 2026-12-05: the swap box charging the user more than it says, or leaving the
// user's minimum too low to cover the aggregator fee taken AFTER the swap (js/swap.js quoteWithFee 235-253,
// plannedSegs 413-424, legOps 444-479).
//
// Attacks in plain words:
//   a) Selling a fee token (KOIN): the fee transfer + every approval must add up to at most what the user typed, the
//      fee must be exactly 0.1% (rounded down), approvals exact (no spare allowance a router could pull later).
//   b) Selling a non-fee token into KOIN (fee.after): the swap's on-chain minimum must cover the "at least" the user
//      saw PLUS the fee, so after the fee transfer the user still has at least what was shown; and the fee is at
//      most 0.1% of what the swap returns.
//   c) A dust amount whose 0.1% rounds to 0: no fee transfer at all (never a 1-unit minimum fee).
// Asserts the SAFE behaviour: every test fails if the user can be over-charged or under-protected.
// Place at: <repo>/audit-bot-tests/site.rt-thief-swapfee.test.js   Run: node --test audit-bot-tests/site.rt-thief-swapfee.test.js
// Harness copied from the repo's own tests/site/rebalance-engine.test.js (vm context, no network).
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const ROOT = path.join(__dirname, '..', '..');
const src = f => fs.readFileSync(path.join(ROOT, f), 'utf8');
const E8 = 10n ** 8n;
const SLIP = 50n;

function load(kdx) {
  const ctx = { AFP_TEST: true, console, setTimeout: () => 0, URLSearchParams, localStorage: { getItem: () => null, setItem() {} },
    document: { getElementById: () => null, addEventListener() {} }, fetch: async () => { throw new Error('offline'); } };
  ctx.window = ctx; ctx.globalThis = ctx;
  ctx.POOLS_CONFIG = { tokens: [{ sym: 'KOIN', id: 'KOIN' }], feeTo: 'FEEWALLET' };
  ctx.Contract = function (o) { this.id = o.id; };
  ctx.TOKEN_ABI = {};
  vm.createContext(ctx);
  vm.runInContext(src('js/loopcore.js'), ctx);
  ctx.AFP = {
    T: Object.fromEntries(['AAA'].map(id => [id, { id, sym: id, dec: 8 }])), pools: [], KDX_RAW: kdx || [], KDX_DONE: true, fmt: x => String(x), fromRaw: (r, d) => Number(r) / 10 ** d,
    slipBps: () => SLIP, wallet: 'ME', CONTRACT: 'OWNPOOL', PERIPHERY: 'PERI', pool: { id: 'OWNPOOL' }, periphery: { id: 'PERI' },
    addAbi() {}, provider: {}, op: async (c, name, args) => ({ c: c.id, name, args }),
  };
  vm.runInContext(src('js/swap.js'), ctx);
  for (const id of ['KOIN', 'AAA']) ctx.AFPSwapTest.addTok({ id, sym: id, dec: 8, listed: true });
  return { S: ctx.AFPSwapTest, E: ctx.AFPSwapEngine };
}
const pair = (id, a, b, ra, rb) => ({ id, token0: { id: a, symbol: a, decimals: 8 }, token1: { id: b, symbol: b, decimals: 8 }, reserve0: String(ra), reserve1: String(rb), reserveUSD: '100000' });
const POOLS = [pair('p1', 'KOIN', 'AAA', 10000, 50000)];

test('rt-thief-swapfee-a: selling KOIN never spends more than typed; fee is exactly 0.1%; approvals are exact', async () => {
  const { S, E } = load(POOLS);
  for (const amt of [12345n, 1000n * E8 + 7n, 99n * E8]) {
    const r = await S.quoteWithFee('KOIN', 'AAA', amt, { rough: true });
    const { ops } = await E.legOps(r, undefined);
    const fees = ops.filter(o => o.name === 'transfer');
    assert.strictEqual(fees.length, 1, 'one fee transfer');
    assert.strictEqual(fees[0].args.to, 'FEEWALLET');
    assert.strictEqual(BigInt(fees[0].args.value), amt * 10n / 10000n, 'THIEF: fee is not 0.1% of the amount (rounded down)');
    const approvals = ops.filter(o => o.name === 'approve');
    const swaps = ops.filter(o => o.name === 'swap_tokens_in' || o.name === 'swap');
    assert.strictEqual(approvals.length, swaps.length);
    approvals.forEach((a, i) => assert.strictEqual(a.args.value, swaps[i].args.amountIn ?? swaps[i].args.amount_in, 'THIEF: approval larger than the swap takes'));
    const spentKoin = BigInt(fees[0].args.value) + approvals.filter(a => a.c === 'KOIN').reduce((s, a) => s + BigInt(a.args.value), 0n);
    assert.ok(spentKoin <= amt, `THIEF: user typed ${amt} but the transaction can take ${spentKoin}`);
  }
});

test('rt-thief-swapfee-b: selling a non-fee token into KOIN: the minimum covers the shown "at least" plus the fee', async () => {
  const { S, E } = load(POOLS);
  for (const amt of [5000n * E8, 123456789n, 77n * E8 + 3n]) {
    const r = await S.quoteWithFee('AAA', 'KOIN', amt, { rough: true });
    assert.ok(r.fee && r.fee.after, 'test setup: fee taken from what you get');
    const atLeast = r.out * (10000n - SLIP) / 10000n; // what the swap box shows as "At least" (js/swap.js:590)
    const { ops } = await E.legOps(r, undefined);
    const swap = ops.find(o => o.name === 'swap_tokens_in' || o.name === 'swap');
    const min = BigInt(swap.args.amountOutMin ?? swap.args.min_out);
    const fee = ops.filter(o => o.name === 'transfer');
    assert.strictEqual(fee.length, 1, 'one fee transfer, after the swap');
    assert.strictEqual(ops[ops.length - 1].name, 'transfer', 'the fee goes last');
    const feeV = BigInt(fee[0].args.value);
    assert.ok(feeV <= r.gross * 10n / 10000n, `THIEF: fee ${feeV} above 0.1% of the swap result ${r.gross}`);
    assert.ok(min >= atLeast + feeV, `THIEF: on-chain minimum ${min} < shown at-least ${atLeast} + fee ${feeV}: the user can end below what was shown`);
    const approve = ops.find(o => o.name === 'approve');
    assert.strictEqual(BigInt(approve.args.value), amt, 'THIEF: approval differs from the amount sold');
  }
});

test('rt-thief-swapfee-c: a dust amount whose 0.1% rounds to zero sends no fee transfer', async () => {
  const { S, E } = load(POOLS);
  const r = await S.quoteWithFee('KOIN', 'AAA', 999n, { rough: true });
  if (!r || !r.out) return; // too small to route at all: nothing is sent either way
  const { ops } = await E.legOps(r, undefined);
  assert.strictEqual(ops.filter(o => o.name === 'transfer').length, 0, 'THIEF: a fee was charged on a dust swap');
});
