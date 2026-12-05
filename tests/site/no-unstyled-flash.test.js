// Carl, 2026-12-04: the Rebalance page showed plain "old style" buttons and boxes for a moment before its normal look.
// Cause: the Rebalance and Sweep dust styles were added by js/rebalance.js and js/dust.js, which run at the end of the
// page (Rebalance only once KoinDX data had arrived), so the browser painted those sections unstyled first.
// Now the styles are a stylesheet in <head> (css/views.css), every page preloads the Inter font, and the forwarding
// pages (rebalance.html etc.) ask for a dark background instead of a white flash.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const root = path.join(__dirname, '..', '..');
const src = f => fs.readFileSync(path.join(root, f), 'utf8');
const head = html => html.slice(0, html.indexOf('</head>'));

test('Rebalance and Sweep dust styles load in <head>, not from scripts at the end of the page', () => {
  const html = src('index.html');
  assert.match(head(html), /<link rel="stylesheet" href="css\/views\.css\?v=\d+">/);
  const css = src('css/views.css');
  for (const sel of ['.rbBrowse', '.rbTabs', '.rbPlan', '.dsRoute', '#dust .rbGrid']) assert.ok(css.includes(sel), sel);
  for (const f of ['js/rebalance.js', 'js/dust.js']) {
    const js = src(f);
    assert.ok(!/createElement\('style'\)/.test(js), f + ' must not add its styles late');
    assert.ok(!/const CSS = `/.test(js), f + ' keeps no copy of the styles');
  }
  assert.ok(src('sw.js').includes("'css/views.css'"), 'the styles open offline too');
});

test('every page that uses the Inter font preloads it in <head>', () => {
  const pages = fs.readdirSync(root).filter(f => f.endsWith('.html') && src(f).includes('css/theme.css'));
  assert.ok(pages.length >= 10);
  for (const f of pages) {
    const h = head(src(f));
    assert.ok(h.includes('<link rel="preload" href="css/fonts/inter-latin-wght.woff2" as="font" type="font/woff2" crossorigin>'), f);
    assert.ok(h.indexOf('inter-latin-wght.woff2') < h.indexOf('css/theme.css'), f + ': preload comes before the stylesheet');
  }
});

test('the forwarding pages show a dark background, not a white flash', () => {
  for (const f of ['rebalance.html', 'baskets.html', 'roadmap.html', 'dust.html', 'owner.html', 'pools.html']) assert.ok(head(src(f)).includes('<meta name="color-scheme" content="dark">'), f);
});
