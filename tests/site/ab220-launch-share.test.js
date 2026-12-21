// AB-220: a launch pool that needs a lock counts as launched only when most of ALL its liquidity is locked, with time
// left; the KOIN worth locked alone is not enough. AB-214: every lock the contract holds is read, however many.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const read = f => fs.readFileSync(path.join(__dirname, '../..', f), 'utf8');
const L = require('../../js/launch-rules.js');
const P = require('../../js/launch.js');
const src = read('js/pools.js');
const DAY = 86400000, NOW = Date.now();
// a lock made `ago` days ago for `days` days
const lock = (shares, days, ago = 0, o = {}) => ({ token_a: 'koin', token_b: 'new', shares: String(shares), start_ms: String(NOW - ago * DAY - 60000), unlock_ms: days === Infinity ? '0' : String(NOW - ago * DAY - 60000 + days * DAY), lifetime: days === Infinity, ...o });
const cov = (worth, locks, total = 1000000) => L.lockCoverage({ worth, total: String(total), locks, now: NOW });

test('a small lifetime lock does not open a pool whose other liquidity can be pulled', () => {
  assert.strictEqual(cov(7500, [lock(133000, Infinity)]).covered, false, '7,500 KOIN pool, 997 KOIN worth locked for good');
  assert.strictEqual(cov(9999, [lock(99100, Infinity)]).covered, false, '9,999 KOIN pool, 991 KOIN worth locked for good');
  assert.strictEqual(cov(9999, [lock(790000, Infinity)]).covered, false, '79% locked');
  assert.match(cov(9999, [lock(790000, Infinity)]).reason, /Only 79% of its liquidity is locked; the launch rule needs 80%/);
  assert.strictEqual(cov(9999, [lock(799999, Infinity)]).covered, false, 'one share short of 80%');
  assert.strictEqual(cov(9999, [lock(800000, Infinity)]).covered, true, 'exactly 80%');
});
test('only locks long enough for the step count toward the share', () => {
  assert.strictEqual(cov(9000, [lock(400000, 365), lock(600000, 30)]).covered, false, '40% (3,600 KOIN worth) for a year, the rest for only 30 days');
  assert.strictEqual(cov(3000, [lock(400000, 365), lock(500000, Infinity)]).covered, true, 'both long enough: 90%');
});
test('time left: a lock about to end no longer counts, a normal one counts until its last week', () => {
  assert.strictEqual(cov(8000, [lock(999000, 90, 0)]).covered, true, 'new');
  assert.strictEqual(cov(8000, [lock(999000, 90, 40)]).covered, true, 'honest launch, 50 days left');
  assert.strictEqual(cov(8000, [lock(999000, 90, 82)]).covered, true, '8 days left');
  const last = cov(8000, [lock(999000, 90, 84)]);
  assert.strictEqual(last.covered, false, '6 days left'); assert.match(last.reason, /ends in less than 7 days/);
  assert.strictEqual(cov(1500, [lock(999000, Infinity, 900)]).covered, true, 'a lifetime lock never runs out');
});
test('honest launches at every step still open', () => {
  for (const [koin, days] of [[1000, Infinity], [2500, 365], [5000, 180], [7500, 90], [9999, 90]]) {
    const minted = P.firstShares(BigInt(koin) * 100000000n, 10n ** 14n);
    assert.strictEqual(L.lockCoverage({ worth: koin, total: String(minted + 1000n), locks: [lock(minted, days)], now: NOW }).covered, true, `${koin} KOIN, ${days} days`);
  }
  assert.strictEqual(cov(10000, []).covered, true, '10,000 KOIN or more needs no lock');
});
test('a broken setting never loosens the rule', () => {
  const good = { worth: 9500, total: '1000000', locks: [lock(900000, 90)], now: NOW };
  assert.strictEqual(L.lockCoverage(good).covered, true, '90% locked for 90 days');
  for (const bad of [{ minLockedBps: undefined }, { minLockedBps: 0 }, { minLockedBps: 20000 }, { minDaysLeft: undefined }]) {
    assert.strictEqual(L.lockCoverage(good, { ...L.SETTINGS, ...bad }).covered, false, JSON.stringify(bad));
  }
});

// ---- the Pools page's own functions
const pick = re => { const m = src.match(re); assert.ok(m, String(re)); return m[0]; };
const T = { KOIN: { sym: 'KOIN', id: 'koin', dec: 8 }, NEW: { sym: 'NEW', id: 'new', dec: 8 }, UP: { sym: 'UP', id: 'up', dec: 8 } };
const FNS = [/const configTokens = [^\n]+/, /const siteIds = [^\n]+/, /const isLaunchPair = [^\n]+/, /const baseWorth = p => \{[\s\S]*?\n  \};/, /const isDust = p => \{[\s\S]*?\n  \};/, /const lockState = p => \{[\s\S]*?\n  \};/, /const notLocked = [^\n]+/, /const guardedLaunch = [^\n]+/];
function pageFns(LOCKS, { px = { KOIN: 1 }, depth = { KOIN: Infinity }, who = '1Someone', extra = [] } = {}) {
  const code = [...FNS, ...extra].map(pick).join('\n');
  return new Function('window', 'T', 'CHAIN_KOIN', 'CHAIN_DEPTH', 'LOCKS', 'W', 'OWNER', `${code}\nreturn { guardedLaunch, notLocked, lockRoomGuard: typeof lockRoomGuard === 'undefined' ? null : lockRoomGuard };`)(
    { POOLS_CONFIG: { tokens: [T.KOIN, T.UP] }, AFPLaunch: L }, T, px, depth, LOCKS, { address: who }, '1Owner');
}
const pool = (base, whole, total = 1000000) => ({ A: base, B: 'NEW', ra: BigInt(whole) * 100000000n, rb: 5n, total: BigInt(total) });

test('Pools page: the partly locked pool stays guarded, the honest one is open', () => {
  assert.strictEqual(pageFns([lock(133000, Infinity)]).guardedLaunch(pool('KOIN', 7500)), true);
  assert.strictEqual(pageFns([lock(999000, 90)]).guardedLaunch(pool('KOIN', 7500)), false);
});
test('a base token other than KOIN is worth at most the KOIN in the pool that priced it', () => {
  const up = [{ ...lock(999000, 90), token_a: 'up' }], p = pool('UP', 100000); // 100,000 UP at 0.2 KOIN = 20,000 KOIN on paper
  assert.strictEqual(pageFns([], { px: { KOIN: 1, UP: 0.2 }, depth: { UP: 50000 } }).guardedLaunch(p), false, 'a deep pool backs the price: 20,000 KOIN, no lock needed');
  assert.strictEqual(pageFns([], { px: { KOIN: 1, UP: 0.2 }, depth: { UP: 8000 } }).guardedLaunch(p), true, 'priced by a pool with 8,000 KOIN: counts as 8,000, so it needs a lock');
  assert.strictEqual(pageFns(up, { px: { KOIN: 1, UP: 0.2 }, depth: { UP: 8000 } }).guardedLaunch(p), false, 'and is open with that lock');
  assert.strictEqual(pageFns(up, { px: { KOIN: 1, UP: 0.2 }, depth: { UP: 500 } }).guardedLaunch(p), true, 'priced by a tiny pool: guarded');
  assert.strictEqual(pageFns(up, { px: { KOIN: 1, UP: 0.2 }, depth: {} }).guardedLaunch(p), true, 'depth unknown: guarded');
});
test('a deposit that would bring the locked share under the rule is refused; a small one, a site pair and the owner are not', () => {
  const extra = [/function lockRoomGuard\(p, added\) \{[\s\S]*?\n  \}/];
  const f = pageFns([lock(1000000, 90)], { extra }).lockRoomGuard, p = pool('KOIN', 7600);
  assert.doesNotThrow(() => f(p, 200000n), '1,000,000 of 1,200,000 = 83% locked');
  assert.throws(() => f(p, 260000n), /too big for this launch pool[\s\S]*Only 79\.3% [\s\S]*Nothing was sent/);
  assert.doesNotThrow(() => f(p, 400000n), 'the pool reaches 10,000 KOIN: no lock needed');
  assert.doesNotThrow(() => pageFns([lock(1000000, 90)], { extra, who: '1Owner' }).lockRoomGuard(p, 260000n));
  assert.doesNotThrow(() => f({ A: 'KOIN', B: 'UP', ra: 1n, rb: 1n, total: 1n }, 100n), 'a site pair has no launch rule');
  assert.match(src, /launchGuard\(s\.p, s\.first\);\s*if \(!s\.first\) lockRoomGuard\(s\.p, s\.minted\);/);
  assert.match(src, /launchGuard\(z\.p, false\);\s*lockRoomGuard\(z\.p, z\.shares\);/);
});

// ---- AB-214: loadLocks against a fake Share lock contract
function lockPage(chain) {
  const calls = [];
  class Contract { constructor() { this.functions = {
    get_settings: async () => ({ result: { pool: 'POOL', next_id: String(chain.next) } }),
    get_locks: async ({ start, limit }) => {
      calls.push(Number(start));
      if (chain.fail && chain.fail(Number(start))) throw new Error('node down');
      const n = Math.max(0, Math.min(limit, chain.real - Number(start))); // real: the ids this node knows
      return { result: { locks: Array.from({ length: n }, (_, i) => ({ id: String(Number(start) + i) })) } };
    } }; } }
  const clock = { t: 1e12 };
  const a = src.indexOf('  let LOCKS = null, LOCKS_AT = 0;'), b = src.indexOf("  // -> null when the pool needs no lock check");
  assert.ok(a > 0 && b > a);
  const f = new Function('window', 'CFG', 'CONTRACT', 'Contract', 'provider', 'Date', 'console', `${src.slice(a, b)}\nreturn { loadLocks, get: () => LOCKS };`)(
    { AFPLaunchPage: { openShareLock: x => x }, SHARELOCK_ABI: {} }, { shareLock: 'LOCK' }, 'POOL', Contract, {}, { now: () => clock.t }, { warn() {} });
  return { ...f, calls, clock };
}
const ids = p => p.get().map(l => Number(l.id)).sort((x, y) => x - y);

test('AB-214: every lock is read, also past id 5,000', async () => {
  const chain = { next: 12346, real: 12346 }, p = lockPage(chain);
  await p.loadLocks();
  assert.deepStrictEqual(ids(p), Array.from({ length: 12345 }, (_, i) => i + 1));
  assert.strictEqual(new Set(p.calls).size, p.calls.length, 'each page read once');
});
test('AB-214: later refreshes read only the newest pages and see new locks', async () => {
  const chain = { next: 12346, real: 12346 }, p = lockPage(chain);
  await p.loadLocks(); p.calls.length = 0;
  await p.loadLocks(); assert.strictEqual(p.calls.length, 0, 'nothing within 5 minutes');
  p.clock.t += 301000; chain.next = chain.real = 12401;
  await p.loadLocks();
  assert.ok(p.calls.length <= 4, 'only the newest pages: ' + p.calls);
  assert.strictEqual(p.get().length, 12400);
});
test('AB-214: a read that fails part way goes on from there; a short answer is never taken as the end', async () => {
  const chain = { next: 12346, real: 12346, fail: s => s > 6000 }, p = lockPage(chain);
  await assert.rejects(p.loadLocks(), /node down/); assert.strictEqual(p.get(), null, 'not complete: no launch pool counts as locked yet');
  p.calls.length = 0; chain.fail = null; await p.loadLocks();
  assert.ok(Math.min(...p.calls) > 5000, 'the pages already read are kept'); assert.strictEqual(p.get().length, 12345);
  const lag = lockPage({ next: 500, real: 120 });
  await assert.rejects(lag.loadLocks(), /came back short/); assert.strictEqual(lag.get(), null);
  const huge = lockPage({ next: 1e15, real: 10 });
  await assert.rejects(huge.loadLocks(), /came back short/); assert.ok(huge.calls.length <= 6, 'a nonsense next_id does not run on');
});
