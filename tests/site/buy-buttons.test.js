// #50 "Buy" buttons on Explorer, Holders and Tokens: each opens the home-page swap prefilled, only for official
// Koinos tokens (the swap itself also ignores anything else in the address bar: site.url-params.test.js).
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const ROOT = path.join(__dirname, '..', '..');
const src = f => fs.readFileSync(path.join(ROOT, f), 'utf8');

const load = () => { const window = {}; vm.runInNewContext(src('js/official-tokens.js'), { window }); return window.OFFICIAL_TOKENS; };
const id = (O, sym) => O.koinos.find(t => t.sym === sym).id;
const params = u => new URLSearchParams(u.split('?')[1]);

test('buyLink: KOIN -> token for official Koinos tokens', () => {
  const O = load();
  for (const sym of ['vETH', 'vUSDT', 'vUSDC', 'VHP', 'UP', 'RLE', 'KOINDX']) {
    const u = O.buyLink(id(O, sym));
    assert.ok(u.startsWith('./?'), `${sym}: ${u}`);
    assert.strictEqual(params(u).get('from'), id(O, 'KOIN'));
    assert.strictEqual(params(u).get('to'), id(O, sym));
  }
});

test('buyLink: KOIN is bought with vUSDT', () => {
  const O = load(), u = O.buyLink(id(O, 'KOIN'));
  assert.strictEqual(params(u).get('from'), id(O, 'vUSDT'));
  assert.strictEqual(params(u).get('to'), id(O, 'KOIN'));
});

test('buyLink: nothing for unknown, Ethereum or look-alike tokens', () => {
  const O = load();
  assert.strictEqual(O.buyLink('1BadTokenAddressxxxxxxxxxxxxxxxxx'), '');
  assert.strictEqual(O.buyLink(O.ethereum[0].id), '');
  assert.strictEqual(O.buyLink(O.notThese[0].id), '');
  assert.strictEqual(O.buyLink(''), '');
  assert.strictEqual(O.buyLink(undefined), '');
});

test('the three pages show the button and load the helper first', () => {
  assert.match(src('js/tokens-page.js'), /O\.buyLink\(id\)/);
  assert.match(src('js/explorer.js'), /OT\.buyLink\(id\)/);
  assert.match(src('js/holders.js'), /OFFICIAL_TOKENS\.buyLink\(id\)/);
  for (const [page, js] of [['tokens.html', 'tokens-page'], ['explorer.html', 'explorer'], ['holders.html', 'holders']]) {
    const h = src(page), a = h.indexOf('js/official-tokens.js'), b = h.indexOf(`js/${js}.js`);
    assert.ok(a > 0 && b > a, `${page} must load official-tokens.js before ${js}.js`);
  }
});
