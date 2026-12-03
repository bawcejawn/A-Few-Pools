// Every KOIN "Max" keeps enough KOIN unspent for the transaction's mana: KOIN used as mana can't move until it
// refills, and measured mainnet swaps use ~2.8-3.5 KOIN of mana (the site's per-transaction limit is 5 KOIN).
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const ROOT = path.join(__dirname, '..', '..');
const src = f => fs.readFileSync(path.join(ROOT, f), 'utf8');

test('one mana reserve: 5 KOIN, the same as the normal per-transaction mana limit', () => {
  const p = src('js/pools.js');
  assert.match(p, /const MANA_KEEP = 5;/);
  assert.match(p, /rc_limit: String\(Math\.min\(rc, opts\.rcMax > 5e8 \? Math\.min\(opts\.rcMax, 30e8\) : 5e8\)\)/, 'the normal limit is 5 KOIN');
  assert.match(src('js/wallet.js'), /const MANA_BUFFER = 5;/);
});

test('swap box KOIN Max keeps the reserve', () => {
  assert.match(src('js/swap.js'), /if \(FROM === KOIN\) \{ const m = A\(\)\.toRaw\(Math\.max\(0, \(Number\(A\(\)\.W\.mana\) \|\| 0\) - \(A\(\)\.MANA_KEEP \|\| 5\)\)\.toFixed\(8\)\); if \(m < x\) x = m; \}/);
  assert.ok(!/W\.mana - 1\.5/.test(src('js/swap.js')), 'the old 1.5 KOIN reserve is gone');
});

test('liquidity Max keeps the reserve when the token is KOIN', () => {
  assert.match(src('js/pools.js'), /if \(sym === 'KOIN'\) \{ const m = toRaw\(String\(Math\.max\(0, \(Number\(W\.mana\) \|\| 0\) - MANA_KEEP\)\.toFixed\(8\)\)\); if \(m < x\) x = m; \}/);
});

test('the reserve maths: 100 KOIN with 100 mana leaves 95 to spend; with 3 mana, nothing', () => {
  const toRaw = x => BigInt(Math.round(parseFloat(x) * 1e8));
  const max = (bal, mana) => { let x = bal; const m = toRaw(String(Math.max(0, mana - 5).toFixed(8))); if (m < x) x = m; return x; };
  assert.strictEqual(max(100n * 10n ** 8n, 100), 95n * 10n ** 8n);
  assert.strictEqual(max(100n * 10n ** 8n, 3), 0n);
  assert.strictEqual(max(10n * 10n ** 8n, 100), 10n * 10n ** 8n, 'plenty of mana: the whole balance');
});
