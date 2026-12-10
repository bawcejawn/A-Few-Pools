// KoinCity stakes, Explorer and This week moved to Koinos Tools (soon "ManaWorks"), Carl 2026-12-07.
// Old links keep working: each old page forwards to the same tool there (with the address a shared link named),
// nothing here still loads the moved code, and the menus and phone app point there once.
// Holders came back on 2026-12-09 (Carl: the A Few Pools page "was excellent"), with its 3-hourly job (his choice):
// tests/site/holders-any-token.test.js covers it.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const ROOT = path.join(__dirname, '..', '..');
const src = f => fs.readFileSync(path.join(ROOT, f), 'utf8');
const M = require('../../js/to-manaworks.js');
const BASE = 'https://bawcejawn.github.io/Koinos-Tools/';
const TOKEN = '12Y5vW6gk8GceH53YfRkRre2Rrcsgw7Naq';
const WALLET = '1AWBxxL4wDKzvmbrsQYTPfvFPMymTcn1GR';

test('each old page goes to the same tool on Koinos Tools', () => {
  assert.strictEqual(M.MANAWORKS, BASE);
  assert.strictEqual(M.target('koincity.html', ''), BASE + 'koincity-stakes/');
  assert.strictEqual(M.target('holders.html', '?token=' + TOKEN), BASE, 'holders.html no longer forwards');
  assert.strictEqual(M.target('explorer.html', '?a=' + WALLET), BASE + 'wallet-history/?address=' + WALLET);
  assert.strictEqual(M.target('market.html', '?x=1'), BASE + 'this-week/');
  assert.strictEqual(M.target('nope.html', ''), BASE);
});

test('only a checked Koinos address is carried over; anything else in the link is dropped', () => {
  for (const bad of ['javascript:alert(1)', '"><script>', `${TOKEN}&evil=1`, 'https://evil.example/', '0x' + 'a'.repeat(40), '']) {
    assert.strictEqual(M.target('explorer.html', '?a=' + encodeURIComponent(bad)), BASE + 'wallet-history/', bad);
  }
  assert.strictEqual(M.target('explorer.html', `?a=${WALLET}&node=https://evil.example`), BASE + 'wallet-history/?address=' + WALLET, 'a node from the link is not passed on');
});

test('in the browser the old page forwards at once, with or without ".html"', () => {
  for (const [p, want] of [['/koincity.html', BASE + 'koincity-stakes/'], ['/koincity', BASE + 'koincity-stakes/'], ['/explorer.html', BASE + 'wallet-history/'], ['/holders.html', null], ['/index.html', null]]) {
    let to = null;
    const ctx = { URL, URLSearchParams, document: {}, location: { pathname: p, search: '?token=' + TOKEN, replace: u => { to = u; } } };
    ctx.window = ctx; vm.createContext(ctx);
    vm.runInContext(src('js/to-manaworks.js'), ctx);
    assert.strictEqual(to, want, p);
  }
});

test('the three old pages are tiny forwarding pages with a no-script fallback to the same address', () => {
  for (const [page, [dir]] of Object.entries(M.MOVED)) {
    const h = src(page), url = BASE + dir;
    assert.match(h, /<script src="js\/to-manaworks\.js\?v=\d+"><\/script>/, page);
    assert.ok(h.includes(`content="2; url=${url}"`), page + ' refresh');
    assert.ok(h.includes(`<a href="${url}">`), page + ' link');
    assert.ok(h.includes(`<link rel="canonical" href="${url}">`), page + ' canonical');
    assert.match(h, /<meta name="robots" content="noindex">/, page);
    assert.match(h, /script-src 'self'/, page);
    assert.ok(h.length < 1200, page + ' stays a forwarding page');
    assert.ok(!src('sitemap.xml').includes(page), page + ' left the sitemap');
  }
});

test('nothing here still loads or ships the moved code', () => {
  for (const f of ['js/explorer.js', 'js/koincity.js', 'js/koincityabi.js', 'js/to-koincity.js', 'js/market-note.js', 'scripts/koinos-week.mjs']) {
    assert.ok(!fs.existsSync(path.join(ROOT, f)), f + ' removed');
  }
  const html = fs.readdirSync(ROOT).filter(f => f.endsWith('.html')).map(f => [f, src(f)]);
  for (const [f, h] of html) assert.doesNotMatch(h, /js\/(explorer|koincity|koincityabi|to-koincity|market-note)\.js/, f);
  assert.doesNotMatch(src('index.html'), /id="koincity"/);
  assert.doesNotMatch(src('sw.js'), /koincity/);
  assert.doesNotMatch(src('scripts/pool-stats.mjs'), /koinos-week/);
});

test('menus and the phone app: the moved pages are gone, one "More Koinos tools" link takes their place', () => {
  for (const f of ['js/site-nav.js', 'js/app.js']) {
    const s = src(f);
    for (const p of ['market.html', 'explorer.html', 'koincity.html']) assert.ok(!s.includes(`'${p}'`), `${f}: ${p}`);
    assert.strictEqual(s.split(`['${BASE}', 'More Koinos tools', `).length, 2, f + ' links there once');
  }
  assert.doesNotMatch(src('js/views.js'), /'koincity' \? 'koincity'/);
  assert.match(src('js/views.js'), /q\.get\('view'\) === 'koincity'\) \{ location\.replace\('koincity\.html'\); return; \}/, 'an old ?view=koincity link still lands there');
});

test('data jobs: only the holders job came back (Carl 2026-12-09); no other workflow was added', () => {
  const wf = fs.readdirSync(path.join(ROOT, '.github', 'workflows')).sort();
  // contract-fingerprints.yml is the audit AB-066 build gate (pull requests and main only, no timer); see ci-contract-builds.test.js.
  assert.deepStrictEqual(wf, ['bot-paper.yml', 'ci.yml', 'contract-fingerprints.yml', 'kit-watch.yml', 'market-history.yml', 'pool-stats.yml', 'token-holders.yml', 'vhp-alert.yml']);
  assert.doesNotMatch(src('.github/workflows/contract-fingerprints.yml'), /schedule:|cron/, 'the build gate never runs on a timer');
  assert.match(src('.github/workflows/token-holders.yml'), /cron: '23 \*\/3 \* \* \*'/, 'every 3 hours, as before the move');
  assert.match(src('.github/workflows/kit-watch.yml'), /"Token holders"/, 'the weekly watch checks it again');
});

test('every stats file the site reads still has a job that writes it', () => {
  const read = new Set();
  for (const f of [...fs.readdirSync(path.join(ROOT, 'js')).map(f => 'js/' + f), ...fs.readdirSync(ROOT).filter(f => f.endsWith('.html'))]) {
    if (!/\.(js|html)$/.test(f)) continue;
    for (const m of src(f).matchAll(/data\.afewpools\.com\/stats\/([\w.-]+?\.jsonl?)\b/g)) read.add(m[1]);
  }
  const writers = fs.readdirSync(path.join(ROOT, 'scripts')).filter(f => f.endsWith('.mjs')).map(f => src('scripts/' + f)).join('\n');
  assert.ok(read.size >= 2, 'harness: found ' + [...read].join(','));
  for (const f of read) assert.ok(writers.includes(`'${f}'`), `${f} is read by the site but no script writes it`);
});

test('the bot page links straight to Wallet history, not the old Explorer', () => {
  for (const f of ['js/dashboard.js', 'bot.html']) assert.doesNotMatch(src(f), /explorer\.html|in Explorer|the Explorer/, f);
  assert.match(src('js/dashboard.js'), /Koinos-Tools\/wallet-history\/\?address=' \+ encodeURIComponent\(botAddr\)/);
});

test('order books on Best route: a hostile market name from the chain stays text', async () => {
  const els = {}; const el = id => (els[id] ||= { id, innerHTML: '', textContent: '' });
  const row = { pair: '<img src=x onerror=alert(1)>/KOIN', fair: 1, bestAsk: { price: 1.01, diffPct: 1, sizeUsd: 30 }, bestBid: null, usable: true, usableUsd: 30 };
  const ctx = {
    console, Math, Number, String, Promise,
    document: { getElementById: id => (id === 'obSum' || id === 'obRows' ? el(id) : null) },
    fetch: async () => { throw new Error('offline'); },
    window: {},
  };
  ctx.window.KoinPrice = { KOIN: 'K', read: async () => ({}) };
  ctx.window.OrderbookWatch = { rpc: async () => ({}), refsFrom: () => ({ K: 1 }), read: async () => ({ markets: [], books: [] }), assess: () => ({ markets: 1, priced: 1, withOrders: 1, usable: 1, failed: 0, rows: [row] }) };
  vm.createContext(ctx);
  vm.runInContext(src('js/orderbook-page.js'), ctx);
  for (let i = 0; i < 40 && !el('obRows').innerHTML; i++) await new Promise(r => setTimeout(r, 5));
  assert.match(el('obRows').innerHTML, /&lt;img src=x onerror=alert\(1\)&gt;\/KOIN/);
  assert.doesNotMatch(el('obRows').innerHTML, /<img/);
});

test('the roadmap no longer lists the move as planned (it is done)', () => {
  assert.doesNotMatch(src('index.html'), /data-item="koinos-tools-move"/);
  assert.match(src('index.html'), /<b>Moved to Koinos Tools:<\/b>/);
});
