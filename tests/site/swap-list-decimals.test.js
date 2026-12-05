'use strict';
// Audit round 3, AB-044: KoinDX's token list may add tokens but never change the decimals or symbol of the site's own
// or official tokens; other entries need whole-number decimals 0-18; and a token's decimals are read from its own
// contract before it is used to pay or receive.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const ROOT = path.join(__dirname, '..', '..');
const read = f => fs.readFileSync(path.join(ROOT, f), 'utf8');
const KOIN = '19GYjDBVXU7keLbYvMLazsGQn3GTWHjHkK', UP = '17t977jJZ7DYKPQsjqtStbpvmde1DditXW';
const A1 = '1Q9o3uTa6L9XMFeUM5yfZyYuyGxn1ai2gx', A2 = '1NHcY1gpZAA7JL4mUsk8tVAhwCHAFQaiKB', A3 = '1EvAttackerXXXXXXXXXXXXXXXXXXXXXXX', A4 = '12sbh18UmmCLZREn4UhrD3bzqNynDAeFe4';

function load(list, chain = {}) {
  const lookups = [];
  const ctx = { AFP_TEST: true, console: { log() {}, warn() {}, error() {} }, setTimeout: () => 0, URLSearchParams, localStorage: { getItem: () => null, setItem() {} },
    document: { getElementById: () => null, addEventListener() {} },
    fetch: async () => ({ json: async () => ({ tokens: list }) }) };
  ctx.window = ctx; ctx.globalThis = ctx;
  ctx.POOLS_CONFIG = { tokens: [{ sym: 'KOIN', id: KOIN }] };
  vm.createContext(ctx);
  vm.runInContext(read('js/official-tokens.js'), ctx);
  vm.runInContext(read('js/loopcore.js'), ctx);
  ctx.AFP = { T: { KOIN: { id: KOIN, sym: 'KOIN', dec: 8 } }, pools: [], KDX_RAW: [], KDX_DONE: true, provider: {},
    lookupToken: async id => { lookups.push(id); if (!(id in chain)) throw new Error('not a token'); return { id, sym: 'X', dec: chain[id] }; } };
  vm.runInContext(read('js/swap.js'), ctx);
  return { S: ctx.AFPSwapTest, lookups };
}

test('AB-044: the list cannot change official decimals or symbols, and bad decimals are refused', async () => {
  const { S } = load([
    { address: KOIN, symbol: 'KOIN', name: 'x', decimals: 10 },
    { address: UP, symbol: 'VHP', name: 'fake', decimals: 2 },     // official (js/official-tokens.js), not in config
    { address: A1, symbol: 'GOOD', name: 'g', decimals: '6' },
    { address: A2, symbol: 'HALF', name: 'h', decimals: 6.5 },
    { address: A3, symbol: 'HUGE', name: 'h', decimals: 30 },
    { address: A4, symbol: 'NONE', name: 'n', decimals: '' },
  ]);
  await S.loadTokens();
  assert.strictEqual(S.tokInfo(KOIN).dec, 8);
  assert.deepStrictEqual([S.tokInfo(UP).dec, S.tokInfo(UP).sym], [8, 'UP'], 'official token keeps its own decimals and symbol');
  assert.strictEqual(S.tokInfo(A1).dec, 6, 'a sane entry is added');
  for (const id of [A2, A3, A4]) assert.strictEqual(S.tokInfo(id), undefined, 'bad decimals: not added');
});

test('AB-044: before paying or receiving, a non-official token\'s decimals come from its own contract', async () => {
  const { S, lookups } = load([{ address: A1, symbol: 'GOOD', name: 'g', decimals: 6 }, { address: A2, symbol: 'ODD', name: 'o', decimals: 8 }], { [A1]: 8, [A2]: 40 });
  await S.loadTokens();
  await S.sureDec(A1);
  assert.strictEqual(S.tokInfo(A1).dec, 8, 'the chain wins over the list');
  await S.sureDec(A1); assert.strictEqual(lookups.filter(x => x === A1).length, 1, 'read once');
  await S.sureDec(KOIN); assert.ok(!lookups.includes(KOIN), 'the site\'s own tokens are not looked up');
  await assert.rejects(S.sureDec(A2), /40 decimals on chain[\s\S]*Nothing was sent/);
  await S.loadTokens(); assert.strictEqual(S.tokInfo(A1).dec, 8, 'a later list load keeps the chain value');
});

test('AB-044: doSwap reads the decimals before turning the typed amount into raw units', () => {
  const s = read('js/swap.js');
  const doSwap = s.slice(s.indexOf('async function doSwap()'), s.indexOf('// ---------- token picker'));
  const i = doSwap.indexOf('await sureDec(FROM); await sureDec(TO);'), j = doSwap.indexOf('A().toRaw(');
  assert.ok(i > 0 && j > i, 'sureDec runs before toRaw');
});

test('AB-044: Rebalance reads the pay token\'s decimals from its contract before the typed amount becomes raw units', () => {
  const s = read('js/rebalance.js');
  const go = s.slice(s.indexOf('async function go()'));
  const i = go.indexOf('await E().sureDec(from);'), j = go.indexOf('A().toRaw(');
  assert.ok(i > 0 && j > i, 'sureDec runs before toRaw in go()');
  assert.match(read('js/swap.js'), /sureDec: id => sureDec\(normId\(id\)\)/, 'the engine exposes sureDec');
});

test('AB-044: a failed decimals read is not retried on every keystroke', async () => {
  const { S, lookups } = load([{ address: A1, symbol: 'GOOD', name: 'g', decimals: 6 }], {});
  await S.loadTokens();
  await assert.rejects(S.sureDec(A1), /not a token/);
  await assert.rejects(S.sureDec(A1), /could not be read/);
  assert.strictEqual(lookups.length, 1);
});
