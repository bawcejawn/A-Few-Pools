'use strict';
// Audit Bot red-team (WEB ATTACKER) test, A Few Pools commit c8f4ead.
// Attack: pages without a Content Security Policy. vhp.html (Kondor connect + KOIN->VHP swaps signed by the user,
// loads Google Fonts CSS and external data) and holders.html (renders KoinDX API data and stats-branch JSON with
// innerHTML, e.g. DATA.holderCount.toLocaleString() unescaped at holders.html:244) have no CSP meta at all, and
// both run large inline scripts. Any markup that slips through (a stats-branch or API value, a future template
// bug) runs as script with full access to the wallet flow, and nothing limits where the page connects.
// tests/eth/csp-check.cjs silently skips pages with no CSP (`if (!csp) continue;`), so CI does not notice.
// Asserts the SAFE behaviour: every page (except the pools.html redirect stub) carries a CSP whose script-src has
// no 'unsafe-inline', no wildcard/https: source, plus object-src 'none' and base-uri. FAILS on the current code.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..', '..');
const pages = fs.readdirSync(ROOT).filter(f => f.endsWith('.html') && f !== 'pools.html');

for (const f of pages) {
  test(`attack: ${f} must have a strict Content Security Policy`, () => {
    const html = fs.readFileSync(path.join(ROOT, f), 'utf8');
    const csp = (html.match(/http-equiv="Content-Security-Policy"\s+content="([^"]*)"/i) || [])[1];
    assert.ok(csp, `ATTACK SURFACE (no CSP): ${f} has no Content-Security-Policy, so injected markup can run script on a wallet-connected page`);
    const script = ((csp.match(/script-src ([^;]*)/) || [])[1] || (csp.match(/default-src ([^;]*)/) || [])[1] || '').trim();
    assert.ok(script && !/'unsafe-inline'|\*|(^|\s)https?:(\s|$)|data:/.test(script), `ATTACK SURFACE (weak script-src): ${f} script-src is "${script}"`);
    assert.match(csp, /object-src 'none'/, `${f}: CSP lacks object-src 'none'`);
    assert.match(csp, /base-uri /, `${f}: CSP lacks base-uri`);
  });
}
