// AB-112 / AB-072 rest (15 Dec audit, RUN 1): the Pools page's first-deposit fill and its "far from the market"
// warning, and the Launch page's KOIN worth of a deposit, use KOIN prices read from the chain (pool reserves), never
// the KoinDX API, and the warning stays on while KOIN has no dollar price. (The KOIN | USD display prices,
// js/koin-value.js, are covered in tests/site/koin-value-toggle.test.js.)
// Run: node --test tests/site/ab112-chain-koin.test.js
'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.join(__dirname, '..', '..');
const read = (p) => fs.readFileSync(path.join(ROOT, p), 'utf8');
const pools = read('js/pools.js');

// loadChainKoin + chainRatio, run with a stub page
function load({ POOLS = [], rates = {}, KOIN_USD = 0, KOIN_USD_SRC = null, fail = false } = {}) {
  const from = pools.indexOf('  let CHAIN_KOIN = { KOIN: 1 }, CHAIN_DEPTH = { KOIN: Infinity };');
  assert.ok(from > 0, 'loadChainKoin found');
  const to = pools.indexOf("  // KoinDX market prices (USD) per token, from each token's deepest KoinDX pair.");
  const code = pools.slice(from, to);
  const T = { KOIN: { sym: 'KOIN', id: 'K', dec: 8 }, UP: { sym: 'UP', id: 'U', dec: 8 }, vUSDT: { sym: 'vUSDT', id: 'S', dec: 8, usd: 1 }, ODD: { sym: 'ODD', id: 'O', dec: 2 } };
  const CFG = { tokens: Object.values(T) };
  const byId = (id) => CFG.tokens.find((t) => t.id === id);
  const fromRaw = (raw, dec) => Number(raw) / 10 ** dec;
  const window = { KoinPrice: { koinRates: async () => { if (fail) throw new Error('node down'); return rates; } } };
  const provider = { call: async () => ({}) };
  const utils = { encodeBase58: (x) => x };
  return new Function('POOLS', 'T', 'CFG', 'byId', 'fromRaw', 'window', 'provider', 'utils', 'KOIN_USD', 'KOIN_USD_SRC',
    code + '\nreturn { loadChainKoin, chainRatio, get: () => CHAIN_KOIN, depth: () => CHAIN_DEPTH };')(POOLS, T, CFG, byId, fromRaw, window, provider, utils, KOIN_USD, KOIN_USD_SRC);
}
const E8 = 100000000n;

test('our KOIN pools and KoinDX KOIN pairs read on chain give KOIN prices; the deepest wins; under 10 KOIN is ignored', async () => {
  const m = load({
    POOLS: [
      { A: 'KOIN', B: 'UP', ra: 1000n * E8, rb: 10000n * E8 },   // 1 UP = 0.1 KOIN, 1000 KOIN deep
      { A: 'ODD', B: 'KOIN', ra: 500n * 100n, rb: 5n * E8 },     // 5 KOIN: too thin, ignored
    ],
    rates: { U: { koin: 0.5, koinSide: 50 } },                  // a KoinDX pair, only 50 KOIN deep: loses
  });
  const px = await m.loadChainKoin();
  assert.strictEqual(px.KOIN, 1);
  assert.strictEqual(px.UP, 0.1);
  assert.strictEqual('ODD' in px, false);
  assert.strictEqual(m.chainRatio('UP', 'KOIN'), 0.1, '1 UP = 0.1 KOIN');
  assert.strictEqual(m.chainRatio('KOIN', 'UP'), 10);
  assert.strictEqual(m.chainRatio('ODD', 'KOIN'), 0, 'no chain price: 0 (nothing filled or compared)');
});

test('with no dollar price for KOIN the KOIN prices still work; a $1 token gets one only from KOIN\'s on-chain dollar price', async () => {
  const none = load({ POOLS: [{ A: 'KOIN', B: 'UP', ra: 1000n * E8, rb: 10000n * E8 }], KOIN_USD: 0 });
  await none.loadChainKoin();
  assert.strictEqual(none.chainRatio('UP', 'KOIN'), 0.1, 'works while KOIN has no dollar price');
  assert.strictEqual(none.chainRatio('vUSDT', 'KOIN'), 0);
  const priced = load({ KOIN_USD: 0.05 });
  await priced.loadChainKoin();
  assert.strictEqual(priced.chainRatio('vUSDT', 'KOIN'), 20, '1 vUSDT = 20 KOIN at $0.05');
});

test('a failed KoinDX chain read leaves those tokens out (never guessed)', async () => {
  const m = load({ POOLS: [], rates: {}, fail: true });
  const px = await m.loadChainKoin();
  assert.deepStrictEqual(Object.keys(px), ['KOIN']);
});

test('the Pools page uses only these for the first-deposit fill and the warning; the KoinDX API is not read for them', () => {
  const add = pools.slice(pools.indexOf('  async function doAdd() {'), pools.indexOf('    const ok = await review({', pools.indexOf('  async function doAdd() {')));
  assert.match(add, /await loadChainKoin\(\)/, 'a fresh chain read right before the review');
  assert.match(add, /const gap = ref > 0 \? priceGapPct\(at, ref\) : 0;/);
  assert.match(add, /const noRef = s\.first && !\(ref > 0\) \?/, 'no chain price for a first deposit: a warning, not silence');
  assert.doesNotMatch(add, /pxOf\(/);
  const code = pools.slice(pools.indexOf('  let CHAIN_KOIN'), pools.indexOf("  // KoinDX market prices (USD)"));
  assert.doesNotMatch(code, /koindx\.com|MARKET|mkt\(|KDX_RAW/);
});

test('the Launch page counts a deposit\'s KOIN worth from the chain KOIN prices, not pxOf', () => {
  const launch = read('js/launch.js');
  assert.strictEqual((launch.match(/A\(\)\.chainKoin\(sym\)/g) || []).length, 3);
  assert.doesNotMatch(launch, /A\(\)\.pxOf\(/);
  assert.match(pools, /chainKoin: sym => CHAIN_KOIN\[sym\] \|\| 0,/);
});

test('AB-112 review: each chain price keeps the KOIN depth of the pool that set it (the Launch page needs it)', async () => {
  const m = load({
    POOLS: [{ A: 'KOIN', B: 'UP', ra: 1000n * E8, rb: 10000n * E8 }],
    KOIN_USD: 0.5, KOIN_USD_SRC: { depthUsd: 20000 },
  });
  await m.loadChainKoin();
  assert.strictEqual(m.depth().UP, 1000, 'UP priced by a 1000 KOIN pool');
  assert.strictEqual(m.depth().KOIN, Infinity);
  assert.strictEqual(m.depth().vUSDT, 20000, '$20,000 in both sides of the pools behind KOIN\'s dollar price = $10,000 of KOIN = 20,000 KOIN (AB-220)');
  assert.match(pools, /chainKoinDepth: sym => CHAIN_DEPTH\[sym\] \|\| 0,/);
});

test('AB-112 review: the page paints first and reads the chain prices after, so a slow node never holds it', () => {
  const r = pools.slice(pools.indexOf('  async function refresh() {'));
  const body = r.slice(0, r.indexOf('\n  }\n'));
  assert.ok(body.indexOf('renderAll();') >= 0 && body.indexOf('renderAll();') < body.indexOf('await loadChainKoin()'), 'renderAll before loadChainKoin');
});
