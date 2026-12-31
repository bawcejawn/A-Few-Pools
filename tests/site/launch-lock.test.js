// AB-117: a launch pool worth less than the no-lock amount counts as launched only when the Share lock's issued locks
// meet the launch rule; otherwise the Pools page keeps it guarded (no deposits, no routed swaps, "Not locked").
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const L = require('../../js/launch-rules.js');
const root = path.join(__dirname, '..', '..');
const read = f => fs.readFileSync(path.join(root, f), 'utf8');
const DAY = 86400000, now = Date.now();
const lock = (shares, days, o = {}) => Object.assign({ shares: String(shares), start_ms: String(now - DAY), unlock_ms: days === Infinity ? '0' : String(now - DAY + days * DAY), lifetime: days === Infinity }, o);
const DATED = { ...L.SETTINGS, minKoin: 5000, lockBps: 8000, lockDays: 365 }; // a dated rule, still possible by settings (launch-forever.test.js has today's)
const cov = (worth, locks, total = 1000, s = DATED) => L.lockCoverage({ worth, total: String(total), locks, now }, s);

test('lockCoverage: the launch rule from the issued locks', () => {
  assert.strictEqual(cov(7500, []).covered, false, 'seeded straight from a wallet with no lock (the audit attack)');
  assert.strictEqual(cov(50000, []).covered, false, 'also a big one');
  assert.strictEqual(cov(7500, [lock(800, 365)]).covered, true, '80% locked for 12 months');
  assert.strictEqual(cov(7500, [lock(800, Infinity)]).covered, true, 'or for good');
  assert.strictEqual(cov(7500, [lock(1000, 300)]).covered, false, '300 days is too short');
  assert.strictEqual(cov(7500, [lock(800, 364.99)]).covered, false, 'a little short is short: the Launch page adds two days itself');
  assert.strictEqual(cov(7500, [lock(800, (Number(require('../../js/launch.js').unlockMs(365, now)) - now) / DAY)]).covered, true, 'the page lock itself');
  assert.strictEqual(cov(7500, [lock(1000, 365, { start_ms: String(now + DAY), unlock_ms: String(now + 366 * DAY) })]).covered, false, 'a lock that starts in the future does not count');
  assert.strictEqual(cov(7500, [lock(5000, Infinity)]).covered, false, 'more shares than the pool has: ignored');
  assert.strictEqual(cov(7500, [lock(1000, Infinity)], 0).covered, false, 'an empty pool is never covered');
  assert.strictEqual(cov(7500, [lock(1000, 365, { withdrawn: true })]).covered, false, 'a withdrawn lock does not count');
  // the Launch page locks 80% (rounded up) of firstShares = isqrt(a*b) - 1000 (the pool keeps 1,000 shares for good)
  const P = require('../../js/launch.js');
  for (const koin of [5000, 9999, 50000]) {
    const minted = P.firstShares(BigInt(koin) * 100000000n, 1000000n * 100000000n);
    assert.strictEqual(L.lockCoverage({ worth: koin, total: String(minted + 1000n), locks: [lock((minted * 8000n + 9999n) / 10000n, 365)], now }, DATED).covered, true, `${koin} KOIN launch`);
  }
});

test('pairLocks: either token order, other pairs left out', () => {
  const ls = [{ token_a: 'a', token_b: 'b' }, { token_a: 'b', token_b: 'a' }, { token_a: 'a', token_b: 'c' }, null];
  assert.strictEqual(L.pairLocks(ls, 'a', 'b').length, 2);
  assert.strictEqual(L.pairLocks(ls, 'c', 'a').length, 1);
});

// the Pools page functions themselves, with a fake chain state
function poolsFns(LOCKS, chainKoin = { KOIN: 1 }) {
  const src = read('js/pools.js');
  const pick = re => { const m = src.match(re); assert.ok(m, String(re)); return m[0]; };
  const code = [pick(/const configTokens = [^\n]+/), pick(/const siteIds = [^\n]+/), pick(/const isLaunchPair = [^\n]+/), pick(/const baseWorth = p => \{[\s\S]*?\n  \};/), pick(/const ownerOpened = [^\n]+/), pick(/const isDust = p => \{[\s\S]*?\n  \};/),
    pick(/const lockState = p => \{[\s\S]*?\n  \};/), pick(/const notLocked = [^\n]+/), pick(/const guardedLaunch = [^\n]+/)].join('\n');
  const T = { KOIN: { sym: 'KOIN', id: 'koin', dec: 8 }, NEW: { sym: 'NEW', id: 'new', dec: 8 }, UP: { sym: 'UP', id: 'up', dec: 8 } };
  const window = { POOLS_CONFIG: { tokens: [T.KOIN, T.UP] }, AFPLaunch: L };
  return new Function('window', 'T', 'CHAIN_KOIN', 'LOCKS', `${code}\nreturn { notLocked, guardedLaunch, lockState };`)(window, T, chainKoin, LOCKS);
}
const pool = (koin, total = 1000) => ({ A: 'KOIN', B: 'NEW', ra: BigInt(Math.round(koin * 1e8)), rb: 5n, total: BigInt(total) });
const own = l => Object.assign(l, { token_a: 'koin', token_b: 'new' });

test('Pools page: unlocked launch pools are guarded, locked ones open', () => {
  const closed = poolsFns(null);
  assert.strictEqual(closed.guardedLaunch(pool(7500)), true, 'lock contract closed: no launch pool counts as locked');
  assert.strictEqual(closed.notLocked(pool(7500)), true);
  assert.strictEqual(closed.guardedLaunch(pool(12000)), true, 'a big one too: every launch needs the lock');
  assert.strictEqual(closed.guardedLaunch({ ...pool(7500), own: 990n }), true, 'shares held by the owner prove nothing: anyone can send them');
  assert.strictEqual(closed.guardedLaunch({ A: 'KOIN', B: 'UP', ra: 1n, rb: 1n, total: 1n }), false, 'a pair of site tokens is never a launch pool');
  const open = poolsFns([own(lock(1000, Infinity))]);
  assert.strictEqual(open.guardedLaunch(pool(7500)), false, 'whole deposit locked for good: open');
  const other = poolsFns([Object.assign(lock(1000, Infinity), { token_a: 'koin', token_b: 'up' })]);
  assert.strictEqual(other.guardedLaunch(pool(7500)), true, "another pair's lock does not count");
  assert.strictEqual(open.guardedLaunch(pool(2499)), true, 'dust stays guarded');
});

test('fail closed: no rules file, or no official side to value', () => {
  const src = read('js/pools.js');
  const pick = re => src.match(re)[0];
  const code = [pick(/const configTokens = [^\n]+/), pick(/const siteIds = [^\n]+/), pick(/const isLaunchPair = [^\n]+/), pick(/const baseWorth = p => \{[\s\S]*?\n  \};/), pick(/const ownerOpened = [^\n]+/), pick(/const isDust = p => \{[\s\S]*?\n  \};/),
    pick(/const lockState = p => \{[\s\S]*?\n  \};/), pick(/const notLocked = [^\n]+/)].join('\n');
  const T = { KOIN: { sym: 'KOIN', id: 'koin', dec: 8 }, NEW: { sym: 'NEW', id: 'new', dec: 8 }, ODD: { sym: 'ODD', id: 'odd', dec: 8 } };
  const f = w => new Function('window', 'T', 'CHAIN_KOIN', 'LOCKS', `${code}\nreturn notLocked;`)(w, T, { KOIN: 1 }, null);
  assert.strictEqual(f({ POOLS_CONFIG: { tokens: [T.KOIN] } })(pool(7500)), true, 'launch-rules.js missing: not locked');
  assert.strictEqual(f({ POOLS_CONFIG: { tokens: [T.KOIN] }, AFPLaunch: L })({ A: 'NEW', B: 'ODD', ra: 5n, rb: 5n, total: 5n }), true, 'no official side: not locked');
});

test('the guard is used: deposits, swap routing, the list and the Launch page', () => {
  const p = read('js/pools.js'), s = read('js/swap.js'), l = read('js/launch.js');
  assert.match(p, /if \(W\.address !== OWNER && notLocked\(p\)\) throw new Error\('This launch pool is not locked/);
  assert.match(p, /if \(st\.pool !== CONTRACT\) \{ LOCKS = null;/, 'locks of a lock contract for another pool are not counted');
  assert.match(p, /get_locks\(\{ start: String\(start\), limit: 50 \}\)/, 'locks come from get_locks, never get_pair_total (AB-105)');
  assert.doesNotMatch(p, /get_pair_total/);
  assert.match(p, /window\.AFP = \{[^\n]*guardedLaunch, notLocked, lockState,/);
  assert.match(p, />Not locked<\/span>/);
  assert.match(s, /if \(A\(\)\.guardedLaunch && A\(\)\.guardedLaunch\(p\)\) continue;/);
  assert.match(s, /code: 'unlocked'/, 'the no-route message names the real reason');
  assert.match(l, /S\.lock && !S\.lock\.covered/);
});
