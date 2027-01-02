// AB-188: the sealed swap lock (contracts/swaplock) has one deploy path in the repo, contracts/swaplock/deploy.js: ONE
// transaction that uploads the audited build with all three authorize flags on AND calls initialize, paid by the owner
// wallet and signed by the contract key; confirm reads get_info back. On mainnet only KOIN can be listed (AB-187).
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const { setupOps, readSettings, publishedSettings, settingsBytes, checkInitialize, infoProblems, sameChain, isMainnetId, FLAGS, MAINNET_KOIN, MAINNET_CHAIN_ID, SWAPLOCK_WASM_SHA256 } = require('../../contracts/swaplock/deploy.js');

const FEE = '17sSArs9dkLDbDjt9Vj3vjKz3Uw3o7pvQJ', VUSDT = '12VoHz41a4HtfiyhTWbg9RXqGMRbYk6pXh', LOCK = '1KfQ4ACh1xX2b6nRgW6rKabDakC8S1MohD';
const good = { fee_to: FEE, fee_bps: 15, caps: [{ token: MAINNET_KOIN, cap: '100000000000' }], tokens: [MAINNET_KOIN] };

test('AB-188: the set-up is the upload with all three flags on, then initialize with the settings, in that order', async () => {
  const calls = [];
  const INIT = { call_contract: { contract_id: LOCK, entry_point: 1192148610, args: settingsBytes(good).toString('base64') } };
  class C {
    constructor(o) { calls.push(['new', o.id]); this.functions = { initialize: async (a, o2) => { calls.push(['initialize', a, o2]); return { operation: INIT }; } }; }
    async deploy(o) { calls.push(['deploy', o]); return { operation: { upload_contract: 'up' } }; }
  }
  const ops = await setupOps(null, { address: LOCK }, good, Buffer.from([0, 97, 115, 109]), { methods: {} }, C);
  assert.deepStrictEqual(ops, [{ upload_contract: 'up' }, INIT]);
  const d = calls.find(c => c[0] === 'deploy')[1];
  assert.strictEqual(d.authorizesCallContract, true);
  assert.strictEqual(d.authorizesTransactionApplication, true);
  assert.strictEqual(d.authorizesUploadContract, true);
  assert.strictEqual(d.onlyOperation, true);
  assert.deepStrictEqual(calls.find(c => c[0] === 'initialize')[1], good);
  assert.deepStrictEqual(FLAGS, { authorizesCallContract: true, authorizesTransactionApplication: true, authorizesUploadContract: true });
});

test('AB-188 + AB-187: settings are checked like initialize checks them; mainnet lists KOIN only', () => {
  assert.deepStrictEqual(readSettings(good, { mainnet: true, contract: LOCK }), good);
  assert.throws(() => readSettings({ ...good, tokens: [MAINNET_KOIN, VUSDT] }, { mainnet: true }), /only KOIN/);
  assert.throws(() => readSettings({ ...good, tokens: [VUSDT] }, { mainnet: true }), /only KOIN/);
  assert.deepStrictEqual(readSettings({ ...good, tokens: [VUSDT] }, { mainnet: false }).tokens, [VUSDT], 'a test network may list others');
  assert.throws(() => readSettings({ ...good, fee_bps: 16 }), /0 to 15/);
  assert.throws(() => readSettings({ ...good, fee_to: '' }), /needs a fee wallet/);
  assert.throws(() => readSettings({ ...good, fee_to: LOCK }, { contract: LOCK }), /not the lock itself/);
  assert.throws(() => readSettings({ ...good, tokens: [] }), /1 to 10/);
  assert.throws(() => readSettings({ ...good, tokens: [VUSDT, VUSDT] }), /1 to 10 different/);
  assert.throws(() => readSettings({ ...good, caps: [{ token: VUSDT, cap: '0' }] }), /above 0/);
  assert.throws(() => readSettings({ ...good, caps: [{ token: VUSDT, cap: '5' }, { token: VUSDT, cap: '6' }] }), /only one fee cap/);
});

test('AB-188: confirm compares get_info with the file: template, fee wallet, fee, tokens, caps, no locks yet', () => {
  const info = { template: 'afp-htlc/1', lock_count: '0', settings: { ...good } };
  assert.deepStrictEqual(infoProblems(info, good), []);
  assert.match(infoProblems({ ...info, template: 'koinos-tools-htlc/3' }, good).join(), /template/);
  assert.match(infoProblems({ ...info, settings: { ...info.settings, fee_to: VUSDT } }, good).join(), /fee wallet/);
  assert.match(infoProblems({ ...info, settings: { ...info.settings, fee_bps: 0 } }, good).join(), /fee differs/);
  assert.match(infoProblems({ ...info, settings: { ...info.settings, tokens: [MAINNET_KOIN, VUSDT] } }, good).join(), /tokens differ/);
  assert.match(infoProblems({ ...info, settings: { ...info.settings, caps: [{ token: MAINNET_KOIN, cap: '1' }] } }, good).join(), /caps differ/);
  assert.match(infoProblems({ ...info, settings: { ...info.settings, caps: [] } }, good).join(), /caps differ/);
  assert.match(infoProblems({ ...info, lock_count: '2' }, good).join(), /already has locks/);
  assert.ok(infoProblems(null, good).length > 0);
});

test('AB-188 review: on mainnet the fee is 0.15% and goes to the fee wallet in js/pools-config.js, nothing else', () => {
  const other = '1KoxeNMCRjwYTmigXYrmmpXr7Gt3z7L4dL';
  assert.throws(() => readSettings({ ...good, fee_to: other }, { mainnet: true, contract: LOCK }), /fee wallet in js\/pools-config\.js/);
  assert.throws(() => readSettings({ ...good, fee_bps: 0, fee_to: '' }, { mainnet: true, contract: LOCK }), /fee_bps 15/);
  assert.throws(() => readSettings({ ...good, fee_bps: 10 }, { mainnet: true, contract: LOCK }), /fee_bps 15/);
  assert.strictEqual(readSettings({ ...good, fee_to: other, fee_bps: 0 }, { mainnet: false, contract: LOCK }).fee_to, other, 'a test network may use any wallet');
});

test('AB-281: mainnet takes only the published caps and tokens; a missing or different KOIN cap is refused', () => {
  const main = { mainnet: true, contract: LOCK };
  assert.deepStrictEqual(publishedSettings(), good, 'the owner chose 1,000 KOIN (2026-12-21); one published place: js/pools-config.js');
  assert.deepStrictEqual(readSettings(publishedSettings(), main), good);
  for (const caps of [undefined, [], [{ token: MAINNET_KOIN, cap: '1' }], [{ token: MAINNET_KOIN, cap: '1000' }], [{ token: MAINNET_KOIN, cap: '1000000000000' }],
    [{ token: VUSDT, cap: '100000000000' }], [...good.caps, { token: VUSDT, cap: '5' }]]) {
    assert.throws(() => readSettings({ ...good, caps }, main), /exactly the published ones/, JSON.stringify(caps));
  }
  assert.deepStrictEqual(readSettings({ ...good, caps: [] }, { mainnet: false }).caps, [], 'a test network may use others');
});

test('AB-281: no published KOIN cap = nothing is prepared', () => {
  const file = path.join(fs.mkdtempSync(path.join(require('node:os').tmpdir(), 'afp-cfg-')), 'c.js');
  for (const lock of [undefined, { feeBps: 15, caps: [], tokens: [MAINNET_KOIN] }, { feeBps: 15, caps: [{ token: VUSDT, cap: '1' }], tokens: [MAINNET_KOIN] }]) {
    fs.writeFileSync(file, `window.POOLS_CONFIG = ${JSON.stringify({ feeTo: FEE, koinosSwapLock: lock })};`);
    assert.throws(() => publishedSettings(file), /no swap lock settings with a KOIN fee cap/);
  }
});

test('AB-283: the network is compared as bytes, however the node writes its id', () => {
  const b = Buffer.from(MAINNET_CHAIN_ID, 'base64');
  for (const same of [MAINNET_CHAIN_ID, b.toString('base64'), b.toString('base64url'), `0x${b.toString('hex')}`]) {
    assert.strictEqual(isMainnetId(same), true, same);
    assert.strictEqual(sameChain(same, MAINNET_CHAIN_ID), true);
  }
  const other = Buffer.from(b); other[20] ^= 1;
  assert.strictEqual(isMainnetId(other.toString('base64')), false);
  // an answer that is no chain id is never taken for "a test network"
  for (const bad of [undefined, null, '', 'x', '%%%', MAINNET_CHAIN_ID.slice(0, 20)]) assert.throws(() => isMainnetId(bad), /network id can not be read/);
});

test('AB-283: the audited build is pinned in the script, the same one the pages recognise; nobody types it', () => {
  const src = fs.readFileSync(path.join(__dirname, '..', '..', 'contracts', 'swaplock', 'deploy.js'), 'utf8');
  const kt = fs.readFileSync(path.join(__dirname, '..', '..', 'kt', 'tools', 'cross-chain-swap', 'src', 'koinos.js'), 'utf8');
  assert.match(kt, new RegExp(`'?${SWAPLOCK_WASM_SHA256}'?: 'afp-htlc/1'`));
  assert.doesNotMatch(src, /--sha/);
  assert.doesNotMatch(src, /[!=]== MAINNET_CHAIN_ID/, 'never a text compare');
  assert.match(src, /if \(wasm !== SWAPLOCK_WASM_SHA256\) throw/);
  assert.match(src, /if \(sha256\(bytecode\) !== SWAPLOCK_WASM_SHA256\) no\(/);
  assert.match(src, /if \(f\.wasm_sha256 !== SWAPLOCK_WASM_SHA256\) no\(/);
});

test('RUN 6 review: initialize is checked byte by byte without the ABI, so a dropped fee cap can not pass', () => {
  // worked out separately with koilib and the audited ABI
  const hex = '0a19004b5a904b1e553af014d978e2e8ac259e2c849fb7fd7722b3100f1a220a19005ab1bb0eeb625084b7818ca3cfcd9a18336737bea5faf2c01080d0dbc3f4022219005ab1bb0eeb625084b7818ca3cfcd9a18336737bea5faf2c0';
  assert.strictEqual(settingsBytes(good).toString('hex'), hex);
  const op = (args, more = {}) => ({ call_contract: { contract_id: LOCK, entry_point: 1192148610, args: args.toString('base64'), ...more } });
  checkInitialize(op(Buffer.from(hex, 'hex')), LOCK, good);
  assert.throws(() => checkInitialize(op(settingsBytes({ ...good, caps: [] })), LOCK, good), /exactly these settings/);
  assert.throws(() => checkInitialize(op(settingsBytes(good), { entry_point: 1 }), LOCK, good), /exactly these settings/);
  assert.throws(() => checkInitialize(op(settingsBytes(good), { contract_id: FEE }), LOCK, good), /exactly these settings/);
  assert.throws(() => checkInitialize({ upload_contract: {} }, LOCK, good), /exactly these settings/);
});
