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

// ---- "even if the pool is launched with no tokens. Then the first deposit has no locks" (Carl, 2026-12-31)
const pools = read('js/pools.js');
const pick = re => { const m = pools.match(re); assert.ok(m, String(re)); return m[0]; };
const T = { KOIN: { sym: 'KOIN', id: 'koin', dec: 8 }, NEW: { sym: 'NEW', id: 'new', dec: 8 }, ODD: { sym: 'ODD', id: 'odd', dec: 8 } };
function page(who, LOCKS = [], POOLS = [], rules = L) {
  const code = [/const configTokens = [^\n]+/, /const siteIds = [^\n]+/, /const isLaunchPair = [^\n]+/, /const ownerOpened = [^\n]+/, /const baseWorth = p => \{[\s\S]*?\n  \};/, /const isDust = p => \{[\s\S]*?\n  \};/, /const lockState = p => \{[\s\S]*?\n  \};/, /const lockWarn = \(pair, id\) => \{[\s\S]*?\n  \};/, /const notLocked = [^\n]+/, /const guardedLaunch = [^\n]+/, /function launchGuard\(p, first\) \{[\s\S]*?\n  \}/].map(pick).join('\n');
  return new Function('window', 'T', 'CHAIN_KOIN', 'LOCKS', 'W', 'OWNER', 'POOLS', 'byId', `${code}\nreturn { launchGuard, guardedLaunch, notLocked, lockState, lockWarn };`)(
    { POOLS_CONFIG: { tokens: [T.KOIN] }, AFPLaunch: rules }, T, { KOIN: 1 }, LOCKS, { address: who }, 'OWNER', POOLS, id => Object.values(T).find(t => t.id === id));
}
const pool = (fee, koin, total) => ({ A: 'KOIN', B: 'NEW', fee, ra: BigInt(koin) * E8, rb: 5n, total: BigInt(total) });
const MARK = L.SETTINGS.launchFeeBps;

test("the owner's own pool: anyone makes the first deposit and later ones, any size, no lock", () => {
  for (const fee of [30, 100, 300]) {
    const p = page('someone');
    assert.doesNotThrow(() => p.launchGuard(pool(fee, 0, 0), true), 'left empty: a stranger may be first');
    assert.doesNotThrow(() => p.launchGuard(pool(fee, 1, 5000), false), 'one KOIN in it');
    assert.strictEqual(p.guardedLaunch(pool(fee, 1, 5000)), false, 'and swaps use it');
    assert.strictEqual(p.guardedLaunch(pool(fee, 0, 0)), true, 'an empty pool is never a swap route');
  }
});
test('a launch for someone else, made empty by the same owner wallet, keeps the minimum and the forever lock', () => {
  const p = page('someone');
  assert.throws(() => p.launchGuard(pool(MARK, 0, 0), true), /launch pool/);
  assert.throws(() => p.launchGuard(pool(MARK, 4999, 1000000), false), /launch pool/);
  assert.throws(() => p.launchGuard(pool(MARK, 20000, 1000000), false), /not locked/);
  assert.strictEqual(p.guardedLaunch(pool(MARK, 20000, 1000000)), true);
  const locked = page('someone', [lock(999000, Infinity)]);
  assert.doesNotThrow(() => locked.launchGuard(pool(MARK, 20000, 1000000), false), 'launched properly: anyone adds, no lock');
  assert.strictEqual(locked.guardedLaunch(pool(MARK, 20000, 1000000)), false);
});
test('the mark: only the Launch page makes it, and an unreadable fee counts as a launch', () => {
  for (const bad of [undefined, null, NaN, 0, -1, '100', 1.5]) assert.strictEqual(L.ownersPool(bad), false, String(bad));
  assert.strictEqual(L.ownersPool(100, { ...L.SETTINGS, launchFeeBps: undefined }), false, 'a broken setting opens nothing');
  const offered = [...read('index.html').match(/<select id="cFee">[\s\S]*?<\/select>/)[0].matchAll(/value="(\d+)"/g)].map(m => +m[1]);
  assert.ok(offered.length >= 3 && offered.every(f => f !== MARK && L.ownersPool(f)), 'the Owner page never offers the marked fee');
  assert.match(read('js/launch.js'), /const fee = L\(\)\.SETTINGS\.launchFeeBps;/);
  assert.match(pools, /if \(fee === mark && p\.fee !== mark\) throw new Error/, 'nor can another pool be changed to it by accident');
});
test("the Launch page sends people to the Pools page for the owner's own pool", () => {
  const info = (fee, total) => ({ exists: true, fee_bps: fee, total_shares: total });
  assert.deepStrictEqual([P.ownState(info(100, '0'), L.ownersPool), P.ownState(info(100, '9'), L.ownersPool), P.ownState(info(MARK, '0'), L.ownersPool), P.ownState({}, L.ownersPool)], ['own', 'live', null, null]);
  assert.strictEqual(P.launchStep({ ok: true, state: 'own' }).step, 'own');
  assert.strictEqual(P.launchStep({ ok: false, blocked: false, state: 'own' }).step, 'refuse', 'the token check still comes first');
});
test('the first depositor is told that the deposit sets the price', () => {
  assert.match(pools, /First deposit sets the price \(no price on chain to compare with\)/);
  assert.match(pools, /s\.first \? 'This is the first deposit: it sets the starting price\./);
  assert.match(pools, /const noRef = s\.first && !\(ref > 0\) \? `No price for/);
});

test("an own pool strangers may have filled: its buyers are told nothing is locked; a pool on Carl's list stays quiet", () => {
  const p = pool(100, 500, 1000000);
  assert.match(page('someone', [], [p]).lockWarn(['koin', 'new'], 'new'), /None of the NEW pool's liquidity is locked/);
  assert.strictEqual(page('someone', [], [p]).lockWarn(['koin', 'new'], 'koin'), '', 'selling it');
  assert.strictEqual(page('someone', [lock(999000, Infinity)], [p]).lockWarn(['koin', 'new'], 'new'), '', 'locked for good: nothing to say');
  const listed = { ...L, openedByOwner: (a, b) => L.openedByOwner(a, b, [{ a: 'new', b: 'koin' }]) };
  assert.strictEqual(page('someone', [], [p], listed).lockWarn(['koin', 'new'], 'new'), '');
});
test('an own pool of two tokens that are not on the site list is open too; a marked one never is', () => {
  const odd = fee => ({ A: 'NEW', B: 'ODD', fee, ra: 5n, rb: 5n, total: 5000n }), p = page('someone');
  assert.strictEqual(p.guardedLaunch(odd(100)), false); assert.doesNotThrow(() => p.launchGuard(odd(100), false));
  assert.strictEqual(p.guardedLaunch(odd(MARK)), true);
});
