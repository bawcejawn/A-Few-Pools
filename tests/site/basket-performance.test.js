// How each Basket has done (Roadmap item 9): js/basket-perf.js works out each Basket's 7- and 30-day change compared
// with holding KOIN, from the KoinDX pool histories that scripts/market-history.mjs already writes every 30 minutes.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const ROOT = path.join(__dirname, '..', '..');
const src = f => fs.readFileSync(path.join(ROOT, f), 'utf8');

function load(extra = {}) {
  const ctx = { ...extra }; ctx.window = ctx;
  vm.createContext(ctx); vm.runInContext(src('js/basket-perf.js'), ctx);
  return ctx.AFPBasketPerf;
}
const P = load();
const DAY = 86400, NOW = 1800000000;
const KOIN = P.KOIN, VHP = '12Y5vW6gk8GceH53YfRkRre2Rrcsgw7Naq', UP = '17t977jJZ7DYKPQsjqtStbpvmde1DditXW';
// a token whose KOIN price is `before` until `at` days ago, then `after`
const step = (before, after, at) => [[NOW - 40 * DAY, before], [NOW - at * DAY, after]];

test('a Basket of only KOIN is level with holding KOIN', () => {
  assert.strictEqual(P.perf([{ to: KOIN, pct: '100' }], 7, NOW, () => null), 0);
});

test('buy-and-hold math: half in a token that doubled is +50% against KOIN; a token that halved is -25%', () => {
  const rows = [{ to: KOIN, pct: '50' }, { to: VHP, pct: '50' }];
  assert.ok(Math.abs(P.perf(rows, 7, NOW, () => step(1, 2, 3)) - 0.5) < 1e-9);
  assert.ok(Math.abs(P.perf(rows, 7, NOW, () => step(1, 0.5, 3)) + 0.25) < 1e-9);
  // the move happened 10 days ago: inside the 30-day window, before the 7-day one
  assert.strictEqual(P.perf(rows, 7, NOW, () => step(1, 2, 10)), 0);
  assert.ok(Math.abs(P.perf(rows, 30, NOW, () => step(1, 2, 10)) - 0.5) < 1e-9);
});

test('compare with the token you pay with, or in US dollars (Carl 2026-12-05)', () => {
  const VUSDC = '1N8iYrYEJdCVK1rhbqv3qZUzHcpoeKmFnj';
  // UP doubled in KOIN, the dollar (vUSDC) also doubled in KOIN (KOIN halved in dollars)
  const get = id => (id === UP ? step(1, 2, 3) : id === VUSDC ? step(1, 2, 3) : null);
  const rows = [{ to: KOIN, pct: '50' }, { to: UP, pct: '50' }];
  assert.ok(Math.abs(P.perf(rows, 7, NOW, get, KOIN) - 0.5) < 1e-9, 'vs KOIN: +50%');
  assert.ok(Math.abs(P.perf(rows, 7, NOW, get, UP) + 0.25) < 1e-9, 'vs holding UP: -25%');
  assert.ok(Math.abs(P.perf(rows, 7, NOW, get, 'USD') + 0.25) < 1e-9, 'in dollars: -25%');
  assert.strictEqual(P.perf([{ to: UP, pct: '100' }], 7, NOW, get, UP), 0, 'a Basket of only the token you pay with is level');
  assert.strictEqual(P.perf(rows, 7, NOW, () => null, 'USD'), null, 'no dollar history: nothing shown');
  // the list offers every priced token plus US dollars; anything else falls back to KOIN
  assert.strictEqual(JSON.stringify(P.BASES), JSON.stringify([...Object.keys(P.SYM), 'USD']));
  for (const id of Object.keys(P.SYM)) assert.ok(id === KOIN || P.PAIRS[id], id + ' has a price history');
  assert.strictEqual(P.setBase('1Evil'), KOIN); assert.strictEqual(P.setBase('USD'), 'USD'); P.setBase(KOIN);
});

test('one odd trade that is undone within the hour does not swing the figure', () => {
  const s = [[NOW - 40 * DAY, 1], [NOW - 7 * DAY - 1800, 5], [NOW - 7 * DAY - 60, 1]];
  assert.strictEqual(P.perf([{ to: VHP, pct: '100' }], 7, NOW, () => s), 0);
});

test('no guess: a token without history, a history that starts too late, or a mix not adding to 100% shows nothing', () => {
  assert.strictEqual(P.perf([{ to: KOIN, pct: '50' }, { to: '1Unknown', pct: '50' }], 7, NOW, () => null), null);
  assert.strictEqual(P.perf([{ to: VHP, pct: '100' }], 30, NOW, () => [[NOW - 10 * DAY, 1]]), null);
  assert.strictEqual(P.perf([{ to: KOIN, pct: '60' }], 7, NOW, () => null), null);
  assert.strictEqual(P.html([{ to: VHP, pct: '100' }], NOW, () => null), '');
});

test('a prepared file is read carefully: stale files and odd rows are dropped; KOIN side follows the pool', () => {
  const now = Date.parse('2026-12-05T00:00:00Z') / 1000;
  const f = { updated: '2026-12-04T23:00:00Z', rows: [[now - 100, 1, '200', '100'], [now - 50, 2, 'x', '1'], ['t', 3, '1', '1'], [now - 10, 4, '0', '5']] };
  assert.strictEqual(JSON.stringify(P.series(f, 'a', now)), JSON.stringify([[now - 100, 2]]));
  assert.strictEqual(JSON.stringify(P.series(f, 'b', now)), JSON.stringify([[now - 100, 0.5]]));
  assert.strictEqual(P.series({ ...f, updated: '2026-11-20T00:00:00Z' }, 'a', now), null, 'more than 3 days old: not used');
  assert.strictEqual(P.series({ rows: f.rows }, 'a', now), null, 'no updated time: not used');
});

test('the card line: 7 and 30 days with signs and colours, a 30-day line, and never an APR or yearly figure', () => {
  const h = P.html([{ to: KOIN, pct: '50' }, { to: UP, pct: '50' }], NOW, () => step(1, 1.2, 3));
  assert.match(h, /7 days <b class="up">\+10\.0%<\/b> · 30 days <b class="up">\+10\.0%<\/b> vs holding KOIN/);
  assert.match(P.html([{ to: KOIN, pct: '50' }, { to: UP, pct: '50' }], NOW, () => step(1, 1.2, 3), UP), /vs holding UP/);
  assert.match(P.html([{ to: KOIN, pct: '50' }, { to: UP, pct: '50' }], NOW, () => step(1, 1.2, 3), 'USD'), /in US dollars/);
  assert.match(h, /<svg class="bkSpark up"[^>]*aria-hidden="true">/);
  assert.match(h, /title="If you had bought this mix then and held it, compared with just keeping the token you paid with\. Past moves, not a promise\."/);
  const d = P.html([{ to: UP, pct: '100' }], NOW, () => step(1, 0.9, 3));
  assert.match(d, /<b class="down">−10\.0%<\/b>/);
  for (const x of [h, d]) assert.doesNotMatch(x, /\bAPR\b|APY|per year|a year|yearly/i);
});

test('the browser loads the histories only on the Baskets page, from the stats branch, and uses Spanish labels there', async () => {
  const asked = [];
  const fetch = async u => { asked.push(u); return { ok: true, json: async () => ({ updated: new Date().toISOString(), rows: [[1, 1, '1', '1']] }) }; };
  const p = load({ fetch });
  await p.load();
  assert.strictEqual(asked.length, new Set(Object.values(P.PAIRS).map(x => x.pair)).size);
  for (const u of asked) assert.match(u, /^https:\/\/raw\.githubusercontent\.com\/bawcejawn\/A-Few-Pools\/stats\/market-1[1-9A-HJ-NP-Za-km-z]{25,34}\.json\?m=\d+$/);
  const es = load({ AFP_t: s => ({ '7 days': '7 días', '30 days': '30 días', 'vs holding': 'frente a solo tener' }[s] || s) });
  assert.match(es.html([{ to: VHP, pct: '100' }], NOW, () => step(1, 1, 3)), /7 días .* 30 días .* frente a solo tener KOIN/);
  const ES = (() => { const w = {}; vm.runInNewContext(src('js/i18n-es.js'), { window: w }); return w.AFP_I18N.es; })();
  for (const k of ['7 days', '30 days', 'vs holding', 'in US dollars', 'Compare with', 'Compare in US dollars', 'Best last 30 days',
    'If you had bought this mix then and held it, compared with just keeping the token you paid with. Past moves, not a promise.',
    'If you had bought this mix then and held it, measured in US dollars (vUSDT and vUSDC count as $1). Past moves, not a promise.']) assert.ok(ES.text[k], 'Spanish line for ' + k);
  assert.match(src('js/basket-perf.js'), /g\.AFP_VIEW === 'baskets'/);
});

test('the 30-minute job covers every pool the page reads (same job, no new workflow), and keeps a quiet pool\'s last price', async () => {
  const m = await import(path.join(ROOT, 'scripts/market-history.mjs'));
  for (const { pair } of Object.values(P.PAIRS)) assert.ok(m.PAIRS.includes(pair), pair + ' missing from scripts/market-history.mjs');
  assert.strictEqual(m.PAIRS[0], '1E8AjPZxKLJGFouXtNNkPcYxAgsTh4AUTN', 'the pools chart pool stays first');
  assert.deepStrictEqual(m.trim([[100, 1], [50, 0], [200, 2]], 120), [[100, 1], [200, 2]]);
  assert.deepStrictEqual(m.trim([[300, 5], [200, 4]], 120), [[200, 4], [300, 5]]);
  const wf = src('.github/workflows/market-history.yml');
  assert.match(wf, /cron: '7,37 \* \* \* \*'/, 'same schedule as before');
  assert.doesNotMatch(wf, /PAIRS/, 'the pool list lives in the script');
  assert.doesNotMatch(fs.readdirSync(path.join(ROOT, '.github/workflows')).join(' '), /basket/i, 'no new workflow for this');
});

test('the Baskets cards show the line (Baskets page only), and "Best last 30 days" sorts by it', () => {
  const rb = src('js/rebalance.js');
  assert.match(rb, /const perfLine = b => \(SHOP && window\.AFPBasketPerf \? window\.AFPBasketPerf\.html\(b\.rows\) : ''\);/);
  assert.match(rb, /\$\{perfLine\(b\)\}<small class="bkBuy">/);
  assert.match(rb, /best30: \(a, b\) => perf30\(b\) - perf30\(a\)/);
  const idx = src('index.html');
  assert.ok(idx.indexOf('js/basket-perf.js?v=') > 0 && idx.indexOf('js/basket-perf.js?v=') < idx.indexOf('js/rebalance.js?v='));
  assert.match(src('css/views.css'), /\.rbBaskets \.bkPerf\{/);
});
