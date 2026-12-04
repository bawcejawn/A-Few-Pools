// The account switcher in the top wallet menu (js/site-nav.js): every page, and the phone app (same menu as a bottom
// sheet), lists the Koinos accounts this browser has connected and switches between them, plus "Add another account".
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const root = path.join(__dirname, '..', '..');
const read = f => fs.readFileSync(path.join(root, f), 'utf8');

const A = '1AWBxG97KSXZmeYKRTX8LnCRY9g3R8wjSU', B = '17sSArs9dkLDbDjt9Vj3vjKz3Uw3o7pvQJ', C = '18FJuoSUyrEXjWjmYzTcfd4ANPwY2vrxjR';
function stub() {
  const f = function () { return stub(); };
  return new Proxy(f, { get: (t, k) => (k === Symbol.toPrimitive ? () => '' : k in t ? t[k] : (t[k] = stub())), set: (t, k, v) => { t[k] = v; return true; } });
}
function runNav({ path: p = '/bot.html', stored = {}, els = {}, config } = {}) {
  const listeners = {}, store = { ...stored }, events = [];
  let reloaded = 0;
  const ctx = {
    console, location: { pathname: p, search: '', href: 'https://afewpools.com' + p, reload: () => { reloaded++; } },
    localStorage: { getItem: k => (k in store ? store[k] : null), setItem: (k, v) => { store[k] = String(v); }, removeItem: k => { delete store[k]; } },
    addEventListener: (k, f) => { (listeners[k] = listeners[k] || []).push(f); }, setTimeout: () => 0, matchMedia: () => ({ matches: false, addEventListener() {} }),
    navigator: { userAgent: 'node' },
    CustomEvent: function (type, o) { this.type = type; this.detail = o && o.detail; },
    Event: function (type) { this.type = type; },
  };
  ctx.dispatchEvent = e => { events.push(e); (listeners[e.type] || []).forEach(f => f(e)); };
  const doc = stub();
  doc.documentElement = { toggleAttribute() {}, hasAttribute: () => false, classList: stub(), dataset: {} };
  doc.readyState = 'complete';
  doc.getElementById = id => els[id] || null;
  ctx.document = doc; ctx.window = ctx;
  if (config) ctx.POOLS_CONFIG = config;
  vm.createContext(ctx);
  vm.runInContext(read('js/site-nav.js'), ctx);
  return { nav: ctx.AFPNav, store, events, reloaded: () => reloaded };
}

test('lists every connected account, current one first if it was missing, and drops junk entries', () => {
  const N = runNav({ stored: { 'kc-wallet': C, 'kc-accounts': JSON.stringify([{ address: A, name: 'Main' }, { address: B }, { address: '<script>' }, null]) } });
  assert.strictEqual(N.nav.accounts().map(a => a.address).join(), [C, A, B].join());
  assert.strictEqual(N.nav.accounts()[1].name, 'Main');
  assert.strictEqual(runNav({ stored: { 'kc-accounts': '{bad json' } }).nav.accounts().length, 0);
});

test('pages without a wallet box: switching saves the account and tells the page', () => {
  const N = runNav({ stored: { 'kc-wallet': A, 'kc-accounts': JSON.stringify([{ address: A }, { address: B }]) } });
  N.nav.switchTo(B);
  assert.strictEqual(N.store['kc-wallet'], B);
  assert.ok(N.events.some(e => e.type === 'afp:wallet' && e.detail.address === B));
  assert.strictEqual(N.nav.accounts()[0].address, A, 'list order unchanged');
  N.nav.switchTo('not an address');
  assert.strictEqual(N.store['kc-wallet'], B, 'ignores anything that is not a Koinos address');
});

test('Pools and VHP pages: switching goes through the page\'s own account list, so balances follow', () => {
  for (const p of ['/', '/vhp.html']) {
    const fired = [];
    const sel = { value: A, options: [{ value: A }, { value: B }], dispatchEvent: e => fired.push(e.type) };
    const N = runNav({ path: p, stored: { 'kc-wallet': A }, els: { wPick: sel } });
    if (p === '/vhp.html') N.events.length = 0;
    N.nav.switchTo(B);
    assert.strictEqual(sel.value, B, p);
    assert.strictEqual(fired.join(), 'change', p);
    assert.strictEqual(N.reloaded(), 0, p);
  }
  // an account the page's list does not have yet: save it and reload, the page restores it on load
  const N = runNav({ path: '/vhp.html', stored: { 'kc-wallet': A }, els: { wPick: { options: [] } } });
  N.nav.switchTo(B);
  assert.strictEqual(N.store['kc-wallet'], B);
  assert.strictEqual(N.reloaded(), 1);
});

test('menu has the account list and "Add another account"; the Pools page answers ?connect=add with its Accounts button', () => {
  const nav = read('js/site-nav.js'), app = read('js/app.js');
  assert.match(nav, /class="mAccts" role="group"/);
  assert.match(nav, /data-k="wAdd"[^>]*>Add another account/);
  assert.match(nav, /location\.href = '\.\/\?connect=add'/);
  assert.match(app, /add: 'wSwitch'/);
  // names come from the wallet: always escaped
  assert.match(nav, /esc\(a\.name \|\| 'Account '/);
});

test('every page that loads the menu also loads the phone app layer (so phones get the same switcher)', () => {
  for (const f of fs.readdirSync(root).filter(f => f.endsWith('.html'))) {
    const h = read(f);
    if (/js\/site-nav\.js/.test(h)) assert.match(h, /js\/app\.js/, f);
  }
});
