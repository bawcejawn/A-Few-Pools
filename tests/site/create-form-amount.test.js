// Create a pool (Owner page): the second amount is filled in from the chain price. Switching to a token without a price must
// not leave the amount worked out for the token before (found 2026-12-30). And a KOINDX pool needs no list to be open.
const test = require('node:test');
const assert = require('node:assert');
const src = require('fs').readFileSync(require('path').join(__dirname, '../../js/pools.js'), 'utf8');
test('switching to a token with no price clears the filled-in amount; a typed amount stays then', () => {
  const el = { cPx: {}, cAmtA: { value: '100' }, cAmtB: { value: '' } }; let px = 0.000006;
  const from = src.indexOf("const cPrice = "), code = src.slice(src.indexOf('\n', from), src.indexOf("for (const id of ['cA', 'cB']) $(id).addEventListener('change', cFill)"));
  const cFill = new Function('$', 'cPrice', 'fmt', 'document', 'cLabel', code + ' return cFill;')(id => el[id], () => px, String, {}, () => {});
  cFill(); assert.strictEqual(el.cAmtB.value, '0.0006');
  px = 0; cFill(); assert.strictEqual(el.cAmtB.value, '');
  el.cAmtB.value = '1390'; cFill(); assert.strictEqual(el.cAmtB.value, '1390');
});
test('a KOIN/KOINDX pool is not a launch pool: open to deposits and swaps however small, with no list to edit', () => {
  global.window = global.window || {}; require('../../js/official-tokens.js');
  const KOIN = '19GYjDBVXU7keLbYvMLazsGQn3GTWHjHkK', KDX = '1DdERbxQte8XCwLQT8KVDyq1NJo5EGhpdg';
  const parts = [/const configTokens = [^\n]+/, /const siteIds = [^\n]+/, /const isLaunchPair = [^\n]+/].map(r => src.match(r)[0]).join('\n');
  const launch = id => new Function('window', 'T', parts + " return isLaunchPair({ A: 'KOIN', B: 'X' });")({ OFFICIAL_TOKENS: window.OFFICIAL_TOKENS, POOLS_CONFIG: { tokens: [{ id: KOIN }] } }, { KOIN: { id: KOIN }, X: { id } });
  assert.strictEqual(launch(KDX), false);
  assert.strictEqual(launch('1Q9o3uTa6L9XMFeUM5yfZyYuyGxn1ai2gx'), true, 'another token named the same still is one');
});
