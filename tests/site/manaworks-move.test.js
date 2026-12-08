// KoinCity stakes, Holders, Explorer and This week moved to Koinos Tools (soon "ManaWorks"), Carl 2026-12-07.
// Old links keep working: each old page forwards to the same tool there (with the token or address a shared link
// named), nothing here still loads the moved code, the menus and phone app point there once, and the 3-hourly
// holders job is gone (fewer GitHub runs, none added).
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
  assert.strictEqual(M.target('holders.html', '?token=' + TOKEN), BASE + 'token-holders/?token=' + TOKEN);
  assert.strictEqual(M.target('explorer.html', '?a=' + WALLET), BASE + 'wallet-history/?address=' + WALLET);
  assert.strictEqual(M.target('market.html', '?x=1'), BASE + 'this-week/');
  assert.strictEqual(M.target('nope.html', ''), BASE);
});

test('only a checked Koinos address is carried over; anything else in the link is dropped', () => {
  for (const bad of ['javascript:alert(1)', '"><script>', `${TOKEN}&evil=1`, 'https://evil.example/', '0x' + 'a'.repeat(40), '']) {
    assert.strictEqual(M.target('holders.html', '?token=' + encodeURIComponent(bad)), BASE + 'token-holders/', bad);
    assert.strictEqual(M.target('explorer.html', '?a=' + encodeURIComponent(bad)), BASE + 'wallet-history/', bad);
  }
  assert.strictEqual(M.target('holders.html', `?token=${TOKEN}&node=https://evil.example`), BASE + 'token-holders/?token=' + TOKEN, 'a node from the link is not passed on');
});

test('in the browser the old page forwards at once, with or without ".html"', () => {
  for (const [p, want] of [['/holders.html', BASE + 'token-holders/?token=' + TOKEN], ['/holders', BASE + 'token-holders/?token=' + TOKEN], ['/explorer.html', BASE + 'wallet-history/'], ['/index.html', null]]) {
    let to = null;
    const ctx = { URL, URLSearchParams, document: {}, location: { pathname: p, search: '?token=' + TOKEN, replace: u => { to = u; } } };
    ctx.window = ctx; vm.createContext(ctx);
    vm.runInContext(src('js/to-manaworks.js'), ctx);
    assert.strictEqual(to, want, p);
  }
});

test('the four old pages are tiny forwarding pages with a no-script fallback to the same address', () => {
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
  for (const f of ['js/explorer.js', 'js/holders.js', 'js/holders-live.js', 'js/koincity.js', 'js/koincityabi.js', 'js/to-koincity.js', 'js/market-note.js', 'scripts/koinos-week.mjs', 'scripts/token-holders.mjs']) {
    assert.ok(!fs.existsSync(path.join(ROOT, f)), f + ' removed');
  }
  const html = fs.readdirSync(ROOT).filter(f => f.endsWith('.html')).map(f => [f, src(f)]);
  for (const [f, h] of html) assert.doesNotMatch(h, /js\/(explorer|holders|holders-live|koincity|koincityabi|to-koincity|market-note)\.js/, f);
  assert.doesNotMatch(src('index.html'), /id="koincity"/);
  assert.doesNotMatch(src('sw.js'), /koincity/);
  assert.doesNotMatch(src('scripts/pool-stats.mjs'), /koinos-week/);
});

test('menus and the phone app: the moved pages are gone, one "More Koinos tools" link takes their place', () => {
  for (const f of ['js/site-nav.js', 'js/app.js']) {
    const s = src(f);
    for (const p of ['market.html', 'holders.html', 'explorer.html', 'koincity.html']) assert.ok(!s.includes(`'${p}'`), `${f}: ${p}`);
    assert.strictEqual(s.split(`['${BASE}', 'More Koinos tools', `).length, 2, f + ' links there once');
  }
  assert.doesNotMatch(src('js/views.js'), /'koincity' \? 'koincity'/);
  assert.match(src('js/views.js'), /q\.get\('view'\) === 'koincity'\) \{ location\.replace\('koincity\.html'\); return; \}/, 'an old ?view=koincity link still lands there');
});

test('data jobs: the holders job is gone and no workflow was added', () => {
  const wf = fs.readdirSync(path.join(ROOT, '.github', 'workflows')).sort();
  assert.deepStrictEqual(wf, ['bot-paper.yml', 'ci.yml', 'kit-watch.yml', 'market-history.yml', 'pool-stats.yml', 'vhp-alert.yml']);
  assert.doesNotMatch(src('.github/workflows/kit-watch.yml'), /"Token holders"/);
});

test('every stats file the site reads still has a job that writes it', () => {
  const read = new Set();
  for (const f of [...fs.readdirSync(path.join(ROOT, 'js')).map(f => 'js/' + f), ...fs.readdirSync(ROOT).filter(f => f.endsWith('.html'))]) {
    if (!/\.(js|html)$/.test(f)) continue;
    for (const m of src(f).matchAll(/A-Few-Pools\/stats\/([\w.-]+?\.jsonl?)\b/g)) read.add(m[1]);
  }
  const writers = fs.readdirSync(path.join(ROOT, 'scripts')).filter(f => f.endsWith('.mjs')).map(f => src('scripts/' + f)).join('\n');
  assert.ok(read.size >= 2, 'harness: found ' + [...read].join(','));
  for (const f of read) assert.ok(writers.includes(`'${f}'`), `${f} is read by the site but no script writes it`);
});

test('the Tokens page lists pool tokens from the daily pool-stats job', async () => {
  assert.match(src('js/tokens-page.js'), /stats\/pool-tokens\.json/);
  assert.match(src('scripts/pool-stats.mjs'), /'pool-tokens\.json'/);
  const { poolTokens } = await import(require('url').pathToFileURL(path.join(ROOT, 'scripts', 'pool-summary.mjs')).href);
  const KOIN = '19GYjDBVXU7keLbYvMLazsGQn3GTWHjHkK', NEW = '1N8iYrYEJdCVK1rhbqv3qZUzHcpoeKmFnj', MUTE = '12VoHz41a4HtfiyhTWbg9RXqGMRbYk6pXh';
  const sym = s => ({ result: Buffer.from([0x0a, Buffer.byteLength(s), ...Buffer.from(s)]).toString('base64url') });
  const calls = [];
  const read = async (m, p) => { calls.push([m, p.contract_id]); if (p.contract_id === NEW) return sym('NEW\u0007<b>' + 'x'.repeat(30)); throw new Error('no'); };
  const out = await poolTokens([{ a: KOIN, b: NEW }, { a: KOIN, b: MUTE }, { a: 'junk', b: NEW }], new Map([[KOIN, 'KOIN']]), read);
  assert.deepStrictEqual(out, [{ token: KOIN, symbol: 'KOIN' }, { token: NEW, symbol: 'NEW<b>xxxxxxxxxx' }, { token: MUTE, symbol: '?' }]);
  assert.deepStrictEqual(calls.map(c => c[0]), ['chain.read_contract', 'chain.read_contract'], 'only read calls, never for a listed token');
  assert.match(src('js/tokens-page.js'), /esc\(x\.symbol\)/, 'the page escapes the symbol');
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
