// AB-099: an announced upgrade of the pool or Baskets contract is shown to EVERY visitor (not only the owner), and the
// page takes no new deposit (add liquidity, zap, first deposit, launch deposit + lock) or Basket sponsor payment while
// one is announced. The check right before a deposit reads the chain again and fails closed.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const root = path.join(__dirname, '..', '..');
const read = (f) => fs.readFileSync(path.join(root, f), 'utf8');
const pools = read('js/pools.js');

test('the upgrade read is not owner-only: refresh() loads it for every visitor', () => {
  assert.match(pools, /loadClaimables\(\), loadUpgrades\(\)\]/);
  const body = pools.slice(pools.indexOf('async function loadUpgrades('), pools.indexOf('function paintUpgrade('));
  assert.doesNotMatch(body, /OWNER/, 'no owner condition around the read');
  assert.match(pools, /if \(kind === 'pool'\) return pool \? \(\(await pool\.functions\.get_upgrade\(\)\)/);
});

test('every deposit path checks first; the check fails closed', () => {
  const fn = (name) => pools.slice(pools.indexOf(`async function ${name}(`), pools.indexOf(`async function ${name}(`) + 1500);
  for (const n of ['doAdd', 'doZap']) assert.match(fn(n), /await upgradeCheck\('pool'\)/, n);
  const create = pools.slice(pools.indexOf('async function doCreate('), pools.indexOf("await op(pool, 'add_liquidity', { from: W.address, token_a: A.id"));
  assert.match(create, /await upgradeCheck\('pool'\)/, 'first deposit');
  assert.match(read('js/launch.js'), /await A\(\)\.upgradeCheck\('pool'\)/, 'launch deposit + lock');
  assert.match(read('js/baskets.js'), /await A\(\)\.upgradeCheck\('baskets'\)/, 'Basket sponsor payment');
  const chk = pools.slice(pools.indexOf('async function upgradeCheck('), pools.indexOf('async function loadOwner('));
  assert.match(chk, /catch \(e\) \{ throw new Error\('Could not check the contract for an announced upgrade/);
  assert.match(pools, /window\.AFP = \{ upgradeCheck,/);
});

test('upgOpen: open from the announcement until allowed_until, not when cancelled or never announced', () => {
  const src = pools.match(/const upgOpen = [^\n]+/)[0];
  const upgOpen = vm.runInNewContext(src.replace('const upgOpen = ', '(').replace(/;\s*$/, '') + ')');
  const now = 1_000_000;
  assert.strictEqual(upgOpen(null, now), false);
  assert.strictEqual(upgOpen({ announced_at: '0', allowed_until: '0' }, now), false);
  assert.strictEqual(upgOpen({ announced_at: '900000', allowed_from: '990000', allowed_until: '1100000' }, now), true, 'announced, window not started yet');
  assert.strictEqual(upgOpen({ announced_at: '900000', allowed_until: '1000000' }, now), true, 'last millisecond');
  assert.strictEqual(upgOpen({ announced_at: '900000', allowed_until: '999999' }, now), false, 'window over');
  assert.strictEqual(upgOpen({ announced_at: '900000', allowed_until: '1100000', cancelled: true }, now), false);
});

test('AB-100: the owner card has a one-way "delay ON" button that reads the chain first and calls enable_upgrade_delay', () => {
  const fn = pools.slice(pools.indexOf('async function doDelayOn('), pools.indexOf('async function doAnnounce('));
  assert.match(fn, /get_upgrade_delay\(\)\)\.result \|\| \{\}\)\.value\) throw new Error\('The upgrade delay is already on/);
  assert.match(fn, /op\(pool, 'enable_upgrade_delay', \{\}\)/);
  assert.match(fn, /await review\(/, 'shown for review before signing');
  assert.match(pools, /\$\('upDelayOn'\)\.onclick = guarded\(doDelayOn\)/);
  assert.match(pools, /\$\('upDelayOn'\)\.hidden = !!V2\.delay \|\| !V5;/);
  assert.match(pools, /if \(!V5\) throw new Error\('Switch the delay on after the pool v5 upload/);
  assert.match(read('index.html'), /id="upDelayOn" type="button" hidden>/);
});

// behaviour: run the real upgrade code from js/pools.js against stubbed chain reads
function load({ poolUp, bkUp, poolThrows = false, bkThrows = false, head = () => Date.now(), localSkew = 0 }) {
  const block = pools.slice(pools.indexOf('  const UPG = {'), pools.indexOf('  async function loadOwner('));
  const ops = pools.slice(pools.indexOf('  const epOf = '), pools.indexOf('  async function send('));
  const el = { hidden: true, textContent: '', setAttribute() {} };
  const ctx = {
    Date: localSkew ? Object.assign(function () {}, { now: () => Date.now() + localSkew }) : Date, Number, Object, String, Error,
    // AB-146(2): the window is judged by the chain's head block time
    provider: { getHeadInfo: async () => { const h = head(); if (h instanceof Error) throw h; return { head_block_time: String(h) }; } },
    CONTRACT: 'POOL', CFG: { baskets: 'BK' },
    window: { BASKETS_ABI: { methods: { request_sponsor: { entry_point: 22 } } }, POOL_ABI: { methods: { add_liquidity: { entry_point: 11 } } } },
    pool: { functions: { get_upgrade: async () => { if (poolThrows) throw new Error('node'); return { result: poolUp }; } } },
    bkC: () => ({ functions: { get_upgrade: async () => { if (bkThrows) throw new Error('node'); return { result: bkUp }; } } }),
    document: { getElementById: (id) => (id === 'upgNotice' ? ctx._made : { parentNode: { insertBefore: (e) => { ctx._made = e; } } }), createElement: () => el, body: {} },
  };
  vm.createContext(ctx);
  vm.runInContext(block + ops + '\nthis.api = { upgradeCheck, upgradeCheckOps, loadUpgrades };', ctx);
  return { ...ctx.api, banner: () => ctx._made };
}
const OPEN = { announced_at: String(Date.now() - 1000), allowed_from: String(Date.now() - 1000), allowed_until: String(Date.now() + 3600e3) };

test('upgradeCheck refuses while a pool window is open, and when the read fails; passes when none is announced', async () => {
  await assert.rejects(load({ poolUp: OPEN }).upgradeCheck('pool'), /Upgrade announced for the pool contract/);
  await assert.rejects(load({ poolUp: {}, poolThrows: true }).upgradeCheck('pool'), /Could not check the contract for an announced upgrade/);
  await load({ poolUp: { announced_at: '0', allowed_until: '0' } }).upgradeCheck('pool');
});

test('a failing Baskets read never blocks a pool deposit; it blocks a sponsor payment', async () => {
  const x = load({ poolUp: {}, bkThrows: true });
  await x.upgradeCheckOps([{ call_contract: { contract_id: 'POOL', entry_point: 11 } }]);
  await assert.rejects(x.upgradeCheckOps([{ call_contract: { contract_id: 'BK', entry_point: 22 } }]), /Could not check/);
  // other operations (swaps, approves, withdrawals) are never checked
  await load({ poolUp: OPEN }).upgradeCheckOps([{ call_contract: { contract_id: 'POOL', entry_point: 99 } }]);
});

test('the last-moment check in send() catches an open window on a deposit operation', async () => {
  await assert.rejects(load({ poolUp: OPEN }).upgradeCheckOps([{ call_contract: { contract_id: 'POOL', entry_point: 11 } }]), /New deposits into pools are paused/);
  assert.match(pools, /async function send\(ops, label, opts = \{\}\) \{\n[^\n]*\n    await upgradeCheckOps\(ops\);/);
});

test('every visitor gets the banner when a window is open', async () => {
  const x = load({ poolUp: OPEN, bkUp: {} });
  await x.loadUpgrades();
  assert.strictEqual(x.banner().hidden, false);
  assert.match(x.banner().textContent, /Upgrade announced for the pool contract/);
});

test('AB-146(2): the deposit check uses the chain\'s clock: a visitor whose clock runs a day ahead still sees the window open', async () => {
  const day = 864e5;
  await assert.rejects(load({ poolUp: OPEN, localSkew: 2 * day }).upgradeCheck('pool'), /Upgrade announced for the pool contract/);
  // and the other way: a clock a day behind does not keep a closed window open
  const closed = { announced_at: String(Date.now() - 9 * day), allowed_from: String(Date.now() - 8 * day), allowed_until: String(Date.now() - 1000) };
  await load({ poolUp: closed, localSkew: -2 * day }).upgradeCheck('pool');
});

test('AB-146(2): no chain time, no deposit (fail closed)', async () => {
  await assert.rejects(load({ poolUp: {}, head: () => new Error('node down') }).upgradeCheck('pool'), /Could not check the contract for an announced upgrade/);
  await assert.rejects(load({ poolUp: {}, head: () => 0 }).upgradeCheck('pool'), /Could not check the contract for an announced upgrade/);
});
