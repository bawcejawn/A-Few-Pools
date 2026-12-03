// #9 small version: the swap box says how much the best route takes with under 1% price impact.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const ROOT = path.join(__dirname, '..', '..');
const src = f => fs.readFileSync(path.join(ROOT, f), 'utf8');

function load() {
  const ctx = { AFP_TEST: true, console, setTimeout: () => 0, URLSearchParams, localStorage: { getItem: () => null, setItem() {} },
    document: { getElementById: () => null, addEventListener() {} }, fetch: async () => { throw new Error('offline'); } };
  ctx.window = ctx; ctx.globalThis = ctx;
  ctx.POOLS_CONFIG = { tokens: [{ sym: 'KOIN', id: 'KOIN' }] };
  vm.createContext(ctx);
  vm.runInContext(src('js/loopcore.js'), ctx);
  ctx.AFP = { T: {}, pools: [], KDX_RAW: [], KDX_DONE: true };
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
