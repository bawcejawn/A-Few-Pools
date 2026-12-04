// Roadmap page (Carl, 2026-12-04): a public list of what is built and what is coming, in the More menu and the
// phone app's More sheet. It is public, so it must never show the bot's trade levels, gaps or private plans, and
// it must not announce the Spanish version yet (Carl keeps that dark until a native speaker has reviewed it).
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const ROOT = path.join(__dirname, '..', '..');
const src = f => fs.readFileSync(path.join(ROOT, f), 'utf8');
const html = src('roadmap.html');
const text = html.replace(/<head>[\s\S]*<\/head>/, '').replace(/<[^>]+>/g, ' ');

test('in the top More menu, the phone More sheet and the sitemap', () => {
  assert.match(src('js/site-nav.js'), /\['roadmap\.html', 'Roadmap', /);
  assert.match(src('js/app.js'), /\['roadmap\.html', 'Roadmap', /);
  assert.ok(src('sitemap.xml').includes('https://afewpools.com/roadmap.html'));
});

test('has a Built so far list and a Coming next list with a status on every item', () => {
  assert.match(html, /<h2>Coming next<\/h2>/);
  assert.match(html, /<h2>Built so far<\/h2>/);
  const next = html.match(/<ul class="rmNext">([\s\S]*?)<\/ul>/)[1];
  const items = next.match(/<li>/g).length;
  assert.strictEqual((next.match(/class="rmTag (now|plan|maybe)"/g) || []).length, items);
  assert.ok((html.match(/<ul class="rmDone">/g) || []).length >= 5);
  assert.match(text, /not a promise/i, 'says plans can change');
});

test('public-safe: no bot levels, gaps, keys or Spanish announcement', () => {
  // the only percentage allowed is the public swap size hint ("moves the price less than 1%")
  const t = text.replace('less than 1%', '');
  for (const bad of [/%/, /threshold/i, /\bgap\b/i, /bankroll/i, /\bkey file\b/i, /seed phrase/i, /Spanish|Español|espa(n|ñ)ol/i, /\b1[1-9A-HJ-NP-Za-km-z]{25,34}\b/]) {
    assert.ok(!bad.test(t), 'roadmap text must not contain ' + bad);
  }
});

test('text only: no script of its own; readable sizes in css/views.css', () => {
  const own = [...html.matchAll(/<script src="([^"?]+)/g)].map(m => m[1]);
  assert.deepStrictEqual(own, ['js/i18n-es.js', 'js/i18n.js', 'js/site-nav.js', 'js/app.js']);
  assert.match(html, /<link rel="stylesheet" href="css\/views\.css\?v=\d+">/);
  const css = src('css/views.css').split('/* Roadmap page')[1];
  for (const [, px] of css.matchAll(/font-size:(\d+(?:\.\d+)?)px/g)) assert.ok(Number(px) >= 13, 'font-size ' + px + 'px');
  assert.match(css, /\.rm p,\.rm li\{font-size:17px/);
});
