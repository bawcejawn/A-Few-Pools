// The Owner menu item (top menu in js/site-nav.js, phone More menu in js/app.js) shows only while the owner wallet is
// connected; the one-time "Send prepared Baskets setup" button hides once js/pools-config.js names the live contract.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const root = path.join(__dirname, '..', '..');
const read = f => fs.readFileSync(path.join(root, f), 'utf8');

// a DOM where every element accepts anything; only <html data-owner> is recorded
function stub() {
  const f = function () { return stub(); };
  return new Proxy(f, { get: (t, k) => (k === Symbol.toPrimitive ? () => '' : k in t ? t[k] : (t[k] = stub())), set: (t, k, v) => { t[k] = v; return true; } });
}
function runNav({ path: p = '/vhp.html', stored = {}, config } = {}) {
  const attrs = {}, listeners = {};
  const store = { ...stored };
  const ctx = {
    console, location: { pathname: p, search: '', href: 'https://afewpools.com' + p },
    localStorage: { getItem: k => (k in store ? store[k] : null), setItem: (k, v) => { store[k] = String(v); }, removeItem: k => { delete store[k]; } },
    addEventListener: (k, f) => { (listeners[k] = listeners[k] || []).push(f); }, setTimeout: () => 0, matchMedia: () => ({ matches: false, addEventListener() {} }),
    navigator: { userAgent: 'node' },
  };
  const doc = stub();
  doc.documentElement = { toggleAttribute: (k, on) => { if (on) attrs[k] = ''; else delete attrs[k]; }, hasAttribute: k => k in attrs, classList: stub(), dataset: {} };
  doc.readyState = 'complete';
  ctx.document = doc; ctx.window = ctx;
  if (config) ctx.POOLS_CONFIG = config;
  vm.createContext(ctx);
  vm.runInContext(read('js/site-nav.js'), ctx);
  const fire = (k, d) => (listeners[k] || []).forEach(f => f({ detail: d }));
  return { owner: () => 'data-owner' in attrs, fire, store };
}

test('owner link: hidden until the owner wallet connects, hidden again for any other wallet', () => {
  const N = runNav({ path: '/', config: { owner: 'OWNER1' } });
  N.fire('DOMContentLoaded');
  assert.strictEqual(N.owner(), false);
  N.fire('afp:wallet', { address: 'SOMEONE' }); assert.strictEqual(N.owner(), false);
  N.fire('afp:wallet', { address: 'OWNER1' }); assert.strictEqual(N.owner(), true);
  N.fire('afp:wallet', null); assert.strictEqual(N.owner(), false);
  assert.strictEqual(N.store['afp.owner'], 'OWNER1', 'remembered for pages without the config');
});

test('owner link on pages without the config: uses the owner the home page saw, never shown without it', () => {
  assert.strictEqual(runNav({ stored: { 'kc-wallet': 'OWNER1', 'afp.owner': 'OWNER1' } }).owner(), true);
  assert.strictEqual(runNav({ stored: { 'kc-wallet': 'OWNER1' } }).owner(), false);
  assert.strictEqual(runNav({ stored: { 'kc-wallet': 'OTHER', 'afp.owner': 'OWNER1' } }).owner(), false);
});

test('owner link is in both menus and hidden by CSS unless html has data-owner', () => {
  const nav = read('js/site-nav.js'), app = read('js/app.js'), css = read('css/app.css');
  assert.match(nav, /<a href="owner\.html" data-owner/);
  assert.match(nav, /\.siteNav \.navMore \.menu a\[data-owner\]\{display:none\}/);
  assert.match(nav, /html\[data-owner\] \.siteNav \.navMore \.menu a\[data-owner\]\{display:block\}/);
  assert.match(app, /\['owner\.html', 'Owner', [^\]]*, 1\]/);
  assert.match(css, /\.appMore a\[data-owner\]\{display:none\}/);
  assert.match(css, /html\[data-owner\] \.appMore a\[data-owner\]\{display:flex\}/);
});

test('the one-time Baskets setup hides once the live contract is in the config', () => {
  const html = read('index.html');
  const at = html.indexOf('<div id="bkSetup"'); assert.ok(at > 0);
  const box = html.slice(at, html.indexOf('</div>', at));
  assert.match(box, /id="bkSend"/); assert.match(box, /id="bkFile"/); assert.match(box, /Baskets contract \(one time\)/);
  assert.match(read('js/pools.js'), /\$\('bkSetup'\)\.hidden = !!CFG\.baskets;/);
  assert.match(read('js/pools-config.js'), /baskets: '1[1-9A-HJ-NP-Za-km-z]{25,40}'/);
});
