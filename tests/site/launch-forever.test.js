// Carl's launch rule (2026-12-31): a pool launched by someone else needs 10,000 KOIN on the base side, and that whole first
// deposit is locked forever. The owner opens pools with no minimum and no lock.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const read = f => fs.readFileSync(path.join(__dirname, '../..', f), 'utf8');
const L = require('../../js/launch-rules.js');
const P = require('../../js/launch.js');
const DAY = 86400000, NOW = Date.now(), E8 = 10n ** 8n;
const lock = (shares, days, o = {}) => ({ token_a: 'koin', token_b: 'new', shares: String(shares), start_ms: String(NOW - 1000), unlock_ms: days === Infinity ? '0' : String(NOW + days * DAY), lifetime: days === Infinity, ...o });
const open = (worth, locks, total = 1000000) => L.lockCoverage({ worth, total: String(total), locks, now: NOW }).covered;

test('the rule: 10,000 KOIN, all of it, forever', () => {
  assert.deepStrictEqual([L.SETTINGS.minKoin, L.SETTINGS.lockBps, L.SETTINGS.lockDays], [10000, 10000, Infinity]);
  assert.strictEqual(L.requiredLock(9999).ok, false);
  assert.match(L.requiredLock(9999).reason, /at least 10,000 KOIN/);
  assert.strictEqual(L.requiredLock(10000).reason, 'Lock all of it forever.');
  assert.deepStrictEqual(P.lockChoices(L.requiredLock(10000).days), [Infinity], 'the page offers no lock that ends');
});
test('the launch transaction locks every share it mints, for good', () => {
  const W = '1AWBxG97KSXZmeYKRTX8LnCRY9g3R8wjSU', K = '19GYjDBVXU7keLbYvMLazsGQn3GTWHjHkK', N = '1Q9o3uTa6L9XMFeUM5yfZyYuyGxn1ai2gx', X = '17JXKTCKbhAemkUnU7414frEXBj2X6DebR', S = '18FJuoSUyrEXjWjmYzTcfd4ANPwY2vrxjR';
  const p = P.planDeposit({ wallet: W, pool: X, base: K, token: N, amtBase: 10000n * E8, amtTok: 777n * E8, lockDays: L.requiredLock(10000).days, lockBps: L.SETTINGS.lockBps, shareLock: S, now: NOW });
  assert.strictEqual(p.locked, p.shares);
  assert.deepStrictEqual(p.calls.at(-1).args, { from: W, token_a: K, token_b: N, shares: p.shares.toString(), unlock_ms: '0', confirm_lifetime: true });
  assert.strictEqual(open(10000, [lock(p.shares, Infinity)], p.shares + 1000n), true, 'and that lock opens the pool');
});
test('only a forever lock opens a pool, never a long or an ended one', () => {
  assert.strictEqual(open(20000, [lock(1000000, 36000)]), false, 'almost 100 years');
  assert.strictEqual(open(20000, [lock(1000000, 366, { start_ms: String(NOW - 400 * DAY), unlock_ms: String(NOW - DAY) })]), false, 'ended');
  assert.strictEqual(open(20000, []), false);
  assert.strictEqual(open(20000, [lock(1000000, Infinity)]), true);
});
test('a launched pool stays open while the locked part is worth half the minimum, so holders can still sell after a price fall', () => {
  const l = [lock(1000000, Infinity)];
  assert.deepStrictEqual([10000, 5000, 4999].map(w => open(w, l)), [true, true, false]);
  assert.strictEqual(open(50000, [lock(100000, Infinity)]), true, 'others added nine times as much, free to leave');
  assert.strictEqual(open(49000, [lock(100000, Infinity)]), false);
  assert.strictEqual(P.poolState({ exists: true, total_shares: '5', reserve_a: '500000000000', reserve_b: '5' }, 1), 'live');
  assert.strictEqual(P.poolState({ exists: true, total_shares: '5', reserve_a: '499900000000', reserve_b: '5' }, 1), 'dust');
});
// the Launch page's own code
function depositState(wallet, amount) {
  const src = read('js/launch.js'), a = src.indexOf('  function depositState()'), b = src.indexOf('  function paintDeposit()');
  assert.ok(a > 0 && b > a);
  const A = () => ({ T: { KOIN: { id: 'koin', sym: 'KOIN' } }, wallet, toRaw: (v, d) => BigInt(Math.round(Number(v) * 10 ** d)), fromRaw: (v, d) => Number(v) / 10 ** d, chainKoin: () => 1, chainKoinDepth: () => Infinity });
  const $ = id => ({ value: { lnAmtBase: amount, lnAmtTok: '5' }[id] });
  return new Function('A', '$', 'L', 'CFG', 'S', 'baseTok', 'koinWorth', `${src.slice(a, b)}\nreturn depositState();`)(A, $, () => L, { owner: 'OWNER' }, { base: 'koin', token: 'new', tok: { dec: 8 } }, () => ({ sym: 'KOIN', id: 'koin', dec: 8 }), P.koinWorth);
}
test('the owner has no minimum and no lock; everyone else has both, a missing wallet too', () => {
  assert.deepStrictEqual([depositState('OWNER', '1').need.ok, depositState('OWNER', '1').need.days], [true, 0]);
  for (const who of ['someone', '', undefined]) {
    assert.strictEqual(depositState(who, '9999').need.ok, false, String(who));
    assert.deepStrictEqual([depositState(who, '10000').need.ok, depositState(who, '10000').need.days], [true, Infinity]);
  }
});
test('the page says it plainly, also that the fees stay locked', () => {
  const h = read('index.html');
  assert.match(h, /at least 10,000 KOIN on the base side plus the other token, and it is locked forever: it can never be taken out again, and neither can the trading fees it collects/);
  assert.doesNotMatch(h, /5,000 KOIN|80% of it/);
  assert.match(read('js/launch.js'), /you can never take \$\{need\.bps === 10000 \? 'it' : 'that part'\} out again, nor the trading fees it collects/);
});
test("the price check of A Few Pools' own pools keeps its own depth line", () => {
  assert.strictEqual(L.SETTINGS.refDepthKoin, 2500);
  assert.match(read('js/pools.js'), /CHAIN_DEPTH\[p\.B\] \|\| 0\) >= window\.AFPLaunch\.SETTINGS\.refDepthKoin\)/);
});
