// Owner page "Send prepared Baskets setup": the owner wallet only signs a contracts/baskets/deploy.js file that uploads
// the code it names to a new address (call + upload flags on) and initializes it with the connected owner, the official
// vUSDT, the site's fee wallet and Carl's settings, paid by the owner wallet.
const test = require('node:test');
const assert = require('node:assert');
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const root = path.join(__dirname, '..', '..');
const { checkPreparedBaskets, basketsSetupOps } = require('../../js/prepared-upload.js');

globalThis.window = globalThis; globalThis.self = globalThis;
require('../../vendor/koilib-9.4.1.min.js');
const { Transaction, Contract, Signer } = globalThis;

const ABI = JSON.parse(fs.readFileSync(path.join(root, 'contracts', 'baskets', 'build', 'baskets-abi.json'), 'utf8'));
const key = Signer.fromSeed('afp-test-baskets-key'), owner = Signer.fromSeed('afp-test-owner'), other = Signer.fromSeed('afp-test-other');
const BK = key.address, OWNER = owner.address, OTHER = other.address;
const VUSDT = '12VoHz41a4HtfiyhTWbg9RXqGMRbYk6pXh', FEE_TO = '17sSArs9dkLDbDjt9Vj3vjKz3Uw3o7pvQJ';
const SETTINGS = { price_per_week: '1000000000', max_active: 50, request_fee: '100000000' };
const code = crypto.randomBytes(700), sha = crypto.createHash('sha256').update(code).digest('hex');
const CHAIN = 'EiBZK_GGVP0H_fXVAM3j6EAuz3-B-l3ejxRSewi7qIBfSA==', NONCE = 'KAc=';
const rebuildId = async t => { const h = t.header; return (await Transaction.prepareTransaction({ header: { chain_id: h.chain_id, rc_limit: h.rc_limit, nonce: h.nonce, payer: h.payer, ...(h.payee ? { payee: h.payee } : {}) }, operations: JSON.parse(JSON.stringify(t.operations)) })).id; };
const init = (o = {}) => ({ owner: OWNER, pay_token: VUSDT, fee_to: FEE_TO, ...SETTINGS, ...o });
// exactly what contracts/baskets/deploy.js builds (koilib deploy() + initialize, signer = the contract key)
const deployOps = async (initArgs = init(), flags = {}) => {
  const c = new Contract({ id: BK, abi: ABI, signer: key, bytecode: code });
  return JSON.parse(JSON.stringify([
    (await c.deploy({ abi: JSON.stringify(ABI), authorizesCallContract: true, authorizesTransactionApplication: true, authorizesUploadContract: true, ...flags, onlyOperation: true })).operation,
    (await c.functions.initialize(initArgs, { onlyOperation: true })).operation,
  ]));
};
const prep = async (ops, header = {}) => {
  const tx = await Transaction.prepareTransaction({ header: { chain_id: CHAIN, rc_limit: '9000000000', nonce: NONCE, payer: OWNER, ...header }, operations: ops });
  await key.signTransaction(tx);
  return JSON.parse(JSON.stringify(tx));
};
const fileOf = async (ops, header, meta = {}) => JSON.stringify({ what: 'baskets-deploy', contract: BK, owner: OWNER, fee_to: FEE_TO, pay_token: VUSDT, ...SETTINGS, wasm_sha256: sha, ...meta, transaction: await prep(ops, header) });
const want = { owner: OWNER, feeTo: FEE_TO, payToken: VUSDT, settings: SETTINGS, wasmSha256: sha, nonce: NONCE, chainId: CHAIN, rebuildId,
  expectedOps: (contract, b64) => basketsSetupOps(Contract, ABI, contract, b64, init()) };

test('js/basketsabi.js is generated from the contract build ABI', () => {
  const abi = fs.readFileSync(path.join(root, 'contracts', 'baskets', 'build', 'baskets-abi.json'), 'utf8');
  const exp = '// Generated from contracts/baskets/build/baskets-abi.json - do not edit by hand\nwindow.BASKETS_ABI = ' + JSON.stringify(JSON.parse(abi)) + ';\n';
  assert.strictEqual(fs.readFileSync(path.join(root, 'js', 'basketsabi.js'), 'utf8'), exp);
});

test('the page builds the same two operations as deploy.js', async () => {
  const ops = await deployOps();
  assert.deepStrictEqual(await basketsSetupOps(Contract, ABI, BK, ops[0].upload_contract.bytecode, init()), ops);
});

test('deploy.js and the page use the same flags, settings and fee wallet', () => {
  const d = fs.readFileSync(path.join(root, 'contracts', 'baskets', 'deploy.js'), 'utf8');
  assert.match(d, /const SETTINGS = \{ price_per_week: String\(10 \* E8\), max_active: 50, request_fee: String\(1 \* E8\) \};/);
  assert.match(d, /const FLAGS = \{ authorizesCallContract: true, authorizesTransactionApplication: true, authorizesUploadContract: true \};/, 'AB-062: all three flags on at set-up, so the contract key alone can never make the contract pay');
  assert.match(d, /v\.meta\.authorizes_call_contract && v\.meta\.authorizes_upload_contract && v\.meta\.authorizes_transaction_application\) : null, 'all three permission flags on'\]/, 'confirm checks all three flags after a set-up');
  assert.match(d, /process\.env\.PAY_TOKEN \|\| '12VoHz41a4HtfiyhTWbg9RXqGMRbYk6pXh'/);
  const p = fs.readFileSync(path.join(root, 'js', 'pools.js'), 'utf8');
  assert.match(p, /const BASKETS_SETTINGS = \{ price_per_week: '1000000000', max_active: 50, request_fee: '100000000' \};/);
  assert.match(p, /fee_to: CFG\.feeTo, \.\.\.BASKETS_SETTINGS/);
  assert.match(fs.readFileSync(path.join(root, 'js', 'pools-config.js'), 'utf8'), /feeTo: '17sSArs9dkLDbDjt9Vj3vjKz3Uw3o7pvQJ'/);
  const f = p.slice(p.indexOf('async function doSendBaskets('), p.indexOf('function renderFees()'));
  assert.ok(f.indexOf('checkPreparedBaskets') < f.indexOf('await review(') && f.indexOf('await review(') < f.indexOf('signTransaction'));
  assert.match(f, /checkSigned\(signed, r\.tx/);
});

test('a good set-up file passes and shows the fingerprint and where payments go', async () => {
  const r = await checkPreparedBaskets(await fileOf(await deployOps()), want);
  assert.deepStrictEqual(r.errors, []);
  assert.ok(r.rows.some(([l, v]) => l === 'Code fingerprint' && v === sha));
  assert.ok(r.rows.some(([l, v]) => l === 'Payments go to' && v === FEE_TO));
});

test('the page only sets up the committed Baskets build (initialize runs under the owner\'s signature)', async () => {
  const built = crypto.createHash('sha256').update(fs.readFileSync(path.join(root, 'contracts', 'baskets', 'build', 'release', 'baskets.wasm'))).digest('hex');
  assert.match(fs.readFileSync(path.join(root, 'js', 'pools.js'), 'utf8'), new RegExp(`const BASKETS_WASM_SHA256 = '${built}';`));
  const good = await fileOf(await deployOps());
  assert.strictEqual((await checkPreparedBaskets(good, { ...want, wasmSha256: built })).ok, false, 'other code than the build');
  assert.strictEqual((await checkPreparedBaskets(good, { ...want, wasmSha256: undefined })).ok, false, 'no fingerprint given: refused');
});

const bad = {
  'not JSON': async () => 'nope',
  'a pool upgrade file': async () => fileOf(await deployOps(), {}, { what: 'upgrade' }),
  'initialize with another owner': async () => fileOf(await deployOps(init({ owner: OTHER }))),
  'payments to another wallet': async () => fileOf(await deployOps(init({ fee_to: OTHER })), {}, { fee_to: OTHER }),
  'payments elsewhere, file claims the fee wallet': async () => fileOf(await deployOps(init({ fee_to: OTHER }))),
  'another pay token': async () => fileOf(await deployOps(init({ pay_token: OTHER }))),
  'a higher price': async () => fileOf(await deployOps(init({ price_per_week: '2000000000' }))),
  'no request fee': async () => fileOf(await deployOps(init({ request_fee: '0' }))),
  'max_active 1': async () => fileOf(await deployOps(init({ max_active: 1 }))),
  'upload flag off': async () => fileOf(await deployOps(init(), { authorizesUploadContract: false })),
  'call flag off': async () => fileOf(await deployOps(init(), { authorizesCallContract: false })),
  'the upload only': async () => fileOf((await deployOps()).slice(0, 1)),
  'a third operation': async () => { const o = await deployOps(); return fileOf([...o, o[1]]); },
  'initialize first': async () => { const o = await deployOps(); return fileOf([o[1], o[0]]); },
  'paid by the contract': async () => fileOf(await deployOps(), { payer: BK }),
  'another payee': async () => fileOf(await deployOps(), { payee: OTHER }),
  'stale nonce': async () => fileOf(await deployOps(), { nonce: 'KAY=' }),
  'another network': async () => fileOf(await deployOps(), { chain_id: 'EiAAAA==' }),
  'wrong fingerprint': async () => fileOf(await deployOps(), {}, { wasm_sha256: 'ab'.repeat(32) }),
  'id that does not match': async () => { const f = JSON.parse(await fileOf(await deployOps())); f.transaction.id = '0x1220' + 'cd'.repeat(32); return JSON.stringify(f); },
};
for (const [name, make] of Object.entries(bad)) {
  test('refused: ' + name, async () => {
    const r = await checkPreparedBaskets(await make(), want);
    assert.strictEqual(r.ok, false, JSON.stringify(r.errors));
  });
}

test('the Owner page has the button and loads the ABI before pools.js', () => {
  const html = fs.readFileSync(path.join(root, 'index.html'), 'utf8');
  assert.match(html, /id="bkSend"/);
  assert.match(html, /id="bkFile"/);
  assert.ok(html.indexOf('js/basketsabi.js') > 0 && html.indexOf('js/basketsabi.js') < html.indexOf('js/pools.js'));
});

// Audit round 3: the Baskets upgrade has its own Owner page buttons (never the pool's), shown once Baskets is live
test('Owner page: Baskets upgrade buttons announce, cancel and send on the Baskets contract', () => {
  const html = fs.readFileSync(path.join(root, 'index.html'), 'utf8'), js = fs.readFileSync(path.join(root, 'js', 'pools.js'), 'utf8');
  for (const id of ['bkUp', 'bkUpNow', 'bkAnnounce', 'bkCancel', 'bkUpSend', 'bkUpFile']) assert.ok(html.includes(`id="${id}"`), id);
  assert.match(js, /\$\('bkUp'\)\.hidden = !CFG\.baskets;/);
  // RUN 5 AB-123: the announcement names this build and the three flags (tests/site/baskets-announce-rs5.test.js)
  assert.match(js, /send\(\[await op\(bkC\(\), 'announce_upgrade', \{ code_sha256: b64url\(BASKETS_WASM_SHA256\), [^}]*\}\)\], 'Announce Baskets upgrade'\)/);
  assert.match(js, /send\(\[await op\(bkC\(\), 'cancel_upgrade', \{\}\)\], 'Cancel Baskets upgrade'\)/);
  assert.match(js, /doSendPrepared\(fo, BASKETS_TARGET\(\)\)/);
  assert.match(js, /const bkC = \(\) => new Contract\(\{ id: CFG\.baskets, abi: window\.BASKETS_ABI, provider \}\);/);
});
