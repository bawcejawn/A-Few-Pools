// Swap prices load fast: the live re-pricing reads every pool the candidate routes use at the same time (not one
// after another), each pool only once, and a quick estimate from the last known reserves needs no chain reads.
// The review window's table keeps labels on one line and long values inside the box.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const ROOT = path.join(__dirname, '..', '..');
const read = f => fs.readFileSync(path.join(ROOT, f), 'utf8');

// a fake chain: [token0, token1, reserve0, reserve1] per KoinDX pool id (pb() hands back items 2 and 3 as the reserves); counts reads and how many run at the same time
function loadSwap(reserves) {
  const stats = { calls: 0, inFlight: 0, maxInFlight: 0, ids: [], fail: false };
  const provider = {
    call: async (method, { contract_id, entry_point }) => {
      // AB-072: each pair's own tokens (get_tokens) are read once per page load, apart from the reserve reads counted here
      if (entry_point === 0x7d5b5ed7) { stats.tokenReads = (stats.tokenReads || 0) + 1; if (stats.fail) throw new Error('node down'); return { result: ['', ...(stats.lie && stats.lie[contract_id] || reserves[contract_id].slice(0, 2))] }; }
      stats.calls++; stats.ids.push(contract_id); stats.inFlight++; stats.maxInFlight = Math.max(stats.maxInFlight, stats.inFlight);
      await new Promise(r => setImmediate(r));
      stats.inFlight--;
      if (stats.fail) throw new Error('node down');
      return { result: reserves[contract_id] };
    },
  };
  const KDX_RAW = Object.entries(reserves).map(([id, [a, b, ra, rb]]) => ({
    id, token0: { id: a, symbol: a, decimals: 8 }, token1: { id: b, symbol: b, decimals: 8 },
    reserve0: String(Number(ra) / 1e8), reserve1: String(Number(rb) / 1e8), reserveUSD: '10000',
  }));
  const ctx = { AFP_TEST: true, console, setTimeout: () => 0, setImmediate, URLSearchParams, localStorage: { getItem: () => null, setItem() {} },
    document: { getElementById: () => null, addEventListener() {} }, fetch: async () => { throw new Error('offline'); } };
  ctx.window = ctx; ctx.globalThis = ctx;
  ctx.POOLS_CONFIG = { tokens: [{ sym: 'KOIN', id: 'KOIN' }] };
  vm.createContext(ctx);
  vm.runInContext(read('js/loopcore.js'), ctx, { filename: 'loopcore.js' });
  ctx.AFP = { T: {}, pools: [], KDX_RAW, KDX_DONE: true, provider, pb: x => (x.length === 3 ? x : [0, 0, x[2], x[3]]), b64: x => x };
  ctx.utils = { encodeBase58: x => x };
  vm.runInContext(read('js/swap.js'), ctx, { filename: 'swap.js' });
  const S = ctx.AFPSwapTest;
  for (const id of ['KOIN', 'USDT', 'ETH', 'UP']) S.addTok({ id, sym: id, dec: 8, listed: true });
  return { S, stats };
}
const E8 = 10n ** 8n;
// KOIN->USDT direct, plus 2-hop routes through ETH and UP: 5 pools, several shared between routes
const RES = {
  kU: ['KOIN', 'USDT', 100000n * E8, 1500n * E8],
  kE: ['KOIN', 'ETH', 50000n * E8, 1n * E8 / 4n],
  eU: ['ETH', 'USDT', 1n * E8, 3000n * E8],
  kP: ['KOIN', 'UP', 20000n * E8, 4000n * E8],
  pU: ['UP', 'USDT', 4000n * E8, 300n * E8],
};

test('swap-fast-quote: live re-pricing reads all pools at the same time, each pool once', async () => {
  const { S, stats } = loadSwap(RES);
  const r = await S.best('KOIN', 'USDT', 100n * E8);
  assert.ok(r && r.out > 0n, 'a route is found');
  const uniq = new Set(stats.ids);
  assert.strictEqual(stats.calls, uniq.size, 'no pool is read twice for one quote');
  assert.ok(uniq.size >= 3, 'the candidate routes use several pools');
  assert.strictEqual(stats.maxInFlight, uniq.size, 'all reads run at the same time, not one after another');
  assert.ok(r.parts.every(p => p.route.hops.every(h => h.pool.live === true)), 'the quote uses live reserves');
});

test('swap-fast-quote: the fee quote reuses reads already in flight (12 s cache holds the request)', async () => {
  const { S, stats } = loadSwap(RES);
  const [a, b] = await Promise.all([S.best('KOIN', 'USDT', 100n * E8), S.best('KOIN', 'USDT', 99n * E8)]);
  assert.ok(a.out > 0n && b.out > 0n);
  assert.strictEqual(stats.calls, new Set(stats.ids).size, 'two quotes at once still read each pool once');
});

test('swap-fast-quote: a failed pool read is not cached; the next quote reads it again', async () => {
  const { S, stats } = loadSwap(RES);
  stats.fail = true;
  await assert.rejects(S.best('KOIN', 'USDT', 100n * E8), /node down/, 'a quote never falls back to old reserves');
  const n = stats.calls;
  stats.fail = false;
  const r = await S.best('KOIN', 'USDT', 100n * E8);
  assert.ok(r && r.out > 0n, 'the next quote works');
  assert.ok(stats.calls > n, 'the pools are read again after the failure');
});

test('swap-fast-quote: a rough estimate makes no chain reads and is marked as not live', async () => {
  const { S, stats } = loadSwap(RES);
  const r = await S.quoteWithFee('KOIN', 'USDT', 100n * E8, { rough: true });
  assert.ok(r && r.out > 0n, 'an estimate is shown');
  assert.strictEqual(stats.calls, 0, 'no chain reads for the estimate');
  assert.ok(r.parts.every(p => p.route.hops.every(h => h.pool.live === false)), 'estimate hops are not live');
});

test('swap-fast-quote: a rough estimate can never be swapped (button blocked; doSwap re-quotes live)', () => {
  const s = read('js/swap.js');
  assert.match(s, /else if \(r\.rough\) \{ label = 'Checking the live price…'; ok = false; \}/);
  const doSwap = s.slice(s.indexOf('async function doSwap()'), s.indexOf('// ---------- token picker'));
  assert.match(doSwap, /liveCache\.clear\(\);/, 'doSwap drops cached reserves first');
  assert.match(doSwap, /const r = await quoteWithFee\(FROM, TO, amt(, \{ code: true \})?\);/, 'doSwap quotes on live reserves (no rough option)');
  assert.ok(!/rough/.test(doSwap), 'doSwap never uses a rough quote');
});

test('swap-fast-quote: the cached KoinDX list never sets the market start price', () => {
  const s = read('js/pools.js');
  const fn = s.slice(s.indexOf('function loadKdxCache()'), s.indexOf('async function loadMarket()'));
  assert.ok(fn.length > 0 && !/MARKET/.test(fn), 'loadKdxCache must not touch MARKET');
  assert.match(fn, /2 \* 864e5/, 'cache is used for 2 days at most');
});

test('swap-fast-quote: review table keeps labels on one line and values inside the box', () => {
  for (const f of ['css/base.css', 'vhp.html']) {
    const c = read(f);
    // .kv.mRows (two classes) so it beats ".kv b{white-space:nowrap}", which made long values run out of the box
    assert.match(c, /\.kv\.mRows\{grid-template-columns:fit-content\(45%\) minmax\(0,1fr\)/, f);
    assert.match(c, /\.kv\.mRows b\{white-space:normal;text-align:right;overflow-wrap:anywhere;min-width:0\}/, f);
    assert.match(c, /\.mBox\{[^}]*max-height:calc\(100vh - 32px\);overflow-y:auto/, f);
  }
});

test('AB-072: a KoinDX pair whose tokens on chain are not the ones the API listed is never used', async () => {
  const { S, stats } = loadSwap(RES);
  stats.lie = { kU: ['USDT', 'KOIN'] }; // the API lists kU as KOIN/USDT; the pair itself says USDT/KOIN (order swapped)
  const r = await S.best('KOIN', 'USDT', 100n * E8);
  assert.ok(r && r.out > 0n, 'other routes still work');
  assert.ok(r.parts.every(p => p.route.hops.every(h => h.pool.id !== 'kU')), 'the pair with other tokens on chain is left out');
  const again = await S.best('KOIN', 'USDT', 50n * E8);
  assert.ok(again.parts.every(p => p.route.hops.every(h => h.pool.id !== 'kU')));
  assert.ok(stats.tokenReads <= Object.keys(RES).length, 'each pair\'s tokens are read once');
});
