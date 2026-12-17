// AB-071: a launched pool counts as "not launched properly" (the Pools page sends people to the Launch page) until
// its site-token side is worth the Launch minimum (1,000 KOIN), not just 1 whole token.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const src = fs.readFileSync(path.join(__dirname, '../../js/pools.js'), 'utf8');

const KOIN = '19GYjDBVXU7keLbYvMLazsGQn3GTWHjHkK', UP = '1BTQCpospHJRA7VAtZ4wvitdcqYCvkwBCD', TOK = '1LaunchLaunchLaunchLaunchLaunch11';
function isDustWith(chainKoin) {
  const pick = (re) => { const m = src.match(re); assert.ok(m, 'found ' + re); return m[0]; };
  const code = [pick(/const configTokens = [^\n]+/), pick(/const siteIds = [^\n]+/), pick(/const isDust = p => \{[\s\S]*?\n  \};/)].join('\n');
  const window = { OFFICIAL_TOKENS: { koinos: [{ id: KOIN }, { id: UP }] }, POOLS_CONFIG: { tokens: [] }, AFPLaunch: { SETTINGS: { minKoin: 1000 } } };
  const T = { KOIN: { id: KOIN, dec: 8 }, UP: { id: UP, dec: 8 }, LNCH: { id: TOK, dec: 8 } };
  return new Function('window', 'T', 'CHAIN_KOIN', `${code}\nreturn isDust;`)(window, T, chainKoin);
}
const E8 = 10n ** 8n;
const pool = (A, siteWhole) => ({ A, B: 'LNCH', ra: BigInt(siteWhole) * E8, rb: 10n ** 12n, total: 10n ** 6n });

test('AB-071: a launch pool seeded from outside with 2 (or 999) KOIN is still guarded; 1,000 KOIN is a real launch', () => {
  const d = isDustWith({ KOIN: 1 });
  assert.strictEqual(d(pool('KOIN', 2)), true);
  assert.strictEqual(d(pool('KOIN', 999)), true);
  assert.strictEqual(d(pool('KOIN', 1000)), false);
  assert.strictEqual(d(pool('KOIN', 50000)), false);
});

test('AB-071: a non-KOIN site base counts at its chain KOIN price; with no price the pool stays guarded', () => {
  assert.strictEqual(isDustWith({ KOIN: 1, UP: 0.1 })(pool('UP', 5000)), true, '5,000 UP at 0.1 KOIN = 500 KOIN');
  assert.strictEqual(isDustWith({ KOIN: 1, UP: 0.1 })(pool('UP', 20000)), false, '20,000 UP = 2,000 KOIN');
  assert.strictEqual(isDustWith({ KOIN: 1 })(pool('UP', 1e9)), true, 'no chain price: guarded (fail closed)');
});
