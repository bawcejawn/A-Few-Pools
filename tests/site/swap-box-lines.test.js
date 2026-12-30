// The lines under the swap box amounts (Carl 2026-12-30: fewer words). What people must know before signing stays in
// view: the minimum, the price impact, the fees. The route and the rest sit in "Route > Details". Display only.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const ROOT = path.join(__dirname, '..', '..');
const src = f => fs.readFileSync(path.join(ROOT, f), 'utf8');
const KOIN = '19GYjDBVXU7keLbYvMLazsGQn3GTWHjHkK', USDC = '1N8iYrYEJdCVK1rhbqv3qZUzHcpoeKmFnj';

function load() {
  const w = { AFP_TEST: true, POOLS_CONFIG: { tokens: [{ sym: 'KOIN', id: KOIN }] }, addEventListener: () => {} };
  const ctx = { window: w, document: { getElementById: () => null, addEventListener: () => {} }, console, setTimeout, clearTimeout, setInterval: () => 0, fetch: () => Promise.reject(new Error('offline')), localStorage: { getItem: () => null, setItem: () => {} }, utils: {}, Contract: function () {} };
  ctx.globalThis = ctx;
  vm.createContext(ctx);
  vm.runInContext(src('js/loopcore.js'), ctx); ctx.LoopCore = ctx.LoopCore || w.LoopCore;
  w.AFP = { T: {}, pools: [], KDX_RAW: [], fromRaw: (r, d) => Number(r) / 10 ** d, fmt: (x, n) => String(+x.toFixed(n)), onRefresh: [] };
  vm.runInContext(src('js/swap.js'), ctx);
  const S = w.AFPSwapTest;
  S.addTok({ id: USDC, sym: 'vUSDC', dec: 8, listed: true });
  S.addTok({ id: KOIN, sym: 'KOIN', dec: 8, listed: true });
  S.addTok({ id: 'UP', sym: 'UP', dec: 8, listed: true });
  return S;
}
const hop = (from, to, fee, venue = 'own') => ({ from, to, pool: { venue, id: from + to + fee, t: [from, to], r: [10n ** 14n, 10n ** 14n], fee } });
const quote = (parts, extra = {}) => ({ from: USDC, to: KOIN, amt: 100n, out: 100n, spot: 1, parts, route1: parts[0].route, fee: null, ...extra });
const split = quote([{ amt: 60n, route: { hops: [hop(USDC, 'UP', 300), hop('UP', KOIN, 100)] } }, { amt: 40n, route: { hops: [hop(USDC, KOIN, 100)] } }], { split: true, single: 99n });
const parts = html => { const i = html.indexOf('<details'); return [html.slice(0, i), html.slice(i)]; };

test('pool fees: hops compound, routes count by their share', () => {
  const S = load();
  assert.ok(Math.abs(S.poolFeePct(split) - (0.6 * (1 - 0.97 * 0.99) + 0.4 * 0.01) * 100) < 1e-9);
  assert.strictEqual(S.poolFeePct({ parts: [] }), 0);
});

test('minimum, price impact and fees are in view without opening anything', () => {
  const [top, more] = parts(load().infoHtml(split, 7, 5n * 10n ** 8n));
  assert.match(top, /Minimum you get<\/span><b>5 KOIN<\/b>/);
  assert.match(top, /Price impact<\/span><b class="down">7%/, 'a high impact is still red');
  assert.match(top, /Fees<\/span><b>2\.78% pool fees<\/b>/);
  assert.match(more, /Split 2 ways<\/b>[\s\S]*Splitting pays 1\.01% more than one route/);
  assert.match(more, /60% · vUSDC → UP <span class="mute">\(A Few Pools 3%\)/);
  assert.match(more, /Waived: route uses A Few Pools \(pool fees above still apply\)/);
});

test('the 0.1% aggregator fee is in view when it applies, and never called waived when no A Few Pools pool is used', () => {
  const S = load(), one = [{ amt: 100n, route: { hops: [hop(USDC, KOIN, 25, 'koindx')] } }];
  const [top, more] = parts(S.infoHtml(quote(one, { fee: { token: KOIN, feeIn: 10n ** 7n } }), 0, 1n));
  assert.match(top, /0\.25% pool fees \+ 0\.1% aggregator fee/);
  assert.match(more, /0\.1% · 0\.1 KOIN/);
  assert.match(more, /<b>vUSDC → KOIN<\/b>/);
  const none = S.infoHtml(quote(one), 0, 1n);
  assert.ok(/None on this swap/.test(none) && !/Waived/.test(none));
});

test('a token name can not inject markup', () => {
  const S = load(); S.addTok({ id: 'UP', sym: '<img src=x>', dec: 8 });
  assert.ok(!/<img/.test(S.infoHtml(split, 0, 1n)));
  // one route (its short form lists the symbols), and as the token received and the fee token
  const via = quote([{ amt: 100n, route: { hops: [hop(USDC, 'UP', 25, 'koindx'), hop('UP', KOIN, 25, 'koindx')] } }]);
  const to = quote([{ amt: 100n, route: { hops: [hop(USDC, 'UP', 25, 'koindx')] } }], { to: 'UP', fee: { token: 'UP', feeIn: 5n } });
  for (const r of [via, to]) { const h = S.infoHtml(r, 0, 1n); assert.ok(h.includes('&lt;img') && !/<img/.test(h)); }
});

test('a re-quote keeps Details open when the reader opened it', () => {
  const s = src('js/swap.js'), fn = s.slice(s.indexOf('  let MORE = false;'), s.indexOf('  // "Up to X with under 1% price impact"'));
  const box = { innerHTML: '' }; let more = { open: true };
  const set = new Function('$', fn + '; return h => { setInfo(h); return MORE; };')(id => (id === 'sInfo' ? box : more));
  assert.strictEqual(set('x'), true); assert.strictEqual(box.innerHTML, 'x');
  more = null; assert.strictEqual(set(''), true, 'the box empties while a new quote loads');
  more = { open: false }; assert.strictEqual(set('y'), false);
});
