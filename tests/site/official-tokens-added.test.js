// RLE is on the official token list (Carl, 2026-12-05: "add it to the official lists just like UP"), with the
// address he gave, and the bot-trade list and bot dashboard name it instead of showing a cut-off address.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const src = f => fs.readFileSync(path.join(__dirname, '..', '..', f), 'utf8');
const RLE = '1Ee4FLRyLWEhmhGZzwiRe82yXtJmq5J7yJ';

test('official list: RLE with its real address and 8 decimals, right after UP, and only once', () => {
  const window = {}; vm.runInNewContext(src('js/official-tokens.js'), { window });
  const K = window.OFFICIAL_TOKENS.koinos, i = K.findIndex(t => t.sym === 'RLE');
  assert.ok(i > 0);
  assert.strictEqual(K[i].id, RLE);
  assert.strictEqual(K[i].dec, 8);
  assert.strictEqual(K[i - 1].sym, 'UP');
  assert.strictEqual(K.filter(t => t.id === RLE || t.sym === 'RLE').length, 1);
  assert.ok(window.OFFICIAL_TOKENS.isOfficial('koinos', RLE));
});

test('official list: KOINDX with its real address and 8 decimals, right after RLE, and only once', () => {
  const KDX = '1DdERbxQte8XCwLQT8KVDyq1NJo5EGhpdg';
  const window = {}; vm.runInNewContext(src('js/official-tokens.js'), { window });
  const K = window.OFFICIAL_TOKENS.koinos, i = K.findIndex(t => t.sym === 'KOINDX');
  assert.ok(i > 0);
  assert.strictEqual(K[i].id, KDX);
  assert.strictEqual(K[i].dec, 8);
  assert.strictEqual(K[i - 1].sym, 'RLE');
  assert.strictEqual(K.filter(t => t.id === KDX || t.sym === 'KOINDX').length, 1);
  assert.match(src('js/bottrades.js'), new RegExp(`'${KDX}': 'KOINDX'`));
  assert.match(src('js/dashboard.js'), new RegExp(`NAMES = \\{[^}]*'${KDX}': 'KOINDX'`));
});

test('the Owner panel pools KOINDX only under its official address (Carl, 2026-12-22)', () => {
  const window = {}; vm.runInNewContext(src('js/official-tokens.js'), { window });
  assert.ok(src('js/pools.js').includes(`const KOINDX_ID = '${window.OFFICIAL_TOKENS.koinos.find(t => t.sym === 'KOINDX').id}';`));
});

test('bot trades and bot dashboard name RLE', () => {
  assert.match(src('js/bottrades.js'), new RegExp(`'${RLE}': 'RLE'`));
  assert.match(src('js/dashboard.js'), new RegExp(`NAMES = \\{[^}]*'${RLE}': 'RLE'`));
});

test('"Not these": the look-alike ETH and two USDT on Koinos are listed, are never official, and get no Buy link', () => {
  const window = {}; vm.runInNewContext(src('js/official-tokens.js'), { window });
  const O = window.OFFICIAL_TOKENS;
  const fakes = { '15twURbNdh6S7GVXhqVs6MoZAhCfDSdoyd': 'ETH', '19WrWze3XAoMa3Mwqys4rJMP6emZX2wfpH': 'USDT', '14MjxccMUZrtBPXnNkuAC5MLtPev2Zsk3N': 'USDT' };
  for (const [id, sym] of Object.entries(fakes)) {
    const n = O.notThese.find(c => c.id === id);
    assert.ok(n, id);
    assert.strictEqual(n.net, 'koinos');
    assert.strictEqual(n.short, sym);
    assert.ok(!O.isOfficial('koinos', id), `${id} must not be official`);
    assert.strictEqual(O.buyLink(id), '');
  }
  assert.match(src('tokens.html'), /Look-alike tokens/);
});

test('official list: BUN and FLOUR (picture book) with their real addresses, 8 decimals, FLOUR marked as taxed', () => {
  const window = {}; vm.runInNewContext(src('js/official-tokens.js'), { window });
  const K = window.OFFICIAL_TOKENS.koinos;
  const bun = K.find(t => t.sym === 'BUN'), flour = K.find(t => t.sym === 'FLOUR');
  assert.strictEqual(bun.id, '1AzD8atS6Y7kg9BNpfvzMiZ2gpRigi6Anc');
  assert.strictEqual(flour.id, '13bm6b223bAnXrUfWHSpx6u3RR2eUs1zrb');
  assert.strictEqual(bun.dec, 8); assert.strictEqual(flour.dec, 8);
  assert.strictEqual(flour.taxBps, 200);
  assert.match(flour.note, /2% tax/);
  assert.strictEqual(K.filter(t => t.sym === 'BUN' || t.sym === 'FLOUR').length, 2);
});
