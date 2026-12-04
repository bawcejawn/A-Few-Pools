// #28 Learn page: in the menu, links go to pages that exist, swap links pre-fill official tokens only,
// and it loads no script of its own (text only).
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const ROOT = path.join(__dirname, '..', '..');
const src = f => fs.readFileSync(path.join(ROOT, f), 'utf8');
const html = src('learn.html');

test('in the site menu and sitemap', () => {
  assert.match(src('js/site-nav.js'), /\['learn\.html', 'Learn', /);
  assert.ok(src('sitemap.xml').includes('https://afewpools.com/learn.html'));
});

test('links go to real pages and anchors; swap links use official tokens', () => {
  const w = {}; vm.runInNewContext(src('js/official-tokens.js'), { window: w });
  const ids = new Set([...html.matchAll(/ id="([^"]+)"/g)].map(m => m[1]));
  for (const [, href] of html.matchAll(/href="([^"]+)"/g)) {
    if (/^https:/.test(href) || /^(css|img)\//.test(href) || href === 'manifest.webmanifest') continue;
    const h = href.replace(/&amp;/g, '&');
    if (h.startsWith('#')) { assert.ok(ids.has(h.slice(1)), `missing anchor ${h}`); continue; }
    if (h.startsWith('./?')) {
      const q = new URLSearchParams(h.slice(3));
      assert.ok(w.OFFICIAL_TOKENS.isOfficial('koinos', q.get('from')) && w.OFFICIAL_TOKENS.isOfficial('koinos', q.get('to')), h);
      continue;
    }
    const file = h.split('#')[0] || 'index.html';
    assert.ok(fs.existsSync(path.join(ROOT, file === './' ? 'index.html' : file)), `missing page ${h}`);
  }
});

test('only the shared menu scripts', () => {
  const scripts = [...html.matchAll(/<script src="([^"?]+)/g)].map(m => m[1]);
  assert.deepStrictEqual(scripts, ['js/i18n-es.js', 'js/i18n.js', 'js/site-nav.js', 'js/app.js']);
});
