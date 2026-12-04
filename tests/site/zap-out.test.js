// Zap out (idea #13): remove liquidity and receive only one of the pool's two tokens, in one transaction.
// The share comes out with its usual minimums, then the guaranteed minimum of the other token is swapped for the
// chosen one in the same pool, priced on the pool as it is after the withdrawal, with the user's slippage.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const root = path.join(__dirname, '..', '..');
const js = fs.readFileSync(path.join(root, 'js', 'pools.js'), 'utf8');
const between = (a, b) => js.slice(js.indexOf(a), js.indexOf(b, js.indexOf(a)) + b.length);
const fnOf = name => js.slice(js.indexOf(`async function ${name}(`), js.indexOf('\n  }\n', js.indexOf(`async function ${name}(`)));

function state(pool, { pct = 100, to = '', slip = 50n } = {}) {
  const ctx = { selPool: () => pool, slipBps: () => slip, $: id => ({ rPct: { value: String(pct) }, rTo: { value: to } })[id] };
  vm.createContext(ctx);
  vm.runInContext(between('  function quote(p, inSym, amountIn) {', '\n  }\n') + between('  function remState() {', '\n  }\n') + 'this.remState = remState; this.quote = quote;', ctx);
  return { s: ctx.remState(), quote: ctx.quote };
}
const E8 = 100000000n;
const POOL = { A: 'KOIN', B: 'vUSDT', ra: 1000n * E8, rb: 2000n * E8, total: 1000000n, mine: 100000n, fee: 100 };

test('both tokens (the default): unchanged, no swap', () => {
  const { s } = state(POOL);
  assert.strictEqual(s.to, '');
  assert.strictEqual(s.outA, 100n * E8); assert.strictEqual(s.outB, 200n * E8);
  assert.strictEqual(s.minA, s.outA * 9950n / 10000n);
});

test('only KOIN: swaps the vUSDT minimum on the pool AFTER the withdrawal, with slippage on the swap', () => {
  const { s, quote } = state(POOL, { to: 'KOIN' });
  assert.strictEqual(s.other, 'vUSDT');
  assert.strictEqual(s.sIn, s.minB, 'only the guaranteed vUSDT is swapped, never more than comes out');
  const after = { ...POOL, ra: POOL.ra - s.outA, rb: POOL.rb - s.outB };
  assert.strictEqual(s.swapOut, quote(after, 'vUSDT', s.sIn).out, 'priced on the moved pool');
  assert.ok(s.swapOut < quote(POOL, 'vUSDT', s.sIn).out, 'the moved pool gives less than the untouched one would');
  assert.strictEqual(s.swapMin, s.swapOut * 9950n / 10000n);
  assert.strictEqual(s.toMin, s.minA + s.swapMin);
  // about 100 + ~197 KOIN worth of the 200 vUSDT at a 1:2 price, minus fee and impact
  assert.ok(s.toMin > 180n * E8 && s.toMin < 200n * E8, String(s.toMin));
});

test('only vUSDT works the other way round; an unknown choice means both tokens', () => {
  const { s } = state(POOL, { to: 'vUSDT' });
  assert.strictEqual(s.other, 'KOIN'); assert.strictEqual(s.sIn, s.minA); assert.strictEqual(s.toMin, s.minB + s.swapMin);
  assert.strictEqual(state(POOL, { to: 'EVIL' }).s.to, '');
});

test('the transaction: remove with its minimums, approve exactly the swapped amount, swap with min_out; reviewed first', () => {
  const f = fnOf('doZapOut');
  const iRev = f.indexOf('await review('), iRem = f.indexOf("'remove_liquidity'"), iApp = f.indexOf("'approve'"), iSwap = f.indexOf("'swap'");
  assert.ok(iRev > 0 && iRev < iRem && iRem < iApp && iApp < iSwap, 'review, then remove, approve, swap');
  assert.match(f, /op\(pool, 'remove_liquidity', \{ from: W\.address, token_a: T\[p\.A\]\.id, token_b: T\[p\.B\]\.id, shares: s\.shares\.toString\(\), min_a: s\.minA\.toString\(\), min_b: s\.minB\.toString\(\) \}\)/);
  assert.match(f, /op\(token\(other\), 'approve', \{ owner: W\.address, spender: CONTRACT, value: s\.sIn\.toString\(\) \}\)/);
  assert.match(f, /op\(pool, 'swap', \{ from: W\.address, token_in: T\[other\]\.id, token_out: T\[to\]\.id, amount_in: s\.sIn\.toString\(\), min_out: s\.swapMin\.toString\(\) \}\)/);
  assert.match(f, /if \(!s\.shares \|\| !s\.sIn \|\| !s\.swapMin\) throw/);
  assert.match(fnOf('doRemove'), /if \(s && s\.to\) return doZapOut\(\);/);
  assert.ok(f.indexOf('await loadPools()') < f.indexOf('remState()') && f.indexOf('remState()') < iRev, 'fresh reserves, then the state, then the review');
});

test('the page: a "You receive" choice under Remove, its options escaped', () => {
  const html = fs.readFileSync(path.join(root, 'index.html'), 'utf8');
  assert.match(html, /<select id="rTo"><option value="">Both tokens<\/option><\/select>/);
  assert.match(js, /<option value="\$\{esc\(p0\.A\)\}">Only \$\{esc\(p0\.A\)\}<\/option>/);
  assert.match(js, /\$\('rTo'\)\.onchange = renderRem;/);
});

test('the choice is rebuilt for the chosen pool before anything is worked out (the screen never shows another pool\'s choice)', () => {
  const r = js.slice(js.indexOf('  function renderRem() {'), js.indexOf('\n  }\n', js.indexOf('  function renderRem() {')));
  assert.ok(r.indexOf("rTo.innerHTML =") > 0 && r.indexOf("rTo.innerHTML =") < r.indexOf('remState()'));
  assert.match(r, /The pool would be empty: choose Both tokens/);
  const { s } = state({ ...POOL, mine: POOL.total }, { to: 'KOIN' });
  assert.strictEqual(s.swapMin, 0n, 'all shares out: nothing left to swap against, so no zap');
});
