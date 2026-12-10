'use strict';
// Audit Bot red-team (WEB ATTACKER) test, A Few Pools commit b8b3564 (fix check, new surface since 2 Dec).
// Attacks on the iframe swap box (embed.html + js/embed.js) and the share page (swap.html + js/swap-share.js):
//  1. A hostile partner page frames embed.html and overlays its own UI (clickjacking), or frames it with a crafted
//     address (?from=<look-alike token>&to=<scam token>&amount=<huge>&theme="><script>) so the "Swap on A Few Pools"
//     button sends the victim to a pre-filled swap into a scam token or to another site.
//  2. The framed box connects a wallet / signs inside the attacker's frame (wallet popups opened from a frame).
//  3. A crafted share link (swap.html?from=..&to=..) or the partner "code" generator (swap-box.html) emits markup.
// Expected (and what the code does at b8b3564): embed.html / swap.html load no wallet code and their CSP allows no
// wallet host; only official tokens survive parsing (embed.js:16-34); the button always targets https://afewpools.com
// with token addresses (embed.js:36-44); the generated iframe code escapes everything (embed.js:70-79). The real swap
// page refuses to connect or sign when framed (terms-gate.js:65-75, covered by site.rt-web-framing.test.js).
// Asserts the SAFE behaviour; fails if any of these regress.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const ROOT = path.join(__dirname, '..', '..');
const src = f => fs.readFileSync(path.join(ROOT, f), 'utf8');

function api() {
  const ctx = { console, URL, URLSearchParams, setTimeout, clearTimeout };
  ctx.window = ctx;
  vm.createContext(ctx);
  vm.runInContext(src('js/official-tokens.js'), ctx, { filename: 'official-tokens.js' });
  delete ctx.document; // API only (embed.js stops before the browser part when there is no document)
  vm.runInContext(src('js/embed.js'), ctx, { filename: 'embed.js' });
  return { E: ctx.AFPEmbed, OT: ctx.OFFICIAL_TOKENS };
}

test('attack: embed.html and swap.html (frameable) load no wallet code and may not reach a wallet host', () => {
  for (const f of ['embed.html', 'swap.html']) {
    const html = src(f);
    const scripts = [...html.matchAll(/<script[^>]*src="([^"?]+)/g)].map(m => m[1]);
    const bad = scripts.filter(s => /kondor|koilib|walletconnect|wallet\.js|pools\.js|swap\.js|eth-swap|terms-gate/i.test(s));
    assert.deepStrictEqual(bad, [], `ATTACK SURFACE: ${f} is meant to be framed by other sites but loads wallet code: ${bad.join(', ')}`);
    const csp = (html.match(/http-equiv="Content-Security-Policy"\s+content="([^"]*)"/i) || [])[1] || '';
    const connect = ((csp.match(/connect-src ([^;]*)/) || [])[1] || '');
    assert.ok(csp && !/walletconnect|koinvault|ethereum|\*/.test(connect), `${f}: connect-src must not allow wallet hosts: "${connect}"`);
    assert.match(csp, /form-action 'none'/, `${f}: a framed page must not post forms`);
    assert.match(csp, /frame-src 'none'/, `${f}: a framed page must not frame others (wallet verify frames etc.)`);
    assert.doesNotMatch(html, /<script(?![^>]*\bsrc=)[^>]*>\s*\S/i, `${f}: inline script in a frameable page`);
  }
});

test('attack: a crafted embed address can only pre-fill official tokens and a clean amount', () => {
  const { E, OT } = api();
  const official = new Set(OT.koinos.map(t => t.id));
  const hostile = [
    '?from=1EviLTokenCodeXXXXXXXXXXXXXXXXXXXX&to=javascript:alert(1)&amount=1e9',
    '?from=K%C3%95IN&to=vUSDT%00&amount=-5',
    '?from=koin&to=KOIN&amount=10.123456789',
    '?from=%3Cimg%20src%3Dx%3E&to=__proto__&amount=Infinity',
    '?from=KOIN&from=1EviLTokenCodeXXXXXXXXXXXXXXXXXXXX&amount=00012',
  ];
  for (const q of hostile) {
    const st = E.parse(q);
    assert.ok(st.from && official.has(st.from.id), `${q}: from must be official, got ${JSON.stringify(st.from)}`);
    assert.ok(st.to && official.has(st.to.id), `${q}: to must be official, got ${JSON.stringify(st.to)}`);
    assert.notStrictEqual(st.from.id, st.to.id, `${q}: from and to must differ`);
    assert.match(st.amount, /^(|\d{1,15}(\.\d{1,8})?)$/, `${q}: amount must be a plain decimal, got "${st.amount}"`);
    assert.ok(st.theme === 'dark' || st.theme === 'light');
    const u = new URL(E.swapUrl(st.from, st.to, st.amount));
    assert.strictEqual(u.origin, 'https://afewpools.com', `${q}: the Swap button must open afewpools.com, got ${u.href}`);
    for (const k of ['from', 'to']) assert.ok(official.has(u.searchParams.get(k)), `${q}: ${k} in the swap link must be an official token address`);
  }
  // even a forged token object (not from the list) can not move the button off afewpools.com
  const u = new URL(E.swapUrl({ id: 'x"><script>' }, { id: '//evil.example' }, '1'));
  assert.strictEqual(u.origin, 'https://afewpools.com');
});

test('attack: the partner code generator and share link never emit attacker markup', () => {
  const { E } = api();
  const evil = '"><script>alert(1)</script><iframe src="https://evil.example';
  const code = E.embedCode({ from: evil, to: 'vUSDT', amount: evil, theme: evil });
  assert.strictEqual((code.match(/</g) || []).length, 2, 'exactly <iframe ...></iframe>: ' + code);
  assert.doesNotMatch(code, /script|evil\.example/i);
  assert.match(code, /^<iframe src="https:\/\/afewpools\.com\/embed\.html[^"]*" title=/);
  const share = new URL(E.shareUrl({ from: evil, to: '1EviLTokenCodeXXXXXXXXXXXXXXXXXXXX', amount: '1e9' }));
  assert.strictEqual(share.origin + share.pathname, 'https://afewpools.com/swap.html');
  assert.deepStrictEqual([...share.searchParams.keys()], [], 'nothing unofficial or malformed goes into a share link: ' + share.href);
});
