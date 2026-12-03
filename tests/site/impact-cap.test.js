// #9 small version: the swap box says how much the best route takes with under 1% price impact.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const ROOT = path.join(__dirname, '..', '..');
const src = f => fs.readFileSync(path.join(ROOT, f), 'utf8');

function load(kdx) {
  const ctx = { AFP_TEST: true, console, setTimeout: () => 0, URLSearchParams, localStorage: { getItem: () => null, setItem() {} },
    document: { getElementById: () => null, addEventListener() {} }, fetch: async () => { throw new Error('offline'); } };
  ctx.window = ctx; ctx.globalThis = ctx;
  ctx.POOLS_CONFIG = { tokens: [{ sym: 'KOIN', id: 'KOIN' }] };
  vm.createContext(ctx);
  vm.runInContext(src('js/loopcore.js'), ctx);
  ctx.AFP = { T: {}, pools: [], KDX_RAW: kdx || [], KDX_DONE: true, fmt: x => String(x), fromRaw: (r, d) => Number(r) / 10 ** d };
  vm.runInContext(src('js/swap.js'), ctx);
  return ctx.AFPSwapTest;
}
const E8 = 10n ** 8n;

test('one pool: about 1% of the reserve, and the edge is exact', () => {
  const S = load();
  const pool = { venue: 'own', id: 'own:KOIN/USDT', t: ['KOIN', 'USDT'], r: [1000n * E8, 1000n * E8], fee: 30, usd: 1e4 };
  const route = { hops: [{ pool, from: 'KOIN', to: 'USDT' }] };
  const spot = 1 * (1 - 30 / 10000);
  const cap = S.maxUnderImpact(route, spot, 1);
  assert.ok(cap > 10n * E8 && cap < 103n * E8 / 10n, `cap ${cap}`);
  const out = x => { const rin = pool.r[0], rout = pool.r[1], xi = x * 9970n / 10000n; return rout * xi / (rin + xi); };
  const imp = x => 1 - Number(out(x)) / (Number(x) * spot);
  assert.ok(imp(cap) <= 0.0101, 'at the cap: about 1% or less');
  assert.ok(imp(cap * 102n / 100n) > 0.01, 'a bit more: over 1%');
});

test('nothing sensible in, nothing out', () => {
  const S = load();
  assert.strictEqual(S.maxUnderImpact(null, 1, 1), 0n);
  assert.strictEqual(S.maxUnderImpact({ hops: [] }, 1, 1), 0n);
  const pool = { venue: 'own', id: 'p', t: ['A', 'B'], r: [1000n, 1000n], fee: 30 };
  assert.strictEqual(S.maxUnderImpact({ hops: [{ pool, from: 'A', to: 'B' }] }, 0, 1), 0n);
});

test('shown in the quote and never touches the swap', () => {
  const s = src('js/swap.js');
  const fn = s.slice(s.indexOf('function maxUnderImpact'), s.indexOf('// Quote including the fee'));
  assert.ok(!/provider|live\(|FROM\s*=|TO\s*=[^=]|ops\.push/.test(fn), 'pure: no chain reads, no state changes');
  assert.match(s, /Minimum you get<\/span><b>\$\{fmtAmt\(min, TO\)\} \$\{esc\(tok\(TO\)\.sym\)\}<\/b>\$\{impactLine\(r\)\}/);
});

// two KoinDX hops (fixed 0.25% fee in LoopCore), found by best() itself, rendered by impactLine
test('best() hands its route to the line; two KoinDX hops; the 0.1% fee is counted like the shown impact', async () => {
  const pair = (id, a, b, ra, rb) => ({ id, token0: { id: a, symbol: a, decimals: 8 }, token1: { id: b, symbol: b, decimals: 8 }, reserve0: String(ra), reserve1: String(rb), reserveUSD: '10000' });
  const S = load([pair('p1', 'AAA', 'MID', 1000, 2000), pair('p2', 'MID', 'BBB', 2000, 500)]);
  for (const id of ['AAA', 'MID', 'BBB']) S.addTok({ id, sym: id, dec: 8, listed: true });
  const r = await S.best('AAA', 'BBB', 1n * E8, { rough: true });
  assert.ok(r && r.route1 && r.route1.hops.length === 2, 'best() returns its single best route');
  const spot = r.spot;
  const noFee = S.maxUnderImpact(r.route1, spot, 1);
  const withFee = S.maxUnderImpact(r.route1, spot, 0.9);
  assert.ok(noFee > withFee && withFee > 0n, 'the fee leaves less room');
  // the route alone at the no-fee cap: about 1%
  const out = x => { let v = x; for (const h of r.route1.hops) { const i = h.pool.t[0] === h.from ? 0 : 1, rin = h.pool.r[i], rout = h.pool.r[1 - i], xi = v * 9975n / 10000n; v = rout * xi / (rin + xi); } return v; };
  const impact = x => 1 - Number(out(x)) / (Number(x) * spot);
  assert.ok(impact(noFee) <= 0.0101 && impact(noFee * 102n / 100n) > 0.01, 'two hops: the edge is at 1%');
  const line = S.impactLine(Object.assign({}, r, { fee: { feeIn: 1n } }), 'AAA');
  assert.match(line, /Under 1% price impact \(this route\)/);
  const shown = Number(line.match(/up to ([0-9.e+-]+) AAA/)[1]);
  const gross = Number(withFee) * 10000 / 9990 / 1e8;
  assert.ok(Math.abs(shown - gross) / gross < 1e-6, `typed amount includes the fee: ${shown} vs ${gross}`);
  assert.ok(Number(S.impactLine(Object.assign({}, r, { fee: null }), 'AAA').match(/up to ([0-9.e+-]+)/)[1]) > shown, 'no fee: a larger cap');
});
