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

test('bot trades and bot dashboard name RLE', () => {
  assert.match(src('js/bottrades.js'), new RegExp(`'${RLE}': 'RLE'`));
  assert.match(src('js/dashboard.js'), new RegExp(`NAMES = \\{[^}]*'${RLE}': 'RLE'`));
});
