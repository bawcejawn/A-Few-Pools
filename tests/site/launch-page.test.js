// Launch a pair page (js/launch.js; RED: it builds transactions). Carl's rules 2026-12-06: owner creates the pool;
// the launcher's first deposit and its required lock go in ONE transaction, with exact shares.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const ROOT = path.join(__dirname, '..', '..');
const src = f => fs.readFileSync(path.join(ROOT, f), 'utf8');
const P = require('../../js/launch.js');
const R = require('../../js/launch-rules.js');

const W = '1AWBxG97KSXZmeYKRTX8LnCRY9g3R8wjSU', POOL = '17JXKTCKbhAemkUnU7414frEXBj2X6DebR', KOIN = '19GYjDBVXU7keLbYvMLazsGQn3GTWHjHkK';
const TOK = '17t977jJZ7DYKPQsjqtStbpvmde1DditXW', LOCK = '1KfQ4ACh1xX2b6nRgW6rKabDakC8S1MohD', FEE = '17sSArs9dkLDbDjt9Vj3vjKz3Uw3o7pvQJ';
const E8 = 100000000n;
const base = { wallet: W, pool: POOL, base: KOIN, token: TOK, amtBase: 5000n * E8, amtTok: 1000000n * E8, shareLock: LOCK, listingFeeKoin: 0, feeTo: FEE, koin: KOIN, now: 1_800_000_000_000 };

test('the link passes on only addresses', () => {
  assert.deepStrictEqual(P.parseLink(`?token=${TOK}&base=${KOIN}`), { token: TOK, base: KOIN });
  assert.deepStrictEqual(P.parseLink('?token=<script>&base=1Evil'), { token: '', base: '' });
  assert.strictEqual(P.requestLink(TOK, KOIN), `https://afewpools.com/launch.html?token=${TOK}&base=${KOIN}`);
  const go = search => { let to = null; const c = { URLSearchParams, location: { search, replace: u => { to = u; } } }; vm.createContext(c); vm.runInContext(src('js/to-launch.js'), c); return to; };
  assert.strictEqual(go(`?token=${TOK}&base=${KOIN}&contract=1Evil`), `./?view=launch&token=${TOK}&base=${KOIN}#launch`);
  assert.strictEqual(go('?token=%22%3E'), './?view=launch#launch');
});

test('KOIN worth is counted on the base side only', () => {
  assert.strictEqual(P.koinWorth(true, '7500', 0, 0), 7500);
  assert.strictEqual(P.koinWorth(false, '100', 1, 0.05), 1600, 'a non-KOIN base counts 80%: pool prices can be moved by a swap just before');
  assert.strictEqual(P.koinWorth(false, '100', 0, 0.05), null, 'no price: unknown, never guessed');
  assert.strictEqual(P.koinWorth(true, '', 0, 0), 0);
});

test('lock choices: the required lock or longer, never shorter', () => {
  assert.deepStrictEqual(P.lockChoices(0), [0, 90, 180, 365, Infinity]);
  assert.deepStrictEqual(P.lockChoices(180), [180, 365, Infinity]);
  assert.deepStrictEqual(P.lockChoices(Infinity), [Infinity]);
  assert.strictEqual(R.requiredLock(5000).days, 180);
  assert.strictEqual(P.unlockMs(Infinity, 5), '0');
  assert.strictEqual(P.unlockMs(90, 1000), String(1000 + 90 * 86400000));
});

test('the first deposit: approve, approve, add_liquidity with EXACT shares, then the lock of exactly those shares', () => {
  const { calls, shares } = P.planDeposit({ ...base, lockDays: 180 });
  assert.strictEqual(shares, P.firstShares(base.amtBase, base.amtTok));
  assert.deepStrictEqual(calls.map(c => c.to + '.' + c.fn), ['base.approve', 'token.approve', 'pool.add_liquidity', 'lock.lock']);
  assert.deepStrictEqual(calls[0].args, { owner: W, spender: POOL, value: base.amtBase.toString() });
  assert.strictEqual(calls[2].args.min_shares, shares.toString());
  assert.strictEqual(calls[2].args.from, W); assert.strictEqual(calls[2].args.shares_to, undefined, 'shares go to the launcher, who locks them');
  assert.deepStrictEqual(calls[3].args, { from: W, token_a: KOIN, token_b: TOK, shares: shares.toString(), unlock_ms: String(base.now + 180 * 86400000) });
  const life = P.planDeposit({ ...base, lockDays: Infinity }).calls[3].args;
  assert.strictEqual(life.unlock_ms, '0');
  assert.strictEqual(life.confirm_lifetime, true, 'Share lock v2 (AB-065): a lifetime lock must be confirmed');
  assert.strictEqual(calls[3].args.confirm_lifetime, undefined, 'a dated lock sends no confirmation');
});

test('no lock: no lock call; a lock without the lock contract is refused; a listing fee is a KOIN transfer to the fee wallet', () => {
  assert.deepStrictEqual(P.planDeposit({ ...base, lockDays: 0 }).calls.map(c => c.fn), ['approve', 'approve', 'add_liquidity']);
  assert.throws(() => P.planDeposit({ ...base, lockDays: 90, shareLock: undefined }), /lock contract is not live/);
  const f = P.planDeposit({ ...base, lockDays: 0, listingFeeKoin: 25 }).calls.at(-1);
  assert.deepStrictEqual(f, { to: 'koin', fn: 'transfer', args: { from: W, to: FEE, value: (25n * E8).toString() } });
  assert.throws(() => P.planDeposit({ ...base, lockDays: 0, amtTok: 0n }), /both amounts/);
  assert.throws(() => P.planDeposit({ ...base, lockDays: 0, amtBase: 1n, amtTok: 1n }), /too small/);
  assert.throws(() => P.planDeposit({ ...base, token: KOIN, lockDays: 0 }), /Missing/);
});

test('a taxed launch token: the approve covers the amount plus its tax (charged on top); odd lock lengths are refused', () => {
  assert.strictEqual(P.withTax(10000n, 500), 10500n);
  assert.strictEqual(P.withTax(1n, 1), 2n, 'rounded up');
  assert.strictEqual(P.withTax(10000n, 0), 10000n);
  assert.strictEqual(P.withTax(10000n, 99999), 11000n, 'capped at 10%');
  const c = P.planDeposit({ ...base, lockDays: 0, tokTaxBps: 300 }).calls;
  assert.strictEqual(c[1].args.value, P.withTax(base.amtTok, 300).toString());
  assert.strictEqual(c[2].args.amount_b, base.amtTok.toString(), 'the deposit itself is the typed amount');
  assert.throws(() => P.planDeposit({ ...base, lockDays: 40000 }), /lock length/);
  assert.throws(() => P.planDeposit({ ...base, lockDays: -5 }), /lock length/);
});

test('the Pools page refuses a first deposit into a launch pool (not both official) unless the owner does it', () => {
  const p = src('js/pools.js');
  const f = p.slice(p.indexOf('async function doAdd('), p.indexOf('const ok = await review({', p.indexOf('async function doAdd(')));
  assert.match(f, /W\.address !== OWNER && !\[s\.p\.A, s\.p\.B\]\.every\(sym => offIds\.includes\(T\[sym\]\.id\)\)/);
  assert.match(f, /Launch a pair page/);
});

test('one snapshot per transaction; re-check only when the wallet really changes; raw symbols for the copycat check', () => {
  const js = src('js/launch.js');
  const dep = js.slice(js.indexOf('async function deposit('), js.indexOf('async function create('));
  assert.match(dep, /const base = S\.base, token = S\.token, tok = S\.tok, b = d\.b;/);
  assert.doesNotMatch(dep.slice(dep.indexOf('const days = pickedDays()')), /S\.(base|token|tok)\b/, 'after the snapshot only the snapshot is used');
  assert.match(js, /if \(S\.check && w !== S\.who && !S\.busy\)/);
  assert.match(js, /if \(my !== S\.seq\) return;/);
  assert.match(js, /blockedWhy\(\{ \.\.\.tok, sym: raw \|\| tok\.sym \}\)/);
});

test('pool state: none / empty / live', () => {
  assert.strictEqual(P.poolState({}), 'none');
  assert.strictEqual(P.poolState({ exists: true }), 'empty');
  assert.strictEqual(P.poolState({ exists: true, total_shares: '5', reserve_a: '1', reserve_b: '1' }), 'live');
});

test('the page: its own view, loaded after its rules and the lock ABI; re-checks before sending; owner-only create at the launch fee', () => {
  const idx = src('index.html');
  assert.ok(idx.includes('<section class="sec" id="launch" data-i18n-skip>'));
  const at = f => idx.indexOf(`js/${f}.js`);
  assert.ok(at('pools') < at('launch-rules') && at('sharelockabi') < at('launch') && at('launch-rules') < at('launch.js'.replace('.js', '')) + 1);
  const js = src('js/launch.js');
  const dep = js.slice(js.indexOf('async function deposit('), js.indexOf('async function create('));
  assert.ok(dep.indexOf('readLaunchInfo') < dep.indexOf('A().review(') && dep.indexOf("poolState(pool) !== 'empty'") < dep.indexOf('A().review('), 'token and empty pool read again before the review');
  assert.ok(dep.indexOf('A().wallet !== who') > dep.indexOf('A().review('), 'wallet switch during the review stops it');
  const cr = js.slice(js.indexOf('async function create('), js.indexOf("document.addEventListener('DOMContentLoaded'"));
  assert.match(cr, /A\(\)\.wallet !== CFG\.owner/);
  assert.match(cr, /fee_bps: fee/); assert.match(cr, /const fee = L\(\)\.SETTINGS\.launchFeeBps;/);
  assert.match(js, /blockReason\(/, 'copycat names are refused');
  const v = src('js/views.js');
  assert.match(v, /q\.get\('view'\) === 'launch' \? 'launch'/);
  assert.ok(v.includes('html:not([data-view=launch]) #launch{display:none!important}'));
  assert.match(src('launch.html'), /<script src="js\/to-launch\.js"><\/script>/);
  assert.ok(src('sw.js').includes("'launch.html', 'js/to-launch.js'"));
  assert.match(src('js/app.js'), /\['launch\.html', 'Launch a pair', /);
});

// Audit AB-065 (2026-12-09): the live liquidity lock (sealed; lock() has no direct-call rule) gets no NEW locks. Its
// existing locks stay and work as before; a deposit that needs a lock waits for the new lock contract.
test('AB-065: no new lock ever goes to the live liquidity lock; the page offers only "No lock" while locks are closed', () => {
  const LIVE_LOCK = '14iGTHgHY9eoHBbwzABs64yuBw1aAAJD4U';
  assert.deepStrictEqual([...P.RETIRED_SHARELOCKS], [LIVE_LOCK]);
  assert.strictEqual(P.openShareLock(LIVE_LOCK), '');
  assert.strictEqual(P.openShareLock(LOCK), LOCK);
  assert.strictEqual(P.openShareLock('nope'), '');
  for (const lockDays of [90, 365, Infinity]) assert.throws(() => P.planDeposit({ ...base, lockDays, shareLock: LIVE_LOCK }), /new locks are paused/);
  // a deposit with no lock still works with the live lock contract set
  assert.deepStrictEqual(P.planDeposit({ ...base, lockDays: 0, shareLock: LIVE_LOCK }).calls.map(c => c.fn), ['approve', 'approve', 'add_liquidity']);
  const js = src('js/launch.js');
  assert.match(js, /lockChoices\(d\.need\.days\)\.filter\(x => lockOpen \|\| x === 0\)/);
  assert.match(js, /\(\(pickedDays\(\) > 0 \|\| d\.need\.days > 0\) && !lockOpen\)/, 'Add is locked when a lock is needed and locks are closed');
  assert.match(js, /shareLock: openShareLock\(CFG\.shareLock\)/);
  // the config still names the live lock, so its existing locks can be read
  assert.match(src('js/pools-config.js'), new RegExp(`shareLock: '${LIVE_LOCK}'`));
});
