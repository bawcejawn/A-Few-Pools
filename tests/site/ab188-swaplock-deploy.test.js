// AB-188: the sealed swap lock (contracts/swaplock) has one deploy path in the repo, contracts/swaplock/deploy.js: ONE
// transaction that uploads the audited build with all three authorize flags on AND calls initialize, paid by the owner
// wallet and signed by the contract key; confirm reads get_info back. On mainnet only KOIN can be listed (AB-187).
const test = require('node:test');
const assert = require('node:assert');
const { setupOps, readSettings, infoProblems, FLAGS, MAINNET_KOIN } = require('../../contracts/swaplock/deploy.js');

const FEE = '17sSArs9dkLDbDjt9Vj3vjKz3Uw3o7pvQJ', VUSDT = '12VoHz41a4HtfiyhTWbg9RXqGMRbYk6pXh', LOCK = '1KfQ4ACh1xX2b6nRgW6rKabDakC8S1MohD';
const good = { fee_to: FEE, fee_bps: 15, caps: [], tokens: [MAINNET_KOIN] };

test('AB-188: the set-up is the upload with all three flags on, then initialize with the settings, in that order', async () => {
  const calls = [];
  class C {
    constructor(o) { calls.push(['new', o.id]); this.functions = { initialize: async (a, o2) => { calls.push(['initialize', a, o2]); return { operation: { call_contract: 'init' } }; } }; }
    async deploy(o) { calls.push(['deploy', o]); return { operation: { upload_contract: 'up' } }; }
  }
  const ops = await setupOps(null, { address: LOCK }, good, Buffer.from([0, 97, 115, 109]), { methods: {} }, C);
  assert.deepStrictEqual(ops, [{ upload_contract: 'up' }, { call_contract: 'init' }]);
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
  const info = { template: 'afp-htlc/1', lock_count: '0', settings: { fee_to: FEE, fee_bps: 15, caps: [], tokens: [MAINNET_KOIN] } };
  assert.deepStrictEqual(infoProblems(info, good), []);
  assert.match(infoProblems({ ...info, template: 'koinos-tools-htlc/3' }, good).join(), /template/);
  assert.match(infoProblems({ ...info, settings: { ...info.settings, fee_to: VUSDT } }, good).join(), /fee wallet/);
  assert.match(infoProblems({ ...info, settings: { ...info.settings, fee_bps: 0 } }, good).join(), /fee differs/);
  assert.match(infoProblems({ ...info, settings: { ...info.settings, tokens: [MAINNET_KOIN, VUSDT] } }, good).join(), /tokens differ/);
  assert.match(infoProblems({ ...info, settings: { ...info.settings, caps: [{ token: MAINNET_KOIN, cap: '1' }] } }, good).join(), /caps differ/);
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
