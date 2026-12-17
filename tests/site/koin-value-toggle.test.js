// KOIN | USD values (Carl, 2026-12-15): one choice per visitor, kept in this browser only, on the site and in the
// phone app. KOIN prices come only from pool reserves; a token no pool links to KOIN (BUN/FLOUR) has no value.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const root = path.join(__dirname, '..', '..');
const read = f => fs.readFileSync(path.join(root, f), 'utf8');
const src = read('js/koin-value.js');

function load(start) {
  const store = { v: start == null ? null : start }, events = [];
  const ctx = {
    localStorage: { getItem: k => (k === 'afp.valueUnit' ? store.v : null), setItem: (k, v) => { if (k === 'afp.valueUnit') store.v = v; } },
    CustomEvent: function (name, o) { this.type = name; this.detail = o && o.detail; },
    dispatchEvent: e => events.push(e),
  };
  ctx.globalThis = ctx; vm.createContext(ctx); vm.runInContext(src, ctx);
  return { KV: ctx.KoinValue, store, events };
}
const K = '19GYjDBVXU7keLbYvMLazsGQn3GTWHjHkK';

test('the choice: USD unless KOIN was picked; kept in localStorage; an event tells the page', () => {
  const { KV, store, events } = load();
  assert.strictEqual(KV.get(), 'USD');
  assert.strictEqual(KV.set('KOIN'), 'KOIN');
  assert.strictEqual(store.v, 'KOIN');
  assert.strictEqual(KV.get(), 'KOIN');
  assert.strictEqual(events.length, 1);
  assert.strictEqual(events[0].type, 'afp:unit');
  assert.strictEqual(events[0].detail.unit, 'KOIN');
  assert.strictEqual(KV.set('<script>'), 'USD', 'anything else is USD');
  assert.strictEqual(load('junk').KV.get(), 'USD');
});

test('the choice is never sent anywhere (no fetch, no cookie, no tracking)', () => {
  assert.ok(!/fetch\(|XMLHttpRequest|document\.cookie|sendBeacon/.test(src));
});

test('KOIN prices: the deepest direct KOIN pool, from either venue', () => {
  const { KV } = load();
  const px = KV.prices([
    { a: K, b: 'UP', ra: 100, rb: 1000, venue: 'KoinDX' },
    { a: 'UP', b: K, ra: 50000, rb: 9000, venue: 'A Few Pools' },
  ], K);
  assert.strictEqual(px.get(K).koin, 1);
  assert.strictEqual(px.get('UP').koin, 9000 / 50000);
  assert.strictEqual(px.get('UP').venue, 'A Few Pools');
  assert.strictEqual(px.get('UP').hops, 1);
});

test('a token with no KOIN pool is priced through a token that has one; the route with the most KOIN behind it wins (AB-112)', () => {
  const { KV } = load();
  const px = KV.prices([
    { a: K, b: 'UP', ra: 1000, rb: 10000 },          // 1 UP = 0.1 KOIN, 1000 KOIN deep
    { a: 'UP', b: 'RLE', ra: 5000, rb: 50000 },      // 1 RLE = 0.1 UP = 0.01 KOIN
    { a: K, b: 'X', ra: 20, rb: 20 },                 // small direct pool: 1 X = 1 KOIN, 20 KOIN deep
    { a: 'UP', b: 'X', ra: 5000, rb: 250 },           // route through UP: 1 X = 20 UP = 2 KOIN, 500 KOIN deep
  ], K);
  assert.ok(Math.abs(px.get('RLE').koin - 0.01) < 1e-12);
  assert.strictEqual(px.get('RLE').hops, 2);
  assert.strictEqual(px.get('X').koin, 2, 'the deep route beats a thin direct KOIN pool');
  assert.strictEqual(px.get('X').hops, 2);
  assert.strictEqual(px.get('X').depth, 500);
});

test('AB-112: a 10 KOIN dust pool does not set the price of a token whose real market is 50,000 KOIN deep (audit RTW-3)', () => {
  const { KV } = load();
  const USDT = 'vUSDT', LT = 'LT';
  const pairs = [
    { a: K, b: USDT, ra: 1_000_000, rb: 50_000, venue: 'KoinDX' },   // 1 vUSDT = 20 KOIN, deep
    { a: LT, b: USDT, ra: 100_000, rb: 2_500, venue: 'A Few Pools' }, // 1 LT = 0.025 vUSDT = 0.5 KOIN
    { a: K, b: LT, ra: 10, rb: 0.000001, venue: 'KoinDX' },          // attacker: 10 KOIN + a speck of LT
  ];
  const px = KV.prices(pairs, K);
  assert.ok(Math.abs(px.get(LT).koin - 0.5) < 1e-9, `LT priced at ${px.get(LT).koin} KOIN`);
  assert.ok(KV.poolKoin(px, pairs[1]).koin < 1e6);
});

test('AB-112: the value is the median of the routes at least half as deep as the deepest', () => {
  const { KV } = load();
  const px = KV.prices([
    { a: K, b: 'T', ra: 1000, rb: 1000, venue: 'A' },  // 1 KOIN, 1000 deep
    { a: K, b: 'T', ra: 900, rb: 450, venue: 'B' },    // 2 KOIN, 900 deep
    { a: K, b: 'T', ra: 800, rb: 200, venue: 'C' },    // 4 KOIN, 800 deep (pushed up)
    { a: K, b: 'T', ra: 100, rb: 1, venue: 'D' },      // 100 KOIN, 100 deep: under half, left out
  ], K);
  assert.strictEqual(px.get('T').koin, 2, 'median of 1, 2 and 4');
  assert.strictEqual(px.get('T').routes, 3);
  assert.strictEqual(px.get('T').venue, 'A', 'the deepest route is named');
});

test('AB-112 review: with two routes the lower one counts, so one pool can not move the price by any amount', () => {
  const { KV } = load();
  const px = KV.prices([
    { a: K, b: 'T', ra: 1000, rb: 1000, venue: 'A' },  // honest: 1 KOIN, 1000 deep
    { a: K, b: 'T', ra: 500, rb: 0.001, venue: 'B' },  // an issuer's own pool, 500 deep, a speck of T: 500,000 KOIN
  ], K);
  assert.strictEqual(px.get('T').koin, 1, 'the lower middle, never the average (~250,000)');
  assert.strictEqual(px.get('T').routes, 2);
});

test('AB-112: a route never runs through the token it prices, and never past MAX_HOPS steps', () => {
  const { KV } = load();
  const chain = [{ a: K, b: 'T1', ra: 1000, rb: 1000 }];
  for (let i = 1; i <= 6; i++) chain.push({ a: `T${i}`, b: `T${i + 1}`, ra: 1000, rb: 1000 });
  const px = KV.prices(chain, K);
  assert.strictEqual(px.get(`T${KV.MAX_HOPS}`).hops, KV.MAX_HOPS);
  assert.strictEqual(px.has(`T${KV.MAX_HOPS + 1}`), false);
  // a loop back to a token never prices it through itself
  const loop = KV.prices([{ a: K, b: 'A', ra: 100, rb: 100 }, { a: 'A', b: 'B', ra: 100, rb: 100 }, { a: 'B', b: 'A', ra: 1e9, rb: 1 }], K);
  assert.strictEqual(loop.get('A').koin, 1);
});

test('BUN and FLOUR, paired only with each other, have no KOIN value and the pool says why', () => {
  const { KV } = load();
  const px = KV.prices([{ a: K, b: 'UP', ra: 100, rb: 100 }, { a: 'BUN', b: 'FLOUR', ra: 100, rb: 200 }], K);
  assert.strictEqual(px.has('BUN'), false);
  assert.strictEqual(px.has('FLOUR'), false);
  const v = KV.poolKoin(px, { a: 'BUN', b: 'FLOUR', ra: 100, rb: 200 });
  assert.strictEqual(v.koin, null);
  assert.match(v.why, /No pool with at least 10 KOIN behind it links this token to KOIN/);
});

test('a dust pool (under 10 KOIN on its priced side) never sets a price: 1 KOIN cannot price a token', () => {
  const { KV } = load();
  assert.strictEqual(KV.MIN_DEPTH, 10);
  const px = KV.prices([{ a: K, b: 'BUN', ra: 1, rb: 0.000001 }, { a: K, b: 'UP', ra: 1000, rb: 10000 }, { a: 'UP', b: 'Y', ra: 50, rb: 1 }], K);
  assert.strictEqual(px.has('BUN'), false, 'a 1 KOIN pool at a silly price is ignored');
  assert.strictEqual(px.has('Y'), false, 'a route whose priced side is worth 5 KOIN is ignored too');
  assert.strictEqual(KV.poolKoin(px, { a: K, b: 'BUN', ra: 1, rb: 0.000001 }).koin, null, 'and that pool shows no value, not half a value');
});

test('every pool with a route has a value for both sides (never half, never doubled)', () => {
  const { KV } = load();
  const pairs = [{ a: K, b: 'UP', ra: 1000, rb: 10000 }, { a: 'UP', b: 'RLE', ra: 5000, rb: 50000 }, { a: 'RLE', b: 'Z', ra: 7000, rb: 3 }];
  const px = KV.prices(pairs, K);
  for (const p of pairs) {
    const v = KV.poolKoin(px, p).koin;
    assert.ok(v > 0, `${p.a}/${p.b}`);
    assert.ok(Math.abs(v - 2 * p.ra * px.get(p.a).koin) < 1e-9, 'both sides worth the same at the pool price');
  }
});

test('empty, zero and broken reserves are skipped, never priced', () => {
  const { KV } = load();
  const px = KV.prices([{ a: K, b: 'A', ra: 0, rb: 5 }, { a: K, b: 'B', ra: 'x', rb: 5 }, { a: K, b: K, ra: 1, rb: 1 }, null, { a: K, b: 'C', ra: 20n, rb: 40n }].filter(Boolean), K);
  assert.strictEqual(px.has('A'), false);
  assert.strictEqual(px.has('B'), false);
  assert.strictEqual(px.get('C').koin, 0.5);
});

test('KOIN text: rounding, dust and no value', () => {
  const { KV } = load();
  assert.strictEqual(KV.fmtKoin(1234.5), '1,235 KOIN');
  assert.strictEqual(KV.fmtKoin(12.345), '12.35 KOIN');
  assert.strictEqual(KV.fmtKoin(0.001), '< 0.01 KOIN');
  assert.strictEqual(KV.fmtKoin(0), '0 KOIN');
  assert.strictEqual(KV.fmtKoin(null), '—');
});

test('the pages that show values load js/koin-value.js before the menu, with one ?v= stamp', () => {
  const stamps = new Set();
  for (const f of ['index.html', 'tokens.html', 'vhp.html']) {
    const h = read(f), kv = h.indexOf('js/koin-value.js?v='), nav = h.indexOf('js/site-nav.js');
    assert.ok(kv > 0 && kv < nav, f);
    stamps.add(h.match(/js\/koin-value\.js\?v=(\d+)/)[1]);
  }
  assert.strictEqual(stamps.size, 1);
});

test('the top bar has KOIN | USD (desktop) and the phone app has it in the More sheet', () => {
  const nav = read('js/site-nav.js'), app = read('js/app.js'), css = read('css/app.css');
  assert.ok(/if \(window\.KoinValue\) \{[\s\S]*?className = 'unitPick'[\s\S]*?window\.KoinValue\.set\(b\.dataset\.unit\)/.test(nav));
  assert.ok(/nav\.siteNav \.unitPick\{display:none\}/.test(css), 'the phone top bar stays uncluttered');
  assert.ok(/window\.KoinValue \? `<div class="appLang appUnit"[\s\S]*?Values in KOIN[\s\S]*?Values in USD/.test(app), 'phone More sheet');
  assert.ok(/closest\('\[data-unit\]'\); if \(b && window\.KoinValue\) window\.KoinValue\.set/.test(app));
});

test('Tokens page: every token a pool links to KOIN gets a KOIN price and every pool row a KOIN value', () => {
  const ctx = { globalThis: null }; ctx.globalThis = ctx; ctx.window = ctx; vm.createContext(ctx);
  vm.runInContext(src, ctx);
  const F = require(path.join(root, 'js', 'token-finder.js'));
  const pairs = [
    { token0: { id: 'koin', symbol: 'KOIN' }, token1: { id: '17t977jJZ7DYKPQsjqtStbpvmde1DditXW', symbol: 'UP' }, reserve0: '1000', reserve1: '10000', reserveUSD: '0' },
    { token0: { id: '17t977jJZ7DYKPQsjqtStbpvmde1DditXW', symbol: 'UP' }, token1: { id: '1Ee4FLRyLWEhmhGZzwiRe82yXtJmq5J7yJ', symbol: 'RLE' }, reserve0: '500', reserve1: '5000', reserveUSD: '0' },
    { token0: { id: '1BunBunBunBunBunBunBunBunBunBun11', symbol: 'BUN' }, token1: { id: '1FLourFLourFLourFLourFLourFLour11', symbol: 'FLOUR' }, reserve0: '5', reserve1: '9', reserveUSD: '0' },
  ];
  const T = F.build({ pairs, kv: ctx.KoinValue });
  assert.strictEqual(T.get(K).koin, 1);
  assert.strictEqual(T.get('17t977jJZ7DYKPQsjqtStbpvmde1DditXW').koin, 0.1);
  assert.ok(Math.abs(T.get('1Ee4FLRyLWEhmhGZzwiRe82yXtJmq5J7yJ').koin - 0.01) < 1e-12);
  assert.strictEqual(T.get('1Ee4FLRyLWEhmhGZzwiRe82yXtJmq5J7yJ').pools[0].koin, 100, 'UP/RLE: 500 UP x 0.1 x 2');
  assert.strictEqual(T.get('1BunBunBunBunBunBunBunBunBunBun11').koin, 0);
  assert.strictEqual(T.get('1BunBunBunBunBunBunBunBunBunBun11').pools[0].koin, 0);
  const page = read('js/tokens-page.js');
  assert.ok(/Price \(KOIN\)/.test(page) && /KVAL|KV\.NO_ROUTE/.test(page), 'the Tokens page shows KOIN prices and says why one is missing');
});

test('every view that shows a value follows the choice and redraws when it changes', () => {
  assert.ok(/A\(\)\.val\(t\.sym/.test(read('js/rebalance.js')) && /A\(\)\.money\(usdIn\)/.test(read('js/rebalance.js')), 'Rebalance value in/out');
  const dust = read('js/dust.js');
  assert.ok(/worthText\(f\)/.test(dust), 'Sweep dust worth');
  assert.ok(/KV\.get\(\) === 'KOIN' \|\| f\.usd == null\)\) return KV\.fmtKoin\(k\)/.test(dust), 'no dollar price: the KOIN worth is shown');
  assert.ok(/const autoPick = \(f, limit\) => [^\n]*f\.usd != null && f\.usd > 0 && f\.usd < limit;/.test(dust), 'what is ticked for you still follows the dollar limit');
  assert.ok(/if \(FOUND\.length && !BUSY\) paintList\(\)/.test(dust), 'no redraw during a send');
  assert.ok(/A\(\)\.val \|\|/.test(read('js/pools-insights.js')), 'positions and address check');
  assert.ok(/A\.val \? A\.val\(t\.sym, 1\)/.test(read('js/owner-income.js')), 'owner income');
  assert.ok(/KoinValue\.get\(\)==='KOIN'/.test(read('js/vhp.js')), 'VHP chart');
  for (const f of ['js/pools.js', 'js/rebalance.js', 'js/dust.js', 'js/tokens-page.js', 'js/vhp.js']) assert.ok(read(f).includes("'afp:unit'"), f);
});
