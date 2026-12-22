'use strict';
// Share button on the Pools page swap box (Roadmap item "Share button on the swap box", Carl's pick 2026-12-05).
// Rules: the link opens swap.html with official tokens only (never a strange token), never carries a wallet address,
// and the post-swap panel only opens for the swap the visitor started from this box once it went through.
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
  for (const f of ['js/official-tokens.js', 'js/embed.js', 'js/swap-share-box.js']) vm.runInContext(src(f), ctx, { filename: f });
  return ctx.AFPSwapShare;
}
const S = load();
const SCAM = '1BeCbvn7ggmLyZpNXUQzCJAjTH3HYRiLKy';

test('only official tokens can be shared, and the link is the swap.html share link with symbols', () => {
  assert.equal(S.pick('KOIN', SCAM, '5'), null);
  assert.equal(S.pick('FAKE', 'vUSDT', '5'), null);
  assert.equal(S.pick('KOIN', 'KOIN', '5'), null);
  const p = S.pick('KOIN', 'vUSDT', '10');
  const u = new URL(S.link(p));
  assert.equal(u.origin + u.pathname, 'https://afewpools.com/swap.html');
  assert.deepEqual([...u.searchParams.keys()], ['from', 'to', 'amount']);
  assert.deepEqual([u.searchParams.get('from'), u.searchParams.get('to'), u.searchParams.get('amount')], ['KOIN', 'vUSDT', '10']);
  // a bad amount is left out, not passed on
  assert.equal(new URL(S.link(S.pick('KOIN', 'UP', '1e9'))).searchParams.get('amount'), null);
});

test('the post says what was swapped and nothing about the wallet', () => {
  const p = S.pick('KOIN', 'vUSDT', '10');
  assert.equal(S.message(p, true), 'I just swapped 10 KOIN for vUSDT on A Few Pools');
  assert.equal(S.message(p, false), 'Swap KOIN for vUSDT on A Few Pools');
  assert.equal(S.message(S.pick('KOIN', 'vUSDT', ''), true), 'I just swapped KOIN for vUSDT on A Few Pools');
  const x = new URL(S.xUrl(S.message(p, true), S.link(p)));
  assert.equal(x.origin, 'https://x.com');
  assert.equal(x.searchParams.get('url'), 'https://afewpools.com/swap.html?from=KOIN&to=vUSDT&amount=10');
  // the share code never reads the connected wallet or sends anything
  const code = src('js/swap-share-box.js');
  assert.doesNotMatch(code, /\.wallet\b|W\.address|kondor|walletconnect|signTransaction|\.send\(|ensureConnected/i);
});

test('the after-swap panel opens only for this swap, once it went through', () => {
  const t = 1_000_000;
  const armed = { t, from: 'KOIN', to: 'vUSDT' };
  const act = (o) => Object.assign({ t: t + 2000, label: 'Swap 10 KOIN → vUSDT', id: '0x1', status: 'confirmed' }, o);
  assert.equal(S.swapResult([act()], armed, t + 5000), 'done');
  assert.equal(S.swapResult([act({ status: 'sent (not yet confirmed)' })], armed, t + 5000), 'failed', 'the result is unknown: not announced as done');
  assert.equal(S.swapResult([act({ status: 'sent' })], armed, t + 5000), null, 'still waiting for the block');
  assert.equal(S.swapResult([act({ status: 'reverted' })], armed, t + 5000), 'failed');
  assert.equal(S.swapResult([act({ t: t - 60000 })], armed, t + 5000), null, 'an older swap does not count');
  assert.equal(S.swapResult([act({ label: 'Swap 10 KOIN → UP' })], armed, t + 5000), null, 'another pair does not count');
  assert.equal(S.swapResult([act({ label: 'Add liquidity KOIN/vUSDT' })], armed, t + 5000), null);
  assert.equal(S.swapResult([], armed, t + S.ARM_MS + 1), 'failed', 'gives up after a few minutes (cancelled in the wallet)');
  assert.equal(S.swapResult([act()], null, t + 5000), null);
  assert.equal(S.swapResult('junk', armed, t + 5000), null);
});

test('the Pools page has the button in the Koinos swap box and loads the share code after the token list', () => {
  const html = src('index.html');
  const box = html.slice(html.indexOf('<div id="swapK">'), html.indexOf('<div id="swapE"'));
  for (const id of ['sShare', 'sSharePanel', 'sShareLink', 'sShareCopy', 'sShareNative', 'sShareX', 'sShareQr']) assert.ok(box.includes(`id="${id}"`), id);
  assert.match(box, /id="sShareX" href="[^"]*" target="_blank" rel="noopener"/);
  const scripts = [...html.matchAll(/<script src="([^"?]+)/g)].map(m => m[1]);
  const at = f => scripts.indexOf(f);
  assert.ok(at('js/official-tokens.js') >= 0 && at('js/official-tokens.js') < at('js/embed.js'));
  assert.ok(at('js/embed.js') < at('js/swap-share-box.js'));
  assert.ok(at('js/swap.js') < at('js/swap-share-box.js'));
  // the QR code uses the hash-pinned copy in vendor/, loaded only when the panel opens
  assert.match(src('js/swap-share-box.js'), /'vendor\/qrcode-generator-1\.4\.4\.js'/);
});
