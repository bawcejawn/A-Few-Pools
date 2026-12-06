// The pool lockout test (contracts/pool/deploy.js lockout-test) must give its test transaction enough mana room for the
// chain to run the pool's authorize on mainnet. With 0.1 KOIN the node answered "insufficient rc" (2026-12-06), which
// proves nothing either way. Static read only.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..', '..');
const src = fs.readFileSync(path.join(ROOT, 'contracts', 'pool', 'deploy.js'), 'utf8');

test('lockout-test sends its pool-paid test transaction with at least 1 KOIN of mana room', () => {
  const m = src.match(/const LOCKOUT_RC = '(\d+)'/);
  assert.ok(m, 'LOCKOUT_RC is defined');
  assert.ok(BigInt(m[1]) >= 100000000n, 'at least 1 KOIN');
  const body = src.slice(src.indexOf('async function poolCannotPay'), src.indexOf('async function verify('));
  assert.ok(/rcLimit: LOCKOUT_RC/.test(body) && !/rcLimit: '10000000'/.test(body));
});
