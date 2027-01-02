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
const base = { wallet: W, pool: POOL, base: KOIN, token: TOK, amtBase: 5000n * E8, amtTok: 1000000n * E8, shareLock: LOCK, lockBps: 8000, listingFeeKoin: 0, feeTo: FEE, koin: KOIN, now: 1_800_000_000_000 };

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

test('AB-112 review: a non-KOIN base counts only up to the KOIN in the pool that priced it', () => {
  // a 10 KOIN pool pushed up 120x by a swap would claim ~19,200 KOIN of worth here: refused (not counted)
  assert.strictEqual(P.koinWorth(false, '100', 240, 1, 110), null, 'a thin pool can not back a big worth');
  assert.strictEqual(P.koinWorth(false, '100', 240, 1, 19200), 19200, 'a pool that deep can');
  assert.strictEqual(P.koinWorth(false, '100', 1, 0.05, 1599), null, 'one KOIN short: refused');
  assert.strictEqual(P.koinWorth(false, '100', 1, 0.05, 0), null, 'no depth known: refused');
  assert.strictEqual(P.koinWorth(true, '50000', 0, 0, 0), 50000, 'KOIN itself needs no pool');
  const L = require('fs').readFileSync(require('path').join(__dirname, '../../js/launch.js'), 'utf8');
  assert.strictEqual((L.match(/px\('KOIN', koinId\), dk\(b\.sym\)\)/g) || []).length, 3, 'all three worth counts pass the depth');
});

test('lock choices: the required lock or longer, never shorter', () => {
  assert.deepStrictEqual(P.lockChoices(0), [0, 90, 180, 365, Infinity]);
  assert.deepStrictEqual(P.lockChoices(180), [180, 365, Infinity]);
  assert.deepStrictEqual(P.lockChoices(Infinity), [Infinity]);
  assert.deepStrictEqual(P.lockChoices(R.requiredLock(10000).days), [Infinity]);
  assert.strictEqual(P.unlockMs(Infinity, 5), '0');
  assert.strictEqual(P.unlockMs(90, 1000), String(1000 + 90 * 86400000));
});

test('the first deposit: approve, approve, add_liquidity with EXACT shares, then the lock of 80% of those shares', () => {
  const { calls, shares, locked } = P.planDeposit({ ...base, lockDays: 180 });
  assert.strictEqual(shares, P.firstShares(base.amtBase, base.amtTok));
  assert.deepStrictEqual(calls.map(c => c.to + '.' + c.fn), ['base.approve', 'token.approve', 'pool.add_liquidity', 'lock.lock']);
  assert.deepStrictEqual(calls[0].args, { owner: W, spender: POOL, value: base.amtBase.toString() });
  assert.strictEqual(calls[2].args.min_shares, shares.toString());
  assert.strictEqual(calls[2].args.from, W); assert.strictEqual(calls[2].args.shares_to, undefined, 'shares go to the launcher, who locks them');
  assert.deepStrictEqual(calls[3].args, { from: W, token_a: KOIN, token_b: TOK, shares: locked.toString(), unlock_ms: String(base.now + 180 * 86400000) });
  assert.ok(locked * 10000n >= shares * 8000n && (locked - 1n) * 10000n < shares * 8000n, '80%, rounded up');
  assert.throws(() => P.planDeposit({ ...base, lockDays: 365, lockBps: undefined }), /share to lock is not set/);
  assert.throws(() => P.planDeposit({ ...base, lockDays: 365, lockBps: 0 }), /share to lock is not set/);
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

test('the Pools page refuses a first deposit into a launch pool (not both official) unless the owner or our own wallet does it', () => {
  const p = src('js/pools.js');
  const f = p.slice(p.indexOf('async function doAdd('), p.indexOf('const ok = await review({', p.indexOf('async function doAdd(')));
  assert.match(f, /launchGuard\(s\.p, s\.first\);/);
  // AB-071: the guard counts only the site's own tokens (official + pools-config), not tokens found in launched pools,
  // and it holds while the pool has only dust, not just for the first deposit; the one-token deposit is guarded too
  assert.match(p, /function launchGuard\(p, first\) \{\s*if \(window\.AFPLaunch && window\.AFPLaunch\.ownWallet && window\.AFPLaunch\.ownWallet\(W\.address\)\) return;\s*if \(ownerOpened\(p\)\) return;[^\n]*\n\s*if \(W\.address !== OWNER && isLaunchPair\(p\) && \(first \|\| isDust\(p\)\)\) throw new Error\('This is a launch pool: its first liquidity is added on the Launch a pair page/);
  assert.match(p, /const siteIds = \(\) => new Set\(\[\.\.\.\(\(window\.OFFICIAL_TOKENS \|\| \{\}\)\.koinos \|\| \[\]\)\.map\(t => t\.id\), \.\.\.configTokens\(\)\.map\(t => t\.id\)\]\);/);
  assert.match(p, /if \(!z \|\| !z\.X \|\| !z\.minOut \|\| !z\.minShares\) throw new Error\('Amount too small for a one-token deposit\.'\);\s*launchGuard\(z\.p, false\);/);
  assert.doesNotMatch(p, /offIds = \[[^\n]*CFG\.tokens/);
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
  assert.strictEqual(P.poolState({ exists: true, total_shares: '5', reserve_a: '1', reserve_b: '1' }), 'dust');
  // AB-071: a speck put in from outside the site (below 1 whole base token) is 'dust', never 'live'
  assert.strictEqual(P.poolState({ exists: true, total_shares: '1001', reserve_a: '1001', reserve_b: '1001' }), 'dust');
  assert.strictEqual(P.poolState({ exists: true, total_shares: '99999999999', reserve_a: '99999999', reserve_b: '1' }), 'dust');
  // a real launch with a 0-decimal token (1,000 KOIN for 1,000 units: few shares) is live
  assert.strictEqual(P.poolState({ exists: true, total_shares: '10000000', reserve_a: '100000000000', reserve_b: '1000' }), 'live');
  assert.deepStrictEqual(P.launchStep({ ok: true, state: 'dust' }), { step: 'dust', create: false, form: false });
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

// Pair requests (Carl 2026-12-08: new pairs stay request-only; the request carries every detail, by link or email)
test('a pair request link round-trips every detail and keeps nothing unsafe', () => {
  const r = { token: TOK, base: KOIN, amtBase: '5000', amtTok: '1000000.5', lock: '180', name: 'My <b>Coin</b>', site: 'https://example.org/x', contact: '@me', note: 'hi‮there\nnext' };
  const url = P.requestUrl(r);
  assert.ok(url.startsWith('https://afewpools.com/launch.html?token=' + TOK + '&base=' + KOIN));
  const back = P.parseRequest(url.slice(url.indexOf('?')));
  assert.deepStrictEqual(back, { token: TOK, base: KOIN, amtBase: '5000', amtTok: '1000000.5', lock: '180', name: 'My <b>Coin</b>', site: 'https://example.org/x', contact: '@me', note: 'hi there next', isRequest: true });
  // junk from a stranger's link is dropped, not passed on
  const bad = P.parseRequest(`?token=${TOK}&base=${KOIN}&ab=1e9&at=-5&lock=7&site=javascript:alert(1)&name=${'x'.repeat(200)}`);
  assert.strictEqual(bad.amtBase, ''); assert.strictEqual(bad.amtTok, ''); assert.strictEqual(bad.lock, ''); assert.strictEqual(bad.site, '');
  assert.strictEqual(bad.name.length, P.REQ_MAX.name);
  for (const s of ['http://example.org', 'https://user:pw@example.org', 'https://localhost', 'https://a.org/"><script>']) assert.strictEqual(P.parseRequest(`?token=${TOK}&base=${KOIN}&site=${encodeURIComponent(s)}`).site, '', s);
  assert.strictEqual(P.parseRequest(`?token=${TOK}&base=${KOIN}`).isRequest, false, 'a plain launch link is not a request');
  assert.strictEqual(P.parseRequest(`?token=1Evil&base=${KOIN}&name=x`).isRequest, false);
  assert.throws(() => P.requestUrl({ token: '', base: KOIN }), /token/);
  assert.throws(() => P.requestUrl({ ...r, amtBase: '1,000' }), /plain number/);
  assert.throws(() => P.requestUrl({ ...r, site: 'http://x.org' }), /https/);
  assert.strictEqual(P.lockFromParam('life'), Infinity); assert.strictEqual(P.lockFromParam(''), null); assert.strictEqual(P.lockParam(Infinity), 'life'); assert.strictEqual(P.lockParam(90), '90');
});

test('the request email goes only to a plain address, with the summary and the link', () => {
  const r = { token: TOK, base: KOIN, amtBase: '5000', amtTok: '10', lock: 'life', name: 'X', contact: 'tg @x' };
  const m = P.requestMail('pairs@example.org', r, 'KOIN', 'ABC');
  assert.ok(m.startsWith('mailto:pairs@example.org?subject=Pair%20request%3A%20KOIN%2FABC&body='));
  const body = decodeURIComponent(m.split('&body=')[1]);
  assert.match(body, /Plans to add: 5000 KOIN \+ 10 ABC/); assert.match(body, /Lock: lifetime/); assert.match(body, /Open the request: https:\/\/afewpools\.com\/launch\.html\?token=/);
  for (const to of ['', 'a@b.co?cc=x.com', 'x@y', 'a b@c.com', 'a@b.com&bcc=c@d.com']) assert.strictEqual(P.requestMail(to, r, 'KOIN', 'ABC'), '', to);
  assert.strictEqual(R.SETTINGS.requestEmail, '', 'no address until Carl picks one');
});

test('the request form and the request view are on the Launch page, and stranger text is only shown escaped', () => {
  const html = src('index.html'), js = src('js/launch.js');
  for (const id of ['lnReqView', 'lnReqRows', 'lnRqBase', 'lnRqTok', 'lnRqLock', 'lnRqName', 'lnRqSite', 'lnRqContact', 'lnRqNote', 'lnRqMake', 'lnLinkBox', 'lnMail']) assert.ok(html.includes(`id="${id}"`), id);
  assert.match(js, /\$\('lnReqRows'\)\.innerHTML = rows\.map\(\(\[k, v\]\) => `<tr><td>\$\{esc\(k\)\}<\/td><td>\$\{esc\(v\)\}<\/td><\/tr>`\)/);
  assert.match(js, /const st = launchStep\(\{ ok: res\.ok, blocked: !!r\.blocked, state: S\.state,/);
  assert.match(js, /\$\('lnCreate'\)\.hidden = !st\.create;/);
  assert.match(js, /\['Fits the rules', fitsRules\(REQ, lk\)\]/);
  assert.match(js, /if \(picked === null \|\| picked < d\.need\.days\)/);
  assert.match(js, /d\.need\.days && !openShareLock\(CFG\.shareLock\) \? ' New locks are paused/, 'the request form says when locks are paused (AB-065)');
});

test('what the page offers after a check (launchStep)', () => {
  const O = '1AWBxG97KSXZmeYKRTX8LnCRY9g3R8wjSU', U = '17sSArs9dkLDbDjt9Vj3vjKz3Uw3o7pvQJ';
  const st = (o) => P.launchStep({ wallet: U, owner: O, viewingRequest: false, ...o });
  assert.deepStrictEqual(st({ ok: false, blocked: true, state: 'none' }), { step: 'refuse', create: false, form: false });
  assert.deepStrictEqual(st({ ok: false, blocked: false, state: 'none' }), { step: 'request', create: false, form: true });
  assert.deepStrictEqual(st({ ok: false, blocked: false, state: 'none', wallet: O }), { step: 'request', create: false, form: true }, 'a failing token never gets Create, even for the owner');
  assert.deepStrictEqual(st({ ok: true, blocked: false, state: 'none', wallet: O }), { step: 'request', create: true, form: true });
  assert.deepStrictEqual(st({ ok: true, blocked: false, state: 'none', wallet: O, viewingRequest: true }), { step: 'request', create: true, form: false }, 'the owner reading a request sees no form');
  assert.deepStrictEqual(st({ ok: true, blocked: false, state: 'none' }), { step: 'request', create: false, form: true });
  assert.deepStrictEqual(st({ ok: true, blocked: false, state: 'none', wallet: '' , owner: '' }), { step: 'request', create: false, form: true }, 'no owner set: never Create');
  assert.deepStrictEqual(st({ ok: false, blocked: false, state: 'empty' }), { step: 'refuse', create: false, form: false });
  assert.deepStrictEqual(st({ ok: false, blocked: false, state: 'live' }), { step: 'refuse', create: false, form: false });
  assert.deepStrictEqual(st({ ok: true, blocked: false, state: 'empty' }), { step: 'deposit', create: false, form: false });
  assert.deepStrictEqual(st({ ok: true, blocked: false, state: 'live' }), { step: 'live', create: false, form: false });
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
