// Explorer token card: when the searched address (or symbol) is a token, show its market cap =
// total supply x USD price from its deepest KoinDX pool, with "unknown" when there is no price.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const ROOT = path.join(__dirname, '..', '..');
const src = f => fs.readFileSync(path.join(ROOT, f), 'utf8');

function load() {
  const ctx = { console, setTimeout, AFP_TEST: true, TextDecoder, URLSearchParams,
    document: { getElementById: () => null, addEventListener() {}, querySelectorAll: () => [] }, addEventListener() {} };
  ctx.window = ctx;
  ctx.OFFICIAL_TOKENS = { koinos: [{ id: '1VHPofficial', sym: 'VHP', dec: 8 }], contracts: [], buyLink: () => '' };
  vm.createContext(ctx);
  vm.runInContext(src('js/explorer.js'), ctx, { filename: 'explorer.js' });
  return ctx.AFPExplorerTest;
}

test('market cap is total supply x price, using the token decimals', () => {
  const X = load();
  assert.equal(X.marketCap(100000000n * 10n ** 8n, 8, 0.05), 5000000);
  assert.equal(X.marketCap(2500000n, 6, 2), 5); // 2.5 tokens at $2
});

test('market cap is unknown with no price, no supply or zero supply', () => {
  const X = load();
  assert.equal(X.marketCap(10n ** 8n, 8, undefined), null);
  assert.equal(X.marketCap(10n ** 8n, 8, 0), null);
  assert.equal(X.marketCap(null, 8, 1), null);
  assert.equal(X.marketCap(0n, 8, 1), null);
});

test('card says what supply and price are used, and "unknown" without a price', () => {
  const X = load();
  const t = { id: '1Tok', sym: 'ABC', name: 'Alpha', dec: 8, supply: 1000n * 10n ** 8n, official: false };
  const html = X.tokenCard(t, 2, { usd: 50000, pair: 'KOIN/ABC' });
  assert.match(html, /Market cap/);
  assert.match(html, /\$2,000/);
  assert.match(html, /total supply × price/);
  assert.match(html, /deepest KoinDX pool for this token \(KOIN\/ABC/);
  assert.doesNotMatch(html, /pool is small/);
  const none = X.tokenCard(t, undefined, undefined);
  assert.equal((none.match(/unknown/g) || []).length >= 2, true, 'price and market cap both say unknown');
  assert.match(none, /No KoinDX pool prices this token/);
});

test('a thin pool gets a warning; token text is escaped', () => {
  const X = load();
  const t = { id: '1Tok', sym: '<b>X', name: '<img src=x>', dec: 0, supply: 10n, official: false };
  const html = X.tokenCard(t, 1, { usd: 200, pair: 'KOIN/<b>X' });
  assert.match(html, /pool is small/);
  assert.doesNotMatch(html, /<img src=x>/);
  assert.doesNotMatch(html, /<b>X/);
});

test('symbol search: official token first, else the deepest KoinDX pool, and counts look-alikes', () => {
  const X = load();
  const syms = [{ sym: 'VHP', id: '1fakeVHP', u: 99999 }, { sym: 'abc', id: '1small', u: 10 }, { sym: 'ABC', id: '1big', u: 500 }, { sym: 'ABC', id: '1big', u: 20 }];
  assert.deepEqual({ ...X.findBySymbol(' vhp ', [{ id: '1VHPofficial', sym: 'VHP' }], syms) }, { id: '1VHPofficial', others: 0 });
  assert.deepEqual({ ...X.findBySymbol('ABC', [], syms) }, { id: '1big', others: 1 });
  assert.equal(X.findBySymbol('nope', [], syms), null);
  assert.equal(X.findBySymbol('', [], syms), null);
});

test('page has the token card slot and the search box mentions symbols', () => {
  const html = src('explorer.html');
  assert.match(html, /<section class="sec" id="xToken" hidden><\/section>/);
  assert.match(html, /token contract or symbol/);
});
