// AB-006: a first deposit must ask for exactly the shares an EMPTY pool mints (so a front-run deposit makes it
// cancel), the pool must be re-checked as empty right before signing, and the owner panel creates a pool and
// makes its first deposit in ONE transaction.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const s = fs.readFileSync(path.join(__dirname, '..', '..', 'js', 'pools.js'), 'utf8');

test('first-deposit minimum is floor(sqrt(a*b)) - 1000, the exact amount an empty pool mints', () => {
  const src = s.match(/const isqrt = [^\n]+\n\s*const firstShares = [^\n]+/)[0];
  const { firstShares } = new Function(src + '; return { firstShares };')();
  assert.strictEqual(firstShares(1n * 10n ** 8n, 3000n * 10n ** 8n), 5477224575n, 'same value the contract test expects');
  assert.strictEqual(firstShares(1000n, 1000n), 0n, 'too small: no shares, the site refuses');
  assert.ok(/minShares: first \? minted :/.test(s), 'first deposits send the exact minimum, not 1');
  assert.ok(!/: 1n \};\s*\n\s*}\s*\n\s*function renderAdd/.test(s), 'no min_shares of 1 for first deposits');
});

test('a first deposit re-reads the pool right before signing and refuses if it is no longer empty', () => {
  assert.ok(/if \(s\.first\) \{[\s\S]{0,400}get_pool[\s\S]{0,300}total_shares[\s\S]{0,200}no longer empty/.test(s));
});

test('the owner panel creates the pool and makes the first deposit in one transaction', () => {
  const m = s.match(/await send\(\[\s*await op\(pool, 'create_pool'[\s\S]*?\], `Create pool/);
  assert.ok(m, 'create_pool is sent together with other operations');
  assert.ok(/'add_liquidity'/.test(m[0]) && /min_shares: minShares/.test(m[0]), 'the same transaction adds the first liquidity with the exact minimum');
});
