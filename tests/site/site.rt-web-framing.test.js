'use strict';
// Audit Bot red-team (WEB ATTACKER) test, A Few Pools commit 89c4f22.
// Attack: clickjacking the Terms gate and the trade buttons. afewpools.com is a GitHub Pages site: it cannot send
// X-Frame-Options or a CSP frame-ancestors header, and browsers ignore frame-ancestors in a <meta> CSP (every page
// sets its CSP only by <meta>). No script checks whether the page is framed (no top/self/frameElement check in
// js/*.js). So evil.example can load https://afewpools.com/?connect=kondor or ./?from=koin&to=<official>&amount=N
// in an invisible iframe and lay its own UI over it ("claim your airdrop": tick here, click here, click here).
// The victim's clicks tick "I agree", press "Agree and continue" (terms-gate.js:52-53), press Swap and the review
// modal's "Confirm in Kondor". The Terms agreement is then recorded in localStorage as given (terms-gate.js:47),
// so later transactions no longer ask (terms-gate.js:66). The wallet's own popup is still a separate window, so
// the last step still needs the victim, but consent to the Terms and the trade intent are obtained by UI redress.
// Asserts the SAFE behaviour: when the page runs inside a frame, the Terms gate refuses (no dialog, resolves false),
// or a script loaded on every wallet page detects framing. Fails if the attack works.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const ROOT = path.join(__dirname, '..', '..');

function framedGate() {
  const store = new Map();
  let shown = 0;
  const node = () => ({ setAttribute() {}, querySelector: () => ({ addEventListener() {}, focus() {}, checked: false }), remove() {}, set innerHTML(v) {}, style: {} });
  const ctx = {
    console, setTimeout, clearTimeout,
    localStorage: { getItem: k => (store.has(k) ? store.get(k) : null), setItem: (k, v) => store.set(k, String(v)), removeItem: k => store.delete(k) },
    document: { getElementById: () => null, createElement: node, head: { appendChild() {} }, body: { appendChild() { shown++; } }, addEventListener() {}, removeEventListener() {} },
  };
  ctx.window = ctx; ctx.self = ctx;
  ctx.top = { location: { get href() { throw new Error('cross-origin'); } } }; // framed by another site
  ctx.parent = ctx.top;
  ctx.frameElement = null; // cross-origin parent: frameElement is null, top !== self
  ctx.location = { href: 'https://afewpools.com/?connect=kondor', hostname: 'afewpools.com', origin: 'https://afewpools.com', search: '?connect=kondor', hash: '' };
  vm.createContext(ctx);
  vm.runInContext(fs.readFileSync(path.join(ROOT, 'js', 'terms-gate.js'), 'utf8'), ctx, { filename: 'terms-gate.js' });
  return { G: ctx.TermsGate, shown: () => shown };
}

test('attack: a framed afewpools.com must not show the Terms gate / accept clicks (clickjacking)', async () => {
  const g = framedGate();
  const r = await Promise.race([g.G.connect(), new Promise(res => setTimeout(() => res('pending'), 100))]);
  const gateRefuses = r === false && g.shown() === 0;

  // alternative fix: a frame check in a script every wallet page loads (app.js / site-nav.js / terms-gate.js)
  const FRAME_CHECK = /\b(window\.)?top\s*!==?\s*(window\.)?self\b|\b(window\.)?self\s*!==?\s*(window\.)?top\b|\bframeElement\b|\btop\s*!==?\s*window\b|\bwindow\s*!==?\s*(window\.)?top\b/;
  const pages = ['index.html', 'vhp.html', 'bot.html'];
  const busted = pages.every(p => {
    const html = fs.readFileSync(path.join(ROOT, p), 'utf8');
    const scripts = [...html.matchAll(/<script src="(js\/[^"?]+)/g)].map(m => m[1]);
    return scripts.some(s => FRAME_CHECK.test(fs.readFileSync(path.join(ROOT, s), 'utf8')));
  });
  assert.ok(gateRefuses || busted,
    `ATTACK SURFACE (clickjacking): inside a cross-origin frame the Terms dialog was shown (${g.shown()}x, result: ${r}) and no page script detects framing; GitHub Pages cannot send frame-ancestors/X-Frame-Options and <meta> CSP frame-ancestors is ignored`);
});
