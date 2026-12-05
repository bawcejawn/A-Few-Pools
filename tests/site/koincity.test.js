// KoinCity stakes page (js/koincity.js, js/koincityabi.js; RED: it builds transactions). Carl's ask, 2026-12-04: show only
// the connected wallet's KoinCity stake pools and token locks, with Unstake and Claim, nothing else.
// These tests pin what the page may send: three calls, always for the connected wallet, never anything else.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const root = path.join(__dirname, '..', '..');
const src = f => fs.readFileSync(path.join(root, f), 'utf8');

const K = require('../../js/koincity.js');
const ctx = { window: {} }; vm.createContext(ctx); vm.runInContext(src('js/koincityabi.js'), ctx);
const ABI = JSON.parse(JSON.stringify(ctx.window.KOINCITY_ABI));

globalThis.window = globalThis; globalThis.self = globalThis;
require('../../vendor/koilib-9.4.1.min.js');
const { Contract, Signer } = globalThis;

const ME = Signer.fromSeed('afp-test-koincity-me').address, OTHER = Signer.fromSeed('afp-test-koincity-other').address;

// a getStakes entry as the contract returns it (shape read from mainnet on 2026-12-04)
const entry = (id, user, extra = {}) => ({
  contract: id, ended: true,
  stake_contract_info_result: { create_arguments: { title: 'Pool ' + id }, staking_token: { symbol: 'KOINDX-LP', decimals: '8' }, rewards_token: { symbol: 'KOIN', decimals: '8' } },
  user_info_result: user, ...extra,
});
const lockRow = (id, item, blocktime = '2000') => ({ lock_id: id, lock_params: { locks_item: { token: '1Q9o3uTa6L9XMFeUM5yfZyYuyGxn1ai2gx', owner: OTHER, receiver: ME, startDate: '1', endDate: '1000', amount: '500000000', description: 'Team', ...item }, blocktime }, token_info: { symbol: 'PUNKSK', decimals: 8 } });

test('amounts are exact: raw integers to decimals with no rounding', () => {
  assert.strictEqual(K.units('437462354342240', 8), '4374623.5434224');
  assert.strictEqual(K.units('5', 8), '0.00000005');
  assert.strictEqual(K.units('100000000', 8), '1');
  assert.strictEqual(K.units('007', 0), '7');
  for (const bad of [null, undefined, '', '-5', '1e9', '1.5', 'abc']) assert.strictEqual(K.units(bad, 8), '0', String(bad));
});

test('a lock end date the creator set to nonsense shows "?" instead of breaking the page', () => {
  assert.strictEqual(K.day(1730358000000), '2024-10-31');
  for (const bad of ['18446744073709551615', '9e15', 0, '', null, 'x', -5]) assert.strictEqual(K.day(bad), '?', String(bad));
  const js = src('js/koincity.js');
  assert.match(js, /'Unlocks ' \+ esc\(day\(r\.end\)\)/);
  assert.match(js, /if \(A\(\)\.wallet !== who\) throw new Error\('You switched wallets/, 'a wallet switched during the review box sends nothing');
  assert.ok(js.indexOf("A().wallet !== who") < js.indexOf('A().send(['), 'checked before sending');
});

test('stakes: only pools where this wallet has something staked or rewards waiting', () => {
  const rows = K.pickStakes([
    entry(48, {}),                                                        // never staked here
    entry(39, { total_claimed: '5511405240', checkpoint: '1' }),         // staked once, all taken out and claimed
    entry(42, { staked: '4374623543422400', current_user_rewards: '5589287597215788', checkpoint: '66017243' }),
    entry(34, { current_user_rewards: '3154122418', total_claimed: '1' }), // nothing staked, rewards still to claim
    entry(7, { staked: '0', current_user_rewards: '0' }),
    entry(0, { staked: '5' }), entry('x', { staked: '5' }),                // bad pool ids are dropped
    entry(42, { staked: '4374623543422400', current_user_rewards: '5589287597215788' }), // a pool read twice shows once
  ]);
  assert.deepStrictEqual(rows.map(r => r.id), [34, 42]);
  assert.strictEqual(rows[1].staked, '4374623543422400'); assert.strictEqual(rows[1].rewards, '5589287597215788');
  assert.strictEqual(rows[0].staked, '0'); assert.strictEqual(rows[0].rewardSym, 'KOIN');
});

test('locks: only locks made for this wallet that are not claimed yet; ready by the chain time', () => {
  const rows = K.pickLocks([
    lockRow(1, {}),                                       // ended at 1000, chain time 2000: ready
    lockRow(2, { endDate: '5000' }),                      // not yet
    lockRow(3, { claimed: true }),                        // already claimed
    lockRow(4, { receiver: OTHER }),                      // made for someone else (this wallet launched it)
    lockRow(5, { amount: '0' }),
    lockRow(1, {}),                                       // read twice, shows once
  ], ME, 0);
  assert.deepStrictEqual(rows.map(r => [r.id, r.ready]), [[1, true], [2, false]]);
  assert.strictEqual(rows[0].amount, '500000000'); assert.strictEqual(rows[0].sym, 'PUNKSK');
});

test('the only calls: claim and unstake for the connected wallet, release only when ready', () => {
  const pool = { id: 42, staked: '4374623543422400', rewards: '1' };
  assert.deepStrictEqual(K.callArgs('claim', pool, ME), { contract: K.STAKING, method: 'claim', args: { contract: 42, user: ME } });
  assert.deepStrictEqual(K.callArgs('unstake', pool, ME), { contract: K.STAKING, method: 'unstake', args: { contract: 42, user: ME, amount: '4374623543422400' } }, 'unstake takes out everything staked');
  assert.throws(() => K.callArgs('unstake', { id: 34, staked: '0' }, ME), /Nothing is staked/);
  assert.deepStrictEqual(K.callArgs('release', { id: 7, ready: true }, ME), { contract: K.LOCKS, method: 'unlockTokenLock', args: { value: 7 } });
  assert.throws(() => K.callArgs('release', { id: 7, ready: false }, ME), /end date/);
  assert.throws(() => K.callArgs('claim', pool, null), /Connect a wallet/);
  assert.throws(() => K.callArgs('claim', pool, '0xabc'), /Connect a wallet/);
  for (const k of ['stake', 'transfer', 'setReceiver', 'Instant_LP_Buy', '']) assert.throws(() => K.callArgs(k, pool, ME), /Unknown action/, k);
  assert.strictEqual(K.STAKING, '1JpcbhG3PtPyDS8yumjoBC4EPHnN9tQVwQ');
  assert.strictEqual(K.LOCKS, '1FT1D2jLKeeEFcfG5Zo7WKfYNHH9MMeK5N');
});

test('the ABIs hold only the calls the page makes, with the entry points KoinCity published on chain', () => {
  const ep = (a, m) => a.methods[m].entry_point;
  assert.deepStrictEqual(Object.keys(ABI.staking.methods).sort(), ['claim', 'getStakes', 'getTotalStakes', 'unstake']);
  assert.deepStrictEqual(Object.keys(ABI.lock.methods).sort(), ['getMyTokenLocks', 'getMyTokenLocksCount', 'unlockTokenLock']);
  assert.strictEqual(ep(ABI.staking, 'claim'), 3709549617);
  assert.strictEqual(ep(ABI.staking, 'unstake'), 1161580635);
  assert.strictEqual(ep(ABI.lock, 'unlockTokenLock'), 2862168187);
  for (const m of ['getTotalStakes', 'getStakes']) assert.strictEqual(ABI.staking.methods[m].read_only, true, m);
  for (const m of ['getMyTokenLocksCount', 'getMyTokenLocks']) assert.strictEqual(ABI.lock.methods[m].read_only, true, m);
  for (const m of ['claim', 'unstake']) assert.strictEqual(ABI.staking.methods[m].read_only, false, m);
});

test('built operations call the right contract and carry the wallet as user', async () => {
  const st = new Contract({ id: K.STAKING, abi: ABI.staking }), lk = new Contract({ id: K.LOCKS, abi: ABI.lock });
  const check = async (c, kind, row, ep) => {
    const a = K.callArgs(kind, row, ME);
    const { operation } = await c.functions[a.method](a.args, { onlyOperation: true });
    assert.strictEqual(String(operation.call_contract.contract_id), a.contract);
    assert.strictEqual(operation.call_contract.entry_point, ep);
    const back = await c.decodeOperation(operation);
    return back.args;
  };
  const pool = { id: 42, staked: '4374623543422400' };
  assert.deepStrictEqual(await check(st, 'claim', pool, 3709549617), { contract: 42, user: ME });
  assert.deepStrictEqual(await check(st, 'unstake', pool, 1161580635), { contract: 42, user: ME, amount: '4374623543422400' });
  assert.deepStrictEqual(await check(lk, 'release', { id: 9, ready: true }, 2862168187), { value: 9 });
});

test('page wiring: own view, More menu entry, forwarding page, scripts after the wallet code', () => {
  const head = { kids: [], appendChild(x) { this.kids.push(x); } };
  const c = { URLSearchParams, location: { search: '?view=koincity' }, document: { documentElement: { dataset: {} }, head, createElement: () => ({}), title: 'x' } };
  c.window = c; vm.createContext(c); vm.runInContext(src('js/views.js'), c);
  assert.strictEqual(c.AFP_VIEW, 'koincity'); assert.match(c.document.title, /^KoinCity stakes/);
  const css = head.kids[0].textContent;
  assert.ok(css.includes('html[data-view=koincity] .sec:not(#koincity)'), 'every other section is hidden');
  assert.ok(css.includes('html:not([data-view=koincity]) #koincity{display:none!important}'), 'and it is hidden on every other view');
  const idx = src('index.html');
  assert.ok(idx.includes('<section class="sec" id="koincity">'));
  const at = f => idx.search(new RegExp('src="js/' + f + '\\.js\\?v=\\d+"'));
  assert.ok(at('pools') > 0 && at('pools') < at('koincityabi') && at('koincityabi') < at('koincity'), 'pools.js, then the ABIs, then the page');
  assert.match(src('js/site-nav.js'), /\['koincity\.html', 'KoinCity stakes', /);
  assert.match(src('js/app.js'), /\['koincity\.html', 'KoinCity stakes', /);
  assert.doesNotMatch(src('js/site-nav.js').match(/const LINKS = \[([\s\S]*?)\];/)[1], /koincity/, 'not in the top bar');
  const html = src('koincity.html');
  assert.match(html, /<script src="js\/to-koincity\.js"><\/script>/);
  assert.match(html, /content="0; url=\.\/\?view=koincity"/);
  let to = null; const g = { location: { replace: u => { to = u; } } }; vm.createContext(g); vm.runInContext(src('js/to-koincity.js'), g);
  assert.strictEqual(to, './?view=koincity#koincity');
  assert.ok(src('sw.js').includes("'koincity.html', 'js/to-koincity.js'"));
  // the page reads and sends only through the shared wallet code: no key, no seed, no other signer
  const js = src('js/koincity.js');
  assert.doesNotMatch(js, /privateKey|fromWif|fromSeed|signTransaction|localStorage/);
  assert.match(js, /A\(\)\.send\(\[operation\]/);
  assert.match(js, /A\(\)\.review\(/, 'every call is shown in the review box first');
});

// Audit round 3, AB-042: rows carry the token addresses and the creator, and the trust check names what it knows.
test('AB-042: rows carry token addresses and creator; trust is official, listed, known code, blocked or not checked', () => {
  const [l] = K.pickLocks([lockRow(1, {})], ME, 0);
  assert.strictEqual(l.token, '1Q9o3uTa6L9XMFeUM5yfZyYuyGxn1ai2gx'); assert.strictEqual(l.creator, OTHER);
  assert.deepStrictEqual(K.tokensFor('release', l), [l.token]);
  const UPID = '17t977jJZ7DYKPQsjqtStbpvmde1DditXW', RW = '1Q9o3uTa6L9XMFeUM5yfZyYuyGxn1ai2gx';
  const s = K.stakeRow({ contract: 3, stake_contract_info_result: { create_arguments: { user: OTHER, title: 'x', stakingToken: UPID, rewardsToken: RW } }, user_info_result: { staked: '1', current_user_rewards: '1' } });
  assert.deepStrictEqual([s.stakeToken, s.rewardToken, s.creator], [UPID, RW, OTHER]);
  assert.deepStrictEqual(K.tokensFor('claim', s), [RW]);
  assert.deepStrictEqual(K.tokensFor('unstake', s), [UPID, RW], 'unstake names both tokens');
  const ctx = { official: [UPID], listed: id => id === 'listedXXXXXXXXXXXXXXXXXXXXXXXXXX'.replace(/X/g, '1'), knownCode: id => id === RW };
  assert.strictEqual(K.trustOf(UPID, ctx), 'official');
  assert.strictEqual(K.trustOf(RW, ctx), 'code');
  assert.strictEqual(K.trustOf(RW, { ...ctx, blocked: id => id === RW }), 'blocked', 'blocked beats everything');
  assert.strictEqual(K.trustOf(RW, { official: [] }), 'unchecked');
  assert.strictEqual(K.trustOf('not-an-address', ctx), 'unchecked');
  assert.match(K.warnFor(RW), new RegExp(RW + '[\\s\\S]*own code runs in your transaction and can move your other tokens'));
  // a missing or bad token field never becomes a trusted id
  const [bad] = K.pickLocks([lockRow(2, { token: 'junk', owner: 5 })], ME, 0);
  assert.deepStrictEqual([bad.token, bad.creator], ['', '']);
});
