// AB-220 with a dated launch rule (80% of 5,000 KOIN for at least 12 months, as in Carl's rule of 2026-12-21); later liquidity is
// free, so the page shows how much of ALL the pool is locked and warns a buyer when it is little. AB-214: every lock the
// contract holds is read, however many.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const read = f => fs.readFileSync(path.join(__dirname, '../..', f), 'utf8');
const RULES = require('../../js/launch-rules.js');
// the lock rules with a dated lock (the numbers of 2026-12-21): the code still supports them through its settings. Today's
// rule (10,000 KOIN, all of it, forever) is tested in launch-forever.test.js
const DATED = Object.freeze({ ...RULES.SETTINGS, minKoin: 5000, lockBps: 8000, lockDays: 365 });
const L = { ...RULES, SETTINGS: DATED, openFloor: (s = DATED) => RULES.openFloor(s), requiredLock: (k, s = DATED) => RULES.requiredLock(k, s), lockCoverage: (q, s = DATED) => RULES.lockCoverage(q, s) };
const P = require('../../js/launch.js');
const src = read('js/pools.js');
const DAY = 86400000, NOW = Date.now();
// a lock made `ago` days ago for `days` days
const lock = (shares, days, ago = 0, o = {}) => ({ token_a: 'koin', token_b: 'new', shares: String(shares), start_ms: String(NOW - ago * DAY - 60000), unlock_ms: days === Infinity ? '0' : String(NOW - ago * DAY - 60000 + days * DAY), lifetime: days === Infinity, ...o });
const cov = (worth, locks, total = 1000000) => L.lockCoverage({ worth, total: String(total), locks, now: NOW });

test('a tiny lock, or a short one, never opens a pool', () => {
  assert.strictEqual(cov(37500, [lock(1, Infinity)]).covered, false, 'one share locked for good');
  assert.strictEqual(cov(37500, [lock(50000, Infinity)]).covered, false, '1,875 KOIN worth: under half of what a minimum launch locks');
  assert.strictEqual(cov(37500, [lock(1000000, 90)]).covered, false, 'everything, but for 90 days');
  assert.strictEqual(cov(250000, []).covered, false, 'no size goes without the lock');
});
test('what is locked now is told as a share of ALL the liquidity', () => {
  const c = cov(37500, [lock(133000, 365)]);
  assert.strictEqual(c.covered, true, 'launched with 5,000 KOIN, 32,500 added later without a lock: allowed');
  assert.strictEqual(c.pct, 13); assert.ok(Math.abs(c.until - (NOW - 60000 + 365 * DAY)) < 1000);
  assert.match(L.lockWarning('NEW', c, NOW), /^Only 13% of the NEW pool's liquidity is locked \(most of it until .*The rest can be taken out at any time/);
  assert.match(L.lockWarning('NEW', cov(37500, [lock(133000, Infinity)]), NOW), /\(for good\)/);
  assert.strictEqual(L.lockWarning('NEW', cov(37500, [lock(800000, 365)]), NOW), '', 'most of it locked: nothing to say');
  assert.match(L.lockWarning('NEW', cov(37500, [lock(800000, 365, 350)]), NOW), /ends soon: 80%/, 'time left counts, not only the length');
  assert.strictEqual(cov(37500, [lock(400000, 365), lock(400000, Infinity)]).pct, 80, 'locks add up'); 
  assert.strictEqual(cov(37500, [lock(799999, 365)]).pct, 79, 'rounded down, never up');
});
test('after the 12 months: the pool stays open (nobody is stuck on the site), shown as not locked, buyers warned', () => {
  for (const o of [{}, { withdrawn: true }]) {
    const c = cov(37500, [lock(800000, 365, 400, o)]);
    assert.deepStrictEqual([c.covered, c.pct, c.until], [true, 0, null]);
    assert.match(L.lockWarning('NEW', c, NOW), /None of the NEW pool's liquidity is locked/);
  }
  assert.strictEqual(cov(37500, [lock(800000, 90, 400)]).covered, false, 'a short lock that ended never counted');
});
test('liquidity others add, in either token, and a price fall by half never close an honest pool', () => {
  const at = (worth, total) => L.lockCoverage({ worth, total: String(total), locks: [lock(800000, 365)], now: NOW }).covered; // launched with 5,000 KOIN
  assert.strictEqual(at(5000, 1000000), true); assert.strictEqual(at(500000, 100000000), true, '99 times as much added without a lock');
  assert.strictEqual(at(5000, 1300000), true, 'only the new token added'); assert.strictEqual(at(13000, 5000000), true, 'grown five times, then the price fell by almost half');
});
test('a pool on the owner list needs no lock and has no minimum; shares sent to the owner prove nothing', () => {
  const list = [{ a: 'new', b: 'koin', opened: '2026-12-22' }];
  assert.deepStrictEqual([L.openedByOwner('koin', 'new', list), L.openedByOwner('new', 'koin', list), L.openedByOwner('koin', 'up', list), L.openedByOwner('koin', 'new')], [true, true, false, false]);
  assert.strictEqual(L.lockCoverage({ worth: 10, total: '1000000', locks: [], now: NOW, ownerOpened: true }).covered, true);
  // a launcher gives the owner wallet 80% of the shares and pumps the pool: nothing on the page may read that as "opened by the owner"
  assert.strictEqual(L.lockCoverage({ worth: 2601, total: '1000000', locks: [], now: NOW, ownerShares: 800000n }).covered, false);
  assert.doesNotMatch(src, /account: ow\b|p\.own\b|ownerShares/);
  const mk = AFPLaunch => new Function('window', 'T', 'CHAIN_KOIN', 'CHAIN_DEPTH', 'LOCKS', `${FNS.slice(0, 9).map(pick).join('\n')}\nreturn { guardedLaunch, lockState };`)({ POOLS_CONFIG: { tokens: [T.KOIN, T.UP] }, AFPLaunch }, T, { KOIN: 1 }, { KOIN: Infinity }, []);
  const listed = mk({ ...L, openedByOwner: (x, y) => L.openedByOwner(x, y, list) });
  assert.strictEqual(listed.guardedLaunch(pool('KOIN', 100)), false, 'a small one is open too'); assert.strictEqual(listed.lockState(pool('KOIN', 100)).ownerOpened, true);
  assert.strictEqual(listed.guardedLaunch(pool('KOIN', 0, 0)), true, 'still empty: only the owner seeds it');
  assert.strictEqual(mk(L).guardedLaunch(pool('KOIN', 100000)), true, 'not listed: the lock is needed');
});
test('a stranger locking a crumb for a day never makes a well locked pool look about to open', () => {
  const c = cov(37500, [lock(800000, 365), lock(1, 1), lock(1000, 2)]);
  assert.strictEqual(c.pct, 80); assert.ok(c.until - NOW > 360 * DAY); assert.strictEqual(L.lockWarning('NEW', c, NOW), '');
  const half = cov(37500, [lock(400000, 10), lock(400000, 365)]);
  assert.ok(half.until - NOW < 11 * DAY, 'but losing half the lock soon does count'); assert.match(L.lockWarning('NEW', half, NOW), /ends soon/);
  assert.strictEqual(cov(37500, [lock(400000, 365), lock(400000, Infinity)]).until < Infinity, true);
  assert.strictEqual(cov(37500, [lock(800000, Infinity), lock(1, 1)]).until, Infinity);
});
test('mixed locks: "for good" is only said when all of it is', () => {
  const c = cov(37500, [lock(500000, Infinity), lock(499000, 1)]);
  assert.deepStrictEqual([c.pct, c.until, L.lockUntil(c)], [99, Infinity, 'most of it for good']);
  assert.match(L.lockWarning('NEW', cov(37500, [lock(210000, Infinity), lock(190000, 1)]), NOW), /Only 40% .*\(most of it for good\)/);
  assert.strictEqual(L.lockUntil(cov(37500, [lock(800000, Infinity)])), 'for good');
});
test('12 months means at least 12 months, also over a leap day', () => {
  const at = Date.UTC(2027, 5, 1), yearOn = Date.UTC(2028, 5, 1);
  assert.ok(Number(P.unlockMs(365, at)) > yearOn, 'with 29 February 2028 in between');
  assert.strictEqual(Number(P.unlockMs(90, at)), at + 90 * DAY); assert.strictEqual(P.unlockMs(Infinity, at), '0');
});
test('only the owner wallet is offered "no lock"; only a listed pool is called ours, and it gets no swap warning', () => {
  const lines = read('js/launch.js').split('\n').filter(l => /days: 0/.test(l));
  assert.strictEqual(lines.length, 1); assert.match(lines[0], /^\s*if \(A\(\)\.wallet && A\(\)\.wallet === CFG\.owner\) return \{[^\n]*need: \{ ok: true, days: 0,/);
  assert.match(src, /if \(!c \|\| c\.ownerOpened\) return '';/, 'a listed pool carries no lock tag (Carl, 2026-12-30)'); assert.match(src, /lockUntil\(c\)\}` : '0% locked';/, 'every other launch pool still does');
  const o = ownerOpened => L.lockCoverage({ worth: 9000, total: '1000000', locks: [], now: NOW, ownerOpened });
  assert.strictEqual(L.lockWarning('NEW', o(true), NOW), ''); assert.match(L.lockWarning('NEW', o(false), NOW), /None of the NEW/);
  const shape = require('../../js/pools-list.js').shape, row = owner => ({ A: 'KOIN', B: 'NEW', idA: 'koin', idB: 'new', koin: 100, mine: false, owner });
  const n = owner => shape([row(owner)], { top: 10, minKoin: 2500, official: ['koin'], verified: [] }).rows.length;
  assert.deepStrictEqual([n(true), n(false)], [1, 0], 'and is not hidden for being small');
});
test('a lock too small to round to 1% is never called "none"', () => {
  const c = cov(250000, [lock(9000, 365)]);
  assert.strictEqual(c.covered, true); assert.match(L.lockWarning('NEW', c, NOW), /^Less than 1% of the NEW pool's liquidity is locked/);
});
test('a broken setting never loosens the rule', () => {
  const good = { worth: 47500, total: '1000000', locks: [lock(900000, 365)], now: NOW };
  assert.strictEqual(L.lockCoverage(good).covered, true);
  for (const bad of [{ lockBps: undefined }, { lockBps: 0 }, { lockBps: 20000 }, { minKoin: undefined }, { minKoin: 0 }, { lockDays: undefined }, { lockDays: 0 }]) {
    assert.strictEqual(L.lockCoverage(good, { ...L.SETTINGS, ...bad }).covered, false, JSON.stringify(bad));
  }
});

// ---- the Pools page's own functions
const pick = re => { const m = src.match(re); assert.ok(m, String(re)); return m[0]; };
const T = { KOIN: { sym: 'KOIN', id: 'koin', dec: 8 }, NEW: { sym: 'NEW', id: 'new', dec: 8 }, UP: { sym: 'UP', id: 'up', dec: 8 } };
const FNS = [/const configTokens = [^\n]+/, /const siteIds = [^\n]+/, /const isLaunchPair = [^\n]+/, /const ownerOpened = [^\n]+/, /const baseWorth = p => \{[\s\S]*?\n  \};/, /const isDust = p => \{[\s\S]*?\n  \};/, /const lockState = p => \{[\s\S]*?\n  \};/, /const notLocked = [^\n]+/, /const guardedLaunch = [^\n]+/, /const lockWarn = \(pair, id\) => \{[\s\S]*?\n  \};/];
function pageFns(LOCKS, { px = { KOIN: 1 }, depth = { KOIN: Infinity }, who = '1Someone', pools = [] } = {}) {
  const code = FNS.map(pick).join('\n');
  return new Function('window', 'T', 'CHAIN_KOIN', 'CHAIN_DEPTH', 'LOCKS', 'W', 'OWNER', 'POOLS', 'byId', `${code}\nreturn { guardedLaunch, notLocked, lockWarn };`)(
    { POOLS_CONFIG: { tokens: [T.KOIN, T.UP] }, AFPLaunch: L }, T, px, depth, LOCKS, { address: who }, '1Owner', pools, id => Object.values(T).find(t => t.id === id));
}
const pool = (base, whole, total = 1000000) => ({ A: base, B: 'NEW', ra: BigInt(whole) * 100000000n, rb: 5n, total: BigInt(total) });

test('Pools page: a tiny lock stays guarded, the honest launch is open; a buyer of the token is warned, a seller is not', () => {
  assert.strictEqual(pageFns([lock(1, Infinity)]).guardedLaunch(pool('KOIN', 37500)), true);
  const pools = [pool('KOIN', 37500)], f = pageFns([lock(133000, 365)], { pools });
  assert.strictEqual(f.guardedLaunch(pools[0]), false);
  assert.match(f.lockWarn(['new', 'koin'], 'new'), /Only 13% of the NEW pool/);
  assert.strictEqual(f.lockWarn(['new', 'koin'], 'koin'), '', 'selling the token'); assert.strictEqual(f.lockWarn(['up', 'koin'], 'up'), '', 'a site pair');
  const s = read('js/swap.js'), i = s.indexOf('A().lockWarn(h.pool.t, h.to)');
  assert.ok(i > s.indexOf('async function doSwap()') && i < s.indexOf('warn: warns.join', i), 'shown in the review before the wallet opens');
  assert.match(src, /window\.AFP = \{[^\n]*lockState, lockWarn,/);
  assert.match(src, /lockPct\(c\)\} locked, \$\{window\.AFPLaunch\.lockUntil\(c\)\}/, 'and the pools list shows it for everyone');
});
test('dust uses the same depth cap, and the Launch page uses the same depth line', () => {
  const isDust = new Function('window', 'T', 'CHAIN_KOIN', 'CHAIN_DEPTH', `${FNS.slice(0, 6).map(pick).join('\n')}\nreturn isDust;`);
  const w = { POOLS_CONFIG: { tokens: [T.KOIN, T.UP] }, AFPLaunch: L }, p = pool('UP', 100000);
  assert.strictEqual(isDust(w, T, { UP: 0.2 }, { UP: 2499 })(p), true); assert.strictEqual(isDust(w, T, { UP: 0.2 }, { UP: 2500 })(p), false);
  assert.match(read('js/launch.js'), /A\(\)\.chainKoinDepth\(bt\.sym\) >= L\(\)\.openFloor\(\)\);\s*const kpb = [^\n]*\(priced \? /);
});

test('an honest launch at exactly the minimum stays open and listed after its first sales; a first deposit still needs all of it', () => {
  const f = pageFns([lock(800000, 365)]);
  for (const koin of [5000, 4999, 2500]) assert.strictEqual(f.guardedLaunch(pool('KOIN', koin)), false, `${koin} KOIN left in it`);
  assert.strictEqual(f.guardedLaunch(pool('KOIN', 2499)), true, 'under half the minimum');
  assert.strictEqual(pageFns([]).guardedLaunch(pool('KOIN', 4999)), true, 'never without the lock');
  assert.strictEqual(L.requiredLock(4999).ok, false); assert.strictEqual(L.requiredLock(5000).ok, true);
  assert.match(read('js/launch.js'), /state: ownState\(pool, L\(\)\.ownersPool\) \|\| \(lock && lock\.ownerOpened \? 'live' : poolState\(pool, kpb, L\(\)\.openFloor\(\)\)\)/, 'the Launch page uses the same line');
  assert.strictEqual(P.poolState({ exists: true, total_shares: '5', reserve_a: '250000000000', reserve_b: '5' }, 1, L.openFloor()), 'live');
  assert.strictEqual(P.poolState({ exists: true, total_shares: '5', reserve_a: '249900000000', reserve_b: '5' }, 1, L.openFloor()), 'dust');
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
      return { result: { locks: Array.from({ length: n }, (_, i) => ((chain.records || [])[Number(start) + i - 1] || { id: String(Number(start) + i) })) } };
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
  assert.ok(p.calls.length <= 5, 'only the newest pages: ' + p.calls);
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
test('AB-214: a page read near the newest lock is read again, and a list that got shorter drops the locks that never happened', async () => {
  const chain = { next: 240, real: 240 }, p = lockPage(chain);
  await p.loadLocks(); p.calls.length = 0;
  p.clock.t += 301000; chain.next = chain.real = 1000; await p.loadLocks();
  assert.ok([151, 201].every(x => p.calls.includes(x)), 'read near the tip last time: read again'); assert.ok(!p.calls.includes(1) && !p.calls.includes(101), 'old pages kept');
  p.clock.t += 301000; chain.next = chain.real = 940; await p.loadLocks();
  assert.deepStrictEqual(ids(p), Array.from({ length: 939 }, (_, i) => i + 1));
});
test('AB-214: a refresh during a long read joins it', async () => {
  const p = lockPage({ next: 1000, real: 1000 });
  await Promise.all([p.loadLocks(), p.loadLocks(), p.loadLocks()]);
  assert.strictEqual(p.calls.length, 20);
});
test('AB-214: a launch lock past id 5,000 counts', async () => {
  const N = 5200, now = 1e12, T0 = 'TKN', K = 'KOIN';
  const small = id => ({ id: String(id), owner: 'X', token_a: K, token_b: T0, shares: '1', start_ms: String(now - 1000), unlock_ms: String(now + 60000) });
  const real = { id: String(N + 1), owner: 'L', token_a: K, token_b: T0, shares: '800000', start_ms: String(now - 1000), unlock_ms: '0', lifetime: true };
  const all = [...Array.from({ length: N }, (_, i) => small(i + 1)), real];
  const p = lockPage({ next: N + 2, real: N + 2, records: all });
  await p.loadLocks();
  assert.ok(Object.isFrozen(p.get()), 'frozen, so it can be remembered');
  const seen = L.pairLocks(p.get(), T0, K);
  assert.strictEqual(seen.length, N + 1);
  // only the lock can open the pool
  const c = L.lockCoverage({ worth: 10000, total: '1000000', locks: seen, ownerOpened: false, now }, L.SETTINGS);
  assert.strictEqual(c.covered, true, c.reason); assert.strictEqual(c.pct, 80);
});
test('AB-214: a long lock list is gone through once, not again for every pool on every redraw', () => {
  let reads = 0;
  const other = Array.from({ length: 6000 }, () => ({ get token_a() { reads++; return 'A'; }, token_b: 'B' }));
  const list = Object.freeze([...other, { id: '1', token_a: 'N', token_b: 'K' }, null, { id: '2', token_a: 'K', token_b: 'N' }]);
  assert.deepStrictEqual(L.pairLocks(list, 'K', 'N').map(l => l.id), ['1', '2'], 'either token order');
  const once = reads;
  for (let i = 0; i < 20; i++) assert.strictEqual(L.pairLocks(list, 'N', 'K').length, 2);
  assert.strictEqual(reads, once);
  assert.deepStrictEqual(L.pairLocks(list, 'A', 'K'), []); assert.deepStrictEqual(L.pairLocks(null, 'A', 'B'), []);
});
test('AB-214: many locks on one pair are added up once per answer, and a changed pool or a passed date is seen', () => {
  let reads = 0;
  const end = NOW + 60000, many = Array.from({ length: 3000 }, () => ({ token_a: 'K', token_b: 'N', get shares() { reads++; return '1'; }, start_ms: '1', unlock_ms: String(end) }));
  const list = Object.freeze([...many, { token_a: 'K', token_b: 'N', shares: '800000', start_ms: String(NOW - 1000), unlock_ms: String(NOW + 365 * DAY) }]);
  const ask = (o = {}) => L.lockCoverage({ worth: 10000, total: '1000000', locks: L.pairLocks(list, 'K', 'N'), now: NOW, ...o });
  assert.strictEqual(ask().covered, true); const once = reads;
  for (let i = 0; i < 20; i++) assert.strictEqual(ask().pct, 80);
  assert.strictEqual(reads, once, 'not added up again');
  // one thing changed at a time, each right after the plain question
  const after = (first, o) => { ask(first); return ask({ ...first, ...o }); };
  assert.strictEqual(after({}, { total: '8000000' }).pct, 10, 'the pool grew');
  assert.strictEqual(after({}, { worth: 100 }).covered, false, 'worth less than the rule asks');
  assert.strictEqual(after({}, { now: NOW + 366 * DAY }).any, false, 'the lock ran out');
  const small = { worth: 100 };
  assert.strictEqual(ask({ ...small, ownerOpened: true }).covered, true); assert.strictEqual(ask(small).covered, false, 'not opened by the owner');
  assert.strictEqual(ask({ worth: null, ownerOpened: true }).covered, true); assert.strictEqual(ask({ worth: undefined, ownerOpened: true }).covered, false, 'worth not known');
  const q = { worth: 10000, total: '1000000', locks: L.pairLocks(list, 'K', 'N'), now: NOW };
  for (const bad of [{ minKoin: 5e6 }, { lockBps: 0 }, { lockDays: 0 }]) { assert.strictEqual(L.lockCoverage(q).covered, true); assert.strictEqual(L.lockCoverage(q, { ...L.SETTINGS, ...bad }).covered, false, JSON.stringify(bad)); }
  ask().covered = 'changed'; assert.strictEqual(ask().covered, true, 'a caller can not change what is remembered');
  const open = [{ token_a: 'K', token_b: 'N', shares: '800000', start_ms: '1', lifetime: true }];
  assert.strictEqual(L.pairLocks(open, 'K', 'N').length, 1); open.pop();
  assert.strictEqual(L.pairLocks(open, 'K', 'N').length, 0, 'a list that can still change is never remembered');
});
