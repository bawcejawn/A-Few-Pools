// Carl 2026-12-30: a 1 vUSDC -> KOIN swap failed twice in a row with "below min_out" while no pool had moved.
// Every step after a venue switch (and every step in our own pools) is its own swap, and is sent only what the step
// before it is sure to bring. Each step used to give up the WHOLE slippage limit, so a route with 3 steps arrived
// about twice the limit short and always missed its own final minimum; a route with 2 steps passed with no room at all.
// The room between the quote and the minimum is now shared over the steps. These tests run the built operations
// through the pool contract's own integer math, on the pools as they were on mainnet that day.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const ROOT = path.join(__dirname, '..', '..');
const src = f => fs.readFileSync(path.join(ROOT, f), 'utf8');
const CODE_READER = { invokeGetContractMetadata: async () => ({ value: { hash: '0x1220' + 'cd'.repeat(32) } }) };
const SYMS = ['KOIN', 'UP', 'vETH', 'vUSDT', 'vUSDC'];
// mainnet reserves on 2026-12-30 ~16:02 UTC (sync events), fees in basis points
const MAINNET = [
  { A: 'UP', B: 'vUSDC', ra: 375457244503578n, rb: 21325121900n, fee: 300 },
  { A: 'UP', B: 'KOIN', ra: 1971773233135516n, rb: 10954823805137n, fee: 100 },
  { A: 'vUSDT', B: 'vUSDC', ra: 7064345485n, rb: 7134919712n, fee: 100 },
  { A: 'vETH', B: 'vUSDT', ra: 12427692n, rb: 21459145220n, fee: 100 },
  { A: 'vETH', B: 'KOIN', ra: 6557191n, rb: 1122806501340n, fee: 100 },
];

function load(own, slip = 50n) {
  const ctx = { AFP_TEST: true, console, setTimeout: () => 0, URLSearchParams, localStorage: { getItem: () => null, setItem() {} },
    document: { getElementById: () => null, addEventListener() {} }, fetch: async () => { throw new Error('offline'); } };
  ctx.window = ctx; ctx.globalThis = ctx;
  ctx.POOLS_CONFIG = { tokens: SYMS.map(sym => ({ sym, id: sym })), feeTo: 'FEEWALLET' };
  ctx.Contract = function (o) { this.id = o.id; };
  ctx.TOKEN_ABI = {};
  vm.createContext(ctx);
  vm.runInContext(src('js/loopcore.js'), ctx);
  vm.runInContext(src('js/token-safety.js'), ctx);
  ctx.AFP = {
    T: Object.fromEntries(SYMS.map(id => [id, { id, sym: id, dec: 8 }])), pools: own, KDX_RAW: [], KDX_DONE: true, fmt: x => String(x), fromRaw: (r, d) => Number(r) / 10 ** d,
    slipBps: () => slip, wallet: 'ME', CONTRACT: 'OWNPOOL', PERIPHERY: 'PERI', pool: { id: 'OWNPOOL' }, periphery: { id: 'PERI' },
    addAbi() {}, provider: CODE_READER, op: async (c, name, args) => ({ c: c.id, name, args }),
  };
  vm.runInContext(src('js/swap.js'), ctx);
  for (const id of SYMS) ctx.AFPSwapTest.addTok({ id, sym: id, dec: 8, listed: true });
  return { S: ctx.AFPSwapTest, E: ctx.AFPSwapEngine, ctx };
}

// the pool contract's swap (contracts/pool/assembly/Pool.ts _quote + _swapCore), owner share 10% of the fee
function runOnChain(ops, pools, wallet = {}) {
  const P = pools.map(p => ({ ...p })), bal = { ...wallet };
  for (const { name, args } of ops) {
    if (name !== 'swap') continue;
    const p = P.find(q => [q.A, q.B].includes(args.token_in) && [q.A, q.B].includes(args.token_out));
    const [i, o] = p.A === args.token_in ? ['ra', 'rb'] : ['rb', 'ra'], x = BigInt(args.amount_in);
    const fee = (x * BigInt(p.fee) + 9999n) / 10000n, xin = x - fee, out = xin * p[o] / (p[i] + xin);
    if (out < BigInt(args.min_out)) throw new Error('below min_out');
    if ((bal[args.token_in] || 0n) < x) throw new Error('token transfer failed');
    bal[args.token_in] -= x; bal[args.token_out] = (bal[args.token_out] || 0n) + out;
    p[i] += x - fee / 10n; p[o] -= out;
  }
  return bal;
}
const nudge = (pools, bps) => pools.map(p => p.A === 'vETH' && p.B === 'KOIN' ? { ...p, rb: p.rb * (10000n - bps) / 10000n } : p);

test('the swap that failed on 2026-12-30: 1 vUSDC to KOIN over 2 and 3 of our pools goes through on unmoved pools', async () => {
  const { S, E } = load(MAINNET);
  const r = await S.quoteWithFee('vUSDC', 'KOIN', 100000000n);
  assert.deepStrictEqual([...r.parts].map(p => p.route.hops.length).sort(), [2, 3], 'the same split as in the report');
  assert.strictEqual(r.out, 9387841082n, 'the quote Carl saw: 93.87841082 KOIN');
  const { ops } = await E.legOps(r);
  const got = runOnChain(ops, MAINNET, { vUSDC: 100000000n });
  assert.ok(got.KOIN >= r.out * 9950n / 10000n, 'never less than the "at least" shown');
  assert.strictEqual(got.vUSDC, 0n, 'the whole pay amount is used');
});

test('a 3-step route also has room for a small price move, and still cancels on one past the limit', async () => {
  const pools = MAINNET.filter(p => p.A !== 'UP'); // only vUSDC > vUSDT > vETH > KOIN is left
  for (const slip of [10n, 50n, 100n, 300n]) {
    const { S, E } = load(pools, slip);
    const r = await S.quoteWithFee('vUSDC', 'KOIN', 100000000n);
    assert.strictEqual(r.parts.length, 1); assert.strictEqual(r.parts[0].route.hops.length, 3);
    const { ops } = await E.legOps(r);
    const got = runOnChain(ops, nudge(pools, slip / 4n), { vUSDC: 100000000n });
    assert.ok(got.KOIN >= r.out * (10000n - slip) / 10000n, `slippage ${slip}`);
    assert.throws(() => runOnChain(ops, nudge(pools, slip + 5n), { vUSDC: 100000000n }), /below min_out/, `slippage ${slip}: the limit still protects`);
  }
});

test('the last step\'s minimum is exactly the "at least" shown, and a stricter floor shrinks the room of every step', async () => {
  const pools = MAINNET.filter(p => p.A !== 'UP');
  const { S, E } = load(pools);
  const r = await S.quoteWithFee('vUSDC', 'KOIN', 100000000n);
  const mins = async floor => (await E.batchOps([{ r, base: null, floor }])).ops.filter(o => o.name === 'swap').map(o => BigInt(o.args.min_out));
  assert.strictEqual((await mins(0n))[2], r.out * 9950n / 10000n);
  // a rebalance or dust sweep that re-priced down to its confirmed floor: no room is left, so nothing may be shaved
  // off between the steps, or the last one can never reach the floor
  for (const floor of [r.out, r.out - 1n, r.out * 9990n / 10000n]) {
    const { ops } = await E.batchOps([{ r, base: null, floor }]);
    assert.ok(runOnChain(ops, pools, { vUSDC: 100000000n }).KOIN >= floor, `floor ${floor}`);
  }
});

test('any size and any pair: a quoted swap on unmoved pools always goes through', async () => {
  const { S, E } = load(MAINNET);
  let ran = 0, long = 0;
  for (const from of SYMS) for (const to of SYMS) {
    if (from === to) continue;
    for (const x of [1000n, 12345n, 1000003n, 77777777n, 500000000n]) {
      const r = await S.quoteWithFee(from, to, x);
      if (!r || !r.out) continue;
      const { ops } = await E.legOps(r);
      assert.ok(runOnChain(ops, MAINNET, { [from]: x })[to] >= r.out * 9950n / 10000n, `${x} ${from} to ${to}`);
      ran++; if (r.parts.some(p => p.route.hops.length === 3)) long++;
    }
  }
  assert.ok(ran >= 60 && long >= 10, `really ran: ${ran} swaps, ${long} with a 3-step route`);
});
