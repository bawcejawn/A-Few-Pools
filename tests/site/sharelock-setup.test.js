// Owner page "Send prepared liquidity lock setup": the owner wallet only signs a contracts/sharelock/deploy.js file
// that uploads EXACTLY the committed lock build to a new address, with all three permission flags on and the page's
// own ABI, plus initialize naming this site's pool contract, paid by the connected owner wallet.
const test = require('node:test');
const assert = require('node:assert');
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const root = path.join(__dirname, '..', '..');
const { checkPreparedSharelock, sharelockSetupOps } = require('../../js/prepared-upload.js');

globalThis.window = globalThis; globalThis.self = globalThis;
require('../../vendor/koilib-9.4.1.min.js');
const { Transaction, Contract, Signer } = globalThis;

const ABI = JSON.parse(fs.readFileSync(path.join(root, 'contracts', 'sharelock', 'build', 'sharelock-abi.json'), 'utf8'));
const key = Signer.fromSeed('afp-test-sharelock-key'), owner = Signer.fromSeed('afp-test-owner'), other = Signer.fromSeed('afp-test-other');
const VT = key.address, OWNER = owner.address, OTHER = other.address, POOL = Signer.fromSeed('afp-test-pool').address;
const code = crypto.randomBytes(600), sha = crypto.createHash('sha256').update(code).digest('hex');
const CHAIN = 'EiBZK_GGVP0H_fXVAM3j6EAuz3-B-l3ejxRSewi7qIBfSA==', NONCE = 'KAc=';
const rebuildId = async t => { const h = t.header; return (await Transaction.prepareTransaction({ header: { chain_id: h.chain_id, rc_limit: h.rc_limit, nonce: h.nonce, payer: h.payer, ...(h.payee ? { payee: h.payee } : {}) }, operations: JSON.parse(JSON.stringify(t.operations)) })).id; };
// exactly what contracts/sharelock/deploy.js builds (koilib deploy(), signer = the contract key)
const deployOps = async (flags = {}, opts = {}) => {
  const c = new Contract({ id: opts.id || VT, abi: ABI, signer: key, bytecode: opts.code || code });
  return JSON.parse(JSON.stringify([
    (await c.deploy({ abi: opts.abi || JSON.stringify(ABI), authorizesCallContract: true, authorizesTransactionApplication: true, authorizesUploadContract: true, ...flags, onlyOperation: true })).operation,
    (await c.functions.initialize({ pool: opts.pool || POOL }, { onlyOperation: true })).operation,
  ]));
};
const prep = async (ops, header = {}) => {
  const tx = await Transaction.prepareTransaction({ header: { chain_id: CHAIN, rc_limit: '5000000000', nonce: NONCE, payer: OWNER, ...header }, operations: ops });
  await key.signTransaction(tx);
  return JSON.parse(JSON.stringify(tx));
};
const fileOf = async (ops, header, meta = {}) => JSON.stringify({ what: 'sharelock-deploy', contract: VT, owner: OWNER, pool: POOL, wasm_sha256: sha, ...meta, transaction: await prep(ops, header) });
const expectedOps = (contract, b64) => sharelockSetupOps(Contract, ABI, contract, b64, POOL);
const want = { owner: OWNER, pool: POOL, wasmSha256: sha, nonce: NONCE, chainId: CHAIN, rebuildId, expectedOps };

test('js/sharelockabi.js is generated from the contract build ABI', () => {
  const abi = fs.readFileSync(path.join(root, 'contracts', 'sharelock', 'build', 'sharelock-abi.json'), 'utf8');
  const exp = '// Generated from contracts/sharelock/build/sharelock-abi.json - do not edit by hand\nwindow.SHARELOCK_ABI = ' + JSON.stringify(JSON.parse(abi)) + ';\n';
  assert.strictEqual(fs.readFileSync(path.join(root, 'js', 'sharelockabi.js'), 'utf8'), exp);
});

test('the page builds the same upload + initialize as deploy.js, and both switch all three flags on', async () => {
  const ops = await deployOps();
  assert.strictEqual(JSON.stringify(await sharelockSetupOps(Contract, ABI, VT, ops[0].upload_contract.bytecode, POOL)), JSON.stringify(ops));
  const d = fs.readFileSync(path.join(root, 'contracts', 'sharelock', 'deploy.js'), 'utf8');
  assert.match(d, /c\.functions\.initialize\(\{ pool \}, \{ onlyOperation: true \}\)/);
  assert.match(d, /const FLAGS = \{ authorizesCallContract: true, authorizesTransactionApplication: true, authorizesUploadContract: true \};/);
});

test('a good set-up file passes and shows the fingerprint', async () => {
  const r = await checkPreparedSharelock(await fileOf(await deployOps()), want);
  assert.deepStrictEqual(r.errors, []);
  assert.ok(r.rows.some(([l, v]) => l === 'Code fingerprint' && v === sha));
  assert.ok(r.rows.some(([l, v]) => l === 'New liquidity lock contract' && v === VT));
  assert.ok(r.rows.some(([l, v]) => l === 'Pool contract it holds shares of' && v === POOL));
});

test('the page only uploads the committed lock build, and checks the file before the review and Kondor', async () => {
  const built = crypto.createHash('sha256').update(fs.readFileSync(path.join(root, 'contracts', 'sharelock', 'build', 'release', 'sharelock.wasm'))).digest('hex');
  const p = fs.readFileSync(path.join(root, 'js', 'pools.js'), 'utf8');
  assert.match(p, new RegExp(`const SHARELOCK_WASM_SHA256 = '${built}';`));
  const good = await fileOf(await deployOps());
  assert.strictEqual((await checkPreparedSharelock(good, { ...want, wasmSha256: built })).ok, false, 'other code than the build');
  assert.strictEqual((await checkPreparedSharelock(good, { ...want, wasmSha256: undefined })).ok, false, 'no fingerprint given: refused');
  const f = p.slice(p.indexOf('async function doSendFrozen('), p.indexOf('function renderFees()'));
  assert.match(p, /const doSendSharelock = fileObj => doSendFrozen\('sharelock', fileObj\);/);
  assert.match(p, /ops: \(abi, c, b\) => window\.AFPPrepared\.sharelockSetupOps\(Contract, abi, c, b, CFG\.contract\)/);
  assert.match(p, /check: \(t, w\) => window\.AFPPrepared\.checkPreparedSharelock\(t, w\)/);
  assert.ok(f.indexOf('K.check(') < f.indexOf('await review(') && f.indexOf('await review(') < f.indexOf('signTransaction'));
  assert.match(f, /checkSigned\(signed, r\.tx/);
  assert.match(f, /W\.address !== OWNER/);
});

const bad = {
  'not JSON': async () => 'nope',
  'a Baskets file': async () => fileOf(await deployOps(), {}, { what: 'baskets-deploy' }),
  'a Roadmap votes file': async () => fileOf(await deployOps(), {}, { what: 'votes-deploy' }),
  'the file names another pool': async () => fileOf(await deployOps(), {}, { pool: OTHER }),
  'a pool upgrade file': async () => fileOf(await deployOps(), {}, { what: 'upgrade' }),
  'upload flag off (code could be replaced)': async () => fileOf(await deployOps({ authorizesUploadContract: false })),
  'call flag off': async () => fileOf(await deployOps({ authorizesCallContract: false })),
  'transaction flag off': async () => fileOf(await deployOps({ authorizesTransactionApplication: false })),
  'another ABI': async () => fileOf(await deployOps({}, { abi: '{}' })),
  'upload to another address than the file names': async () => fileOf(await deployOps({}, { id: OTHER })),
  'the owner wallet as the contract': async () => fileOf(await deployOps({}, { id: OWNER }), {}, { contract: OWNER }),
  'another owner (payer)': async () => fileOf(await deployOps(), {}, { owner: OTHER }),
  'a third operation': async () => { const o = await deployOps(); return fileOf([...o, { call_contract: { contract_id: VT, entry_point: 1, args: '' } }]); },
  'no initialize': async () => fileOf((await deployOps()).slice(0, 1)),
  'initialize with another pool': async () => fileOf(await deployOps({}, { pool: OTHER })),
  'initialize with another pool, file says so too': async () => fileOf(await deployOps({}, { pool: OTHER }), {}, { pool: OTHER }),
  'initialize first, upload second': async () => fileOf((await deployOps()).reverse()),
  'paid by the contract': async () => fileOf(await deployOps(), { payer: VT }),
  'another payee': async () => fileOf(await deployOps(), { payee: OTHER }),
  'stale nonce': async () => fileOf(await deployOps(), { nonce: 'KAY=' }),
  'another network': async () => fileOf(await deployOps(), { chain_id: 'EiAAAA==' }),
  'wrong fingerprint': async () => fileOf(await deployOps(), {}, { wasm_sha256: 'ab'.repeat(32) }),
  'other code than the file names': async () => fileOf(await deployOps({}, { code: crypto.randomBytes(600) })),
  'id that does not match': async () => { const f = JSON.parse(await fileOf(await deployOps())); f.transaction.id = '0x1220' + 'cd'.repeat(32); return JSON.stringify(f); },
};
for (const [name, make] of Object.entries(bad)) {
  test('refused: ' + name, async () => {
    const r = await checkPreparedSharelock(await make(), want);
    assert.strictEqual(r.ok, false, JSON.stringify(r.errors));
  });
}

test('the Owner page has the button, hides it once the contract is configured, and loads the ABI before pools.js', () => {
  const html = fs.readFileSync(path.join(root, 'index.html'), 'utf8');
  assert.match(html, /id="slSend"/);
  assert.match(html, /id="slFile"/);
  assert.ok(html.indexOf('js/sharelockabi.js') > 0 && html.indexOf('js/sharelockabi.js') < html.indexOf('js/pools.js'));
  assert.match(fs.readFileSync(path.join(root, 'js', 'pools.js'), 'utf8'), /\$\('slSetup'\)\.hidden = !!lockContract\(\);/);
});

test('the site names the live lock contract (uploaded and confirmed 2026-12-06), now retired: the setup button shows again', () => {
  const cfg = fs.readFileSync(path.join(root, 'js', 'pools-config.js'), 'utf8');
  assert.match(cfg, /shareLock: '14iGTHgHY9eoHBbwzABs64yuBw1aAAJD4U',/);
});
