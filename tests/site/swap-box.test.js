'use strict';
// Swap box for other sites (embed.html + js/embed.js, code page swap-box.html + js/swap-box.js).
// Carl's rules (2026-12-04): the box works with every wallet because signing happens on afewpools.com, never inside
// the partner's frame; and nobody can use it to swap into honeypots or scam tokens (official tokens only).
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const ROOT = path.join(__dirname, '..', '..');
const src = f => fs.readFileSync(path.join(ROOT, f), 'utf8');

function load() {
  const ctx = { console, URL, URLSearchParams, setTimeout, clearTimeout };
  ctx.globalThis = ctx; ctx.window = ctx;
  vm.createContext(ctx);
  vm.runInContext(src('js/official-tokens.js'), ctx, { filename: 'official-tokens.js' });
  vm.runInContext(src('js/embed.js'), ctx, { filename: 'embed.js' });
  return { E: ctx.AFPEmbed, T: ctx.OFFICIAL_TOKENS };
}
const { E, T } = load();
const id = sym => T.koinos.find(t => t.sym === sym).id;
const SCAM = '1BeCbvn7ggmLyZpNXUQzCJAjTH3HYRiLKy'; // any address that is not on the official list

test('only official tokens can be chosen; anything else falls back to the default pair', () => {
  assert.equal(E.findToken('koin').id, id('KOIN'));
  assert.equal(E.findToken(id('vETH')).sym, 'vETH');
  assert.equal(E.findToken(SCAM), null);
  assert.equal(E.findToken('<script>'), null);
  const p = E.parse(`?from=${SCAM}&to=${SCAM}&amount=5`);
  assert.equal(p.from.sym, 'KOIN');
  assert.equal(p.to.sym, 'vUSDT');
  const q = E.parse('?from=vusdc&to=vETH&amount=12.5&theme=light');
  assert.deepEqual([q.from.sym, q.to.sym, q.amount, q.theme], ['vUSDC', 'vETH', '12.5', 'light']);
  const same = E.parse('?from=vUSDT&to=vUSDT');
  assert.notEqual(same.from.id, same.to.id);
});

test('amounts must be plain positive numbers', () => {
  for (const bad of ['', '0', '-1', '1e9', 'abc', '1.123456789', 'Infinity', '1,5']) assert.equal(E.cleanAmount(bad), '', bad);
  assert.equal(E.cleanAmount('007.5'), '7.5');
  assert.equal(E.cleanAmount(' 3 '), '3');
});

test('the Swap button always opens afewpools.com with token addresses, never a partner-chosen site or token', () => {
  const u = new URL(E.swapUrl(E.findToken('KOIN'), E.findToken('vUSDT'), '10'));
  assert.equal(u.origin, 'https://afewpools.com');
  assert.equal(u.searchParams.get('from'), id('KOIN'));
  assert.equal(u.searchParams.get('to'), id('vUSDT'));
  assert.equal(u.searchParams.get('amount'), '10');
  assert.equal(u.hash, '#trade');
  assert.equal(new URL(E.swapUrl(E.findToken('KOIN'), E.findToken('UP'), 'x')).searchParams.get('amount'), null);
  // the box links out in a new tab and has no wallet code at all
  const html = src('embed.html');
  assert.match(html, /id="ebGo"[^>]*target="_blank" rel="noopener"/);
  const scripts = [...html.matchAll(/<script src="([^"?]+)/g)].map(m => m[1]);
  assert.deepEqual(scripts, ['js/official-tokens.js', 'js/koinprice.js', 'js/embed.js']);
  assert.doesNotMatch(src('js/embed.js'), /kondor|walletconnect|signTransaction|submit_transaction|TermsGate/i);
});

test('the estimate uses the KOIN price median and says nothing when a price is missing or thin', () => {
  const kp = { price: 0.2, ethUsd: 3000, thin: false };
  assert.equal(E.estimate('10', E.findToken('KOIN'), E.findToken('vUSDT'), kp), 2);
  assert.equal(E.estimate('100', E.findToken('vUSDC'), E.findToken('KOIN'), kp), 500);
  assert.equal(E.estimate('1', E.findToken('vETH'), E.findToken('vUSDT'), kp), 3000);
  assert.equal(E.estimate('5', E.findToken('vUSDT'), E.findToken('vUSDC'), null), 5);
  assert.equal(E.estimate('1', E.findToken('KOIN'), E.findToken('UP'), kp), null);
  assert.equal(E.estimate('1', E.findToken('VHP'), E.findToken('KOIN'), kp), null);
  assert.equal(E.estimate('1', E.findToken('KOIN'), E.findToken('vUSDT'), { ...kp, thin: true }), null);
  assert.equal(E.estimate('1', E.findToken('KOIN'), E.findToken('vUSDT'), false), null);
});

// Carl 2026-12-05: 1000 UP -> RLE showed no price at all (screenshot from X on Android). UP, RLE, VHP and KOINDX have
// only KOIN pools, so the box now prices them through KOIN (kp.rates from KoinPrice.koinRates()).
test('tokens with only a KOIN pool get an estimate through KOIN; tiny pools and a thin KOIN price give none', () => {
  const rates = {
    [id('UP')]: { koin: 2, koinSide: 10000 },       // 1 UP = 2 KOIN, pool holds 10,000 KOIN ($4,000 both sides)
    [id('RLE')]: { koin: 0.01, koinSide: 5000 },    // 1 RLE = 0.01 KOIN
    [id('KOINDX')]: { koin: 1, koinSide: 100 },     // pool holds $40 both sides: too small to trust
  };
  const kp = { price: 0.2, ethUsd: 3000, thin: false, rates };
  assert.equal(E.estimate('1000', E.findToken('UP'), E.findToken('RLE'), kp), 200000);
  assert.equal(E.estimate('10', E.findToken('UP'), E.findToken('vUSDT'), kp), 4);
  assert.equal(E.estimate('10', E.findToken('KOIN'), E.findToken('UP'), kp), 5);
  assert.equal(E.estimate('1', E.findToken('KOINDX'), E.findToken('KOIN'), kp), null);
  assert.equal(E.estimate('1', E.findToken('VHP'), E.findToken('KOIN'), kp), null); // no VHP rate read
  assert.equal(E.estimate('1000', E.findToken('UP'), E.findToken('RLE'), { ...kp, thin: true }), null);
  assert.equal(E.estimate('1000', E.findToken('UP'), E.findToken('RLE'), { ...kp, price: 0 }), null);
});

test('partner code is one iframe pointing at afewpools.com/embed.html, with symbols escaped for HTML', () => {
  const c = E.embedCode({ from: 'KOIN', to: 'vUSDT', amount: '25', theme: 'light' });
  assert.match(c, /^<iframe src="https:\/\/afewpools\.com\/embed\.html\?from=KOIN&amp;to=vUSDT&amp;amount=25&amp;theme=light" /);
  assert.match(c, /<\/iframe>$/);
  const d = E.embedCode({ from: SCAM, to: '"><script>', amount: '-1' });
  assert.equal(d, '<iframe src="https://afewpools.com/embed.html" title="Swap on A Few Pools" width="360" height="420" style="border:0;max-width:100%" loading="lazy"></iframe>');
});

test('node reads fail over on a node failure but not on a chain error', async () => {
  const calls = [];
  const ok = { ok: true, json: async () => ({ result: { result: 'AA' } }) };
  const r = await E.rpc('chain.read_contract', {}, async (u) => { calls.push(u); if (calls.length === 1) throw new Error('down'); return ok; });
  assert.deepEqual(r, { result: 'AA' });
  assert.deepEqual(calls, E.NODES);
  let n = 0;
  await assert.rejects(E.rpc('x', {}, async () => { n++; return { ok: true, json: async () => ({ error: { message: 'refused' } }) }; }), /refused/);
  assert.equal(n, 1);
});

test('pages: the box can call only the Koinos nodes; the code page is linked from the menu, footer and sitemap', () => {
  const csp = src('embed.html').match(/Content-Security-Policy" content="([^"]+)"/)[1];
  assert.match(csp, /connect-src https:\/\/api\.koinos\.io https:\/\/api\.koinosblocks\.com;/);
  assert.match(csp, /script-src 'self';/);
  assert.match(src('js/app.js'), /\['swap-box\.html', 'Swap box for your site'/);
  assert.match(src('js/site-nav.js'), /href="swap-box\.html"/);
  assert.ok(src('sitemap.xml').includes('https://afewpools.com/swap-box.html'));
  assert.ok(!src('sitemap.xml').includes('embed.html'));
  for (const s of ['js/embed.js', 'js/swap-box.js']) assert.ok(src('swap-box.html').includes(`src="${s}?v=`), s);
});

// Carl 2026-12-05: "a link that's the same I can share on social media, that links to specific pools".
test('share link: afewpools.com/swap.html with official symbols only; junk is dropped', () => {
  assert.equal(E.shareUrl({ from: 'koin', to: 'up', amount: '10' }), 'https://afewpools.com/swap.html?from=KOIN&to=UP&amount=10');
  assert.equal(E.shareUrl({ from: id('KOIN'), to: id('RLE') }), 'https://afewpools.com/swap.html?from=KOIN&to=RLE');
  assert.equal(E.shareUrl({ from: SCAM, to: '"><script>', amount: '-1' }), 'https://afewpools.com/swap.html');
  assert.equal(E.shareUrl({ from: 'KOIN', to: 'KOIN' }), 'https://afewpools.com/swap.html?from=KOIN');
  // what the link opens: the same pair the box parses
  const p = E.parse(new URL(E.shareUrl({ from: 'KOIN', to: 'UP', amount: '10' })).search);
  assert.deepEqual([p.from.sym, p.to.sym, p.amount], ['KOIN', 'UP', '10']);
});

test('share page: the box as a page, no wallet code, Koinos nodes only, a social preview, in the sitemap', () => {
  const html = src('swap.html');
  const scripts = [...html.matchAll(/<script src="([^"?]+)/g)].map(m => m[1]);
  assert.deepEqual(scripts, ['js/official-tokens.js', 'js/koinprice.js', 'js/embed.js', 'js/swap-share.js']);
  for (const s of scripts) assert.doesNotMatch(src(s), /kondor|walletconnect|signTransaction|submit_transaction/i, s);
  const csp = html.match(/Content-Security-Policy" content="([^"]+)"/)[1];
  assert.match(csp, /connect-src https:\/\/api\.koinos\.io https:\/\/api\.koinosblocks\.com;/);
  assert.match(csp, /script-src 'self';/);
  for (const m of ['og:title', 'og:description', 'og:image', 'twitter:card']) assert.ok(html.includes(m), m);
  assert.match(html, /<meta property="og:image" content="https:\/\/afewpools\.com\/img\/social-card\.png">/);
  assert.ok(src('sitemap.xml').includes('https://afewpools.com/swap.html'));
  assert.match(src('js/swap-box.js'), /E\.shareUrl\(opts\)/);
});
