// Tokens page finder (js/token-finder.js): search by name, symbol or address, official / look-alike / copy flags,
// prices and pools from KoinDX and A Few Pools, and Buy/Sell links only for official tokens.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const ROOT = path.join(__dirname, '..', '..');
const src = f => fs.readFileSync(path.join(ROOT, f), 'utf8');
const F = require('../../js/token-finder.js');
const S = require('../../js/token-safety.js');
const w = {}; vm.runInNewContext(src('js/official-tokens.js'), { window: w });
const O = w.OFFICIAL_TOKENS;
const KOIN = '19GYjDBVXU7keLbYvMLazsGQn3GTWHjHkK', VUSDT = '12VoHz41a4HtfiyhTWbg9RXqGMRbYk6pXh', UP = '17t977jJZ7DYKPQsjqtStbpvmde1DditXW';
const FAKE_KOIN = '1FakeKoinAAAAAAAAAAAAAAAAAAAAAAAA', JUNK = '1JunkTokenBBBBBBBBBBBBBBBBBBBBBBB', LISTED = '1ListedCCCCCCCCCCCCCCCCCCCCCCCCCC';
const tok = (id, symbol, name) => ({ id, symbol, name, decimals: 8 });
const pairs = [
  { id: 'p1', token0: tok('koin', 'KOIN'), token1: tok(LISTED, 'FROG', 'Frog Coin'), reserve0: '100000', reserve1: '50000', reserveUSD: '3000' },
  { id: 'p2', token0: tok('koin', 'KOIN'), token1: tok(LISTED, 'FROG', 'Frog Coin'), reserve0: '1000', reserve1: '500', reserveUSD: '30' },
  { id: 'p3', token0: tok(JUNK, 'MOON', 'Moon <b>x</b>'), token1: tok('koin', 'KOIN'), reserve0: '1000', reserve1: '10', reserveUSD: '0.3' },
  { id: 'p4', token0: tok(FAKE_KOIN, 'K0IN', 'Koinos'), token1: tok('koin', 'KOIN'), reserve0: '1', reserve1: '1', reserveUSD: '5' },
  { id: 'p5', token0: tok('vhp', 'VHP'), token1: tok('koin', 'KOIN'), reserve0: '0', reserve1: '1', reserveUSD: '5' }, // empty: skipped
];
const list = [{ address: LISTED, symbol: 'FROG', name: 'Frog Coin', decimals: 8 }];
const ours = JSON.parse(fs.readFileSync(path.join(__dirname, 'fixtures', 'summary-2026-12-08.json'), 'utf8'));
const T = F.build({ official: O.koinos, notThese: O.notThese, list, pairs, ours, safety: S });

test('every token gets the right flag', () => {
  assert.equal(T.get(KOIN).status, 'official');
  assert.equal(T.get(LISTED).status, 'listed');
  assert.equal(T.get(JUNK).status, 'unlisted');
  assert.equal(T.get(FAKE_KOIN).status, 'blocked', 'K0IN copies the name of KOIN');
  assert.equal(T.get('19WrWze3XAoMa3Mwqys4rJMP6emZX2wfpH').status, 'lookalike');
  assert.equal(T.get('19WrWze3XAoMa3Mwqys4rJMP6emZX2wfpH').real, VUSDT, 'the real one of a look-alike USDT is vUSDT');
});

test('a look-alike stays a look-alike even when a third-party list names it', () => {
  const t = F.build({ official: O.koinos, notThese: O.notThese, list: [{ address: '15twURbNdh6S7GVXhqVs6MoZAhCfDSdoyd', symbol: 'ETH', name: 'Ether' }], safety: S });
  assert.equal(t.get('15twURbNdh6S7GVXhqVs6MoZAhCfDSdoyd').status, 'lookalike');
});

test('price comes from the deepest pool; A Few Pools prices win for its own tokens', () => {
  assert.ok(Math.abs(T.get(LISTED).price - 3000 / 2 / 50000) < 1e-12);
  assert.equal(T.get(LISTED).liq, 3000);
  assert.equal(T.get(KOIN).price, ours.prices_usd.KOIN);
  assert.equal(T.get(UP).price, ours.prices_usd.UP);
  assert.deepEqual(T.get(LISTED).pools.map(p => p.usd), [3000, 30], 'deepest pool first');
  assert.ok(T.get(KOIN).pools.some(p => p.venue === 'A Few Pools') && T.get(KOIN).pools.some(p => p.venue === 'KoinDX'));
  assert.ok(!T.get('12Y5vW6gk8GceH53YfRkRre2Rrcsgw7Naq').pools.some(p => p.venue === 'KoinDX'), 'empty pools are skipped');
});

test('search by symbol, name, address and look-alike spelling', () => {
  const s = q => F.search(T, q, S.look).items.map(t => t.id);
  assert.equal(s('koin')[0], KOIN, 'exact symbol first');
  assert.ok(s('koin').includes(FAKE_KOIN) && s('koin').indexOf(FAKE_KOIN) > 0, 'the copy shows too, after the real one');
  assert.equal(s('frog')[0], LISTED);
  assert.equal(s('Frog Co')[0], LISTED, 'by name');
  assert.deepEqual(s(UP), [UP], 'by full address');
  assert.deepEqual(F.search(T, '1NotThereDDDDDDDDDDDDDDDDDDDDDDDD').items, []);
  assert.equal(F.search(T, '1NotThereDDDDDDDDDDDDDDDDDDDDDDDD').exact, true);
  assert.deepEqual(s('zzzz'), []);
});

test('the empty search lists official tokens first and hides copies and look-alikes', () => {
  const r = F.search(T, '').items;
  const n = O.koinos.length;
  assert.deepEqual(new Set(r.slice(0, n).map(t => t.id)), new Set(O.koinos.map(t => t.id)));
  assert.ok(!r.some(t => t.status === 'blocked' || t.status === 'lookalike'));
});

test('Buy/Sell links only for official tokens (the swap ignores others)', () => {
  assert.deepEqual(F.tradeLinks(T.get(UP), O.koinos), { buy: `./?from=${KOIN}&to=${UP}`, sell: `./?from=${UP}&to=${KOIN}` });
  assert.equal(F.tradeLinks(T.get(KOIN), O.koinos).buy, `./?from=${VUSDT}&to=${KOIN}`);
  for (const id of [LISTED, JUNK, FAKE_KOIN]) assert.equal(F.tradeLinks(T.get(id), O.koinos), null);
});

test('third-party names are cleaned and the page escapes them', () => {
  assert.equal(F.clean('a\u202eb\u0000c', 10), 'abc');
  assert.equal(F.clean('\u2713 Official', 20), 'Official', 'a name cannot fake the green badge');
  assert.ok(F.clean('x'.repeat(200), 24).length === 24);
  const page = src('js/tokens-page.js');
  assert.ok(!/\$\{t\.(sym|name|id)\}/.test(page), 'every token value goes through esc()');
  assert.ok(!/\$\{p\.venue\}/.test(page));
});

test('prices read the way people read them', () => {
  assert.equal(F.usd(1725.419), '$1,725.42');
  assert.equal(F.usd(0.01540985), '$0.0154');
  assert.equal(F.usd(0.00000145), '$0.00000145');
  assert.equal(F.usd(0), '');
  assert.equal(F.depth(9499.4), '$9,499');
});

test('the Tokens page loads the finder and may read KoinDX', () => {
  const h = src('tokens.html');
  assert.match(h, /connect-src 'self' https:\/\/data\.afewpools\.com https:\/\/api\.koindx\.com https:\/\/tokens\.koindx\.com https:\/\/api\.koinos\.io https:\/\/api\.koinosblocks\.com;/);
  const a = h.indexOf('js/official-tokens.js'), b = h.indexOf('js/token-safety.js'), c = h.indexOf('js/token-finder.js'), d = h.indexOf('js/tokens-page.js');
  assert.ok(a > 0 && a < b && b < c && c < d, 'load order: official list, safety, finder, page');
  assert.match(h, /id="tq"/);
  assert.ok(!/holders-index\.json/.test(src('js/tokens-page.js')), 'does not depend on the Holders data job (moving to ManaWorks)');
});
