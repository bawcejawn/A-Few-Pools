// privacy.html is Terms section 15 on its own page, and licenses.html lists the third-party licences of what the site ships.
// These checks fail if either page drifts from its source, so they can never say something the Terms or the licence files don't.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');

const root = path.join(__dirname, '..', '..');
const read = (f) => fs.readFileSync(path.join(root, f), 'utf8');
const norm = (s) => s.replace(/\s+/g, ' ').trim();
const unescape = (s) => s.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;|&#x27;/g, "'").replace(/&amp;/g, '&');

test('privacy.html shows exactly Terms section 15', () => {
  const terms = read('terms.html');
  const priv = read('privacy.html');
  const t = terms.match(/<h2 id="s15">[^<]*<\/h2>([\s\S]*?)<h2 id="s16">/);
  const p = priv.match(/<!-- terms-s15:start -->([\s\S]*?)<!-- terms-s15:end -->/);
  assert.ok(t, 'terms.html section 15 found');
  assert.ok(p, 'privacy.html markers found');
  assert.strictEqual(norm(p[1]), norm(t[1]), 'privacy.html must equal Terms section 15 (re-copy it after a Terms change)');
  assert.match(priv, /if this page and the Terms ever differ, the <a href="terms.html#s15">Terms<\/a> apply/);
});

test('privacy.html and licenses.html load no third-party script and no tracker', () => {
  for (const f of ['privacy.html', 'licenses.html']) {
    const s = read(f);
    for (const m of s.matchAll(/<script\b[^>]*\bsrc="([^"]+)"/g)) assert.ok(/^js\//.test(m[1]), `${f}: only own scripts (${m[1]})`);
    assert.doesNotMatch(s, /googletagmanager|google-analytics|cloudflareinsights|plausible|matomo/i, f);
  }
});

test('licenses.html carries the full text of every licence file the site ships', () => {
  const lic = read('licenses.html');
  const files = [
    ...fs.readdirSync(path.join(root, 'vendor')).filter((f) => /^LICENSE/.test(f)).map((f) => 'vendor/' + f),
    'kt/LICENSE',
    ...fs.readdirSync(path.join(root, 'css', 'fonts')).filter((f) => /^LICENSE/.test(f)).map((f) => 'css/fonts/' + f),
  ];
  assert.ok(files.length >= 9, 'found the licence files');
  const shown = new Map([...lic.matchAll(/<pre data-license="([^"]+)">([\s\S]*?)<\/pre>/g)].map((m) => [m[1], norm(unescape(m[2]))]));
  for (const f of files) {
    assert.ok(shown.has(f), `licenses.html shows ${f}`);
    assert.strictEqual(shown.get(f), norm(read(f)), `licenses.html text of ${f} matches the file`);
  }
});

test('licenses.html quotes every licence notice the shipped vendor scripts carry, and every licence they name', () => {
  const lic = read('licenses.html');
  const shown = new Map([...lic.matchAll(/<pre data-notice="([^"]+)">([\s\S]*?)<\/pre>/g)].map((m) => [m[1], norm(unescape(m[2]))]));
  const pageText = norm(unescape(lic));
  for (const f of fs.readdirSync(path.join(root, 'vendor')).filter((x) => /\.js$/.test(x))) {
    const s = read('vendor/' + f);
    const c = [...s.matchAll(/\/\*[!*][\s\S]*?\*\//g)].map((m) => m[0]).filter((x) => /licen[sc]e|copyright/i.test(x));
    if (c.length) assert.strictEqual(shown.get('vendor/' + f), norm(c.join('\n\n')), `licenses.html quotes the notices in vendor/${f}`);
    for (const m of s.matchAll(/SPDX-License-Identifier[:]\s*([A-Za-z0-9.-]+)|@license\s+([A-Z][A-Za-z0-9.-]+)/g)) {
      const id = (m[1] || m[2]).replace(/-2\.0$/, ' 2.0').replace(/^Apache /, 'Apache ');
      const want = { 'BSD-3-Clause': 'data-license-text="BSD-3-Clause"', MIT: 'MIT', 'Apache 2.0': 'Apache License' }[id];
      assert.ok(want && lic.includes(want), `licenses.html carries the ${id} text named in vendor/${f}`);
    }
  }
  for (const holder of ['Google LLC', 'Microsoft Corporation', 'Paul Miller', 'Yi-Cyuan', 'Julian Gonzalez']) assert.ok(pageText.includes(holder), holder);
});

test('every library the Terms name as shipped is on licenses.html', () => {
  const s16 = read('terms.html').match(/<h2 id="s16">[\s\S]*?<h2 id="s17">/)[0];
  assert.match(s16, /the ones the Site ships are listed on the <a href="licenses.html">/);
  assert.ok(read('licenses.html').includes('koilib'), 'koilib is listed');
});

test('every shipped vendor script is named on licenses.html', () => {
  const lic = read('licenses.html');
  const libs = fs.readdirSync(path.join(root, 'vendor')).filter((f) => /\.js$/.test(f));
  for (const f of libs) assert.ok(lic.includes(f), `licenses.html names vendor/${f}`);
});

test('footer and the phone More sheet link both pages (mobile parity)', () => {
  const nav = read('js/site-nav.js');
  const app = read('js/app.js');
  for (const f of ['privacy.html', 'licenses.html']) {
    assert.match(nav, new RegExp(`<a href="${f}">`), `site footer links ${f}`);
    assert.match(app, new RegExp(`\\['${f}', `), `More sheet links ${f}`);
  }
  assert.match(read('terms.html'), /<a href="licenses.html">third-party licenses<\/a> page/, 'Terms 16 points to the licenses page');
});
