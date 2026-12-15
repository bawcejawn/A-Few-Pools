// Owner page "Send prepared offer board setup": the owner wallet only signs a contracts/offers/deploy.js file that
// uploads EXACTLY the committed offer board build to a new address, with all three permission flags on and the page's
// own ABI, plus initialize with the fixed listing fee (1 vUSDT to the fee wallet), paid by that wallet.
const test = require('node:test');
const assert = require('node:assert');
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const root = path.join(__dirname, '..', '..');
const { checkPreparedOffers, offersSetupOps } = require('../../js/prepared-upload.js');

globalThis.window = globalThis; globalThis.self = globalThis;
require('../../vendor/koilib-9.4.1.min.js');
const { Transaction, Contract, Signer } = globalThis;

const ABI = JSON.parse(fs.readFileSync(path.join(root, 'contracts', 'offers', 'build', 'offers-abi.json'), 'utf8'));
const key = Signer.fromSeed('afp-test-offers-key'), owner = Signer.fromSeed('afp-test-owner'), other = Signer.fromSeed('afp-test-other');
const OB = key.address, OWNER = owner.address, OTHER = other.address;
const SETTINGS = { fee_token: '12VoHz41a4HtfiyhTWbg9RXqGMRbYk6pXh', fee_to: '17sSArs9dkLDbDjt9Vj3vjKz3Uw3o7pvQJ', fee_amount: '100000000' };
const code = crypto.randomBytes(600), sha = crypto.createHash('sha256').update(code).digest('hex');
const CHAIN = 'EiBZK_GGVP0H_fXVAM3j6EAuz3-B-l3ejxRSewi7qIBfSA==', NONCE = 'KAc=';
const rebuildId = async t => { const h = t.header; return (await Transaction.prepareTransaction({ header: { chain_id: h.chain_id, rc_limit: h.rc_limit, nonce: h.nonce, payer: h.payer, ...(h.payee ? { payee: h.payee } : {}) }, operations: JSON.parse(JSON.stringify(t.operations)) })).id; };
// exactly what contracts/offers/deploy.js builds (koilib deploy(), signer = the contract key)
const deployOps = async (flags = {}, opts = {}) => {
  const c = new Contract({ id: opts.id || OB, abi: ABI, signer: key, bytecode: opts.code || code });
  return JSON.parse(JSON.stringify([
    (await c.deploy({ abi: opts.abi || JSON.stringify(ABI), authorizesCallContract: true, authorizesTransactionApplication: true, authorizesUploadContract: true, ...flags, onlyOperation: true })).operation,
    (await c.functions.initialize(opts.settings || SETTINGS, { onlyOperation: true })).operation,
  ]));
};
const prep = async (ops, header = {}) => {
  const tx = await Transaction.prepareTransaction({ header: { chain_id: CHAIN, rc_limit: '5000000000', nonce: NONCE, payer: OWNER, ...header }, operations: ops });
  await key.signTransaction(tx);
  return JSON.parse(JSON.stringify(tx));
};
const fileOf = async (ops, header, meta = {}) => JSON.stringify({ what: 'offers-deploy', contract: OB, owner: OWNER, wasm_sha256: sha, ...meta, transaction: await prep(ops, header) });
const expectedOps = (contract, b64) => offersSetupOps(Contract, ABI, contract, b64);
const want = { owner: OWNER, wasmSha256: sha, nonce: NONCE, chainId: CHAIN, rebuildId, expectedOps };

test('the page builds the same upload + initialize as deploy.js, and both switch all three flags on', async () => {
  const ops = await deployOps();
  assert.strictEqual(JSON.stringify(await offersSetupOps(Contract, ABI, OB, ops[0].upload_contract.bytecode)), JSON.stringify(ops));
  const d = fs.readFileSync(path.join(root, 'contracts', 'offers', 'deploy.js'), 'utf8');
  assert.match(d, /c\.functions\.initialize\(SETTINGS, \{ onlyOperation: true \}\)/);
  // read as text: deploy.js needs koilib from contracts/offers/node_modules, which site CI does not install
  const m = d.match(/const SETTINGS = Object\.freeze\((\{[^}]*\})\);/);
  assert.ok(m, 'deploy.js names its SETTINGS');
  assert.deepStrictEqual(JSON.parse(m[1].replace(/'/g, '"').replace(/(\w+):/g, '"$1":')), SETTINGS, 'deploy.js and the Owner page set the same fee');
  assert.match(d, /const FLAGS = \{ authorizesCallContract: true, authorizesTransactionApplication: true, authorizesUploadContract: true \};/);
});

test('a good set-up file passes and shows the fingerprint', async () => {
  const r = await checkPreparedOffers(await fileOf(await deployOps()), want);
  assert.deepStrictEqual(r.errors, []);
  assert.ok(r.rows.some(([l, v]) => l === 'Code fingerprint' && v === sha));
  assert.ok(r.rows.some(([l, v]) => l === 'New offer board contract' && v === OB));
  assert.ok(r.rows.some(([l, v]) => l === 'Listing fee' && v === '1 vUSDT to 17sSArs9dkLDbDjt9Vj3vjKz3Uw3o7pvQJ'));
});

test('the page only uploads the committed offer board build, and checks the file before the review and Kondor', async () => {
  const built = crypto.createHash('sha256').update(fs.readFileSync(path.join(root, 'contracts', 'offers', 'build', 'release', 'offers.wasm'))).digest('hex');
  const p = fs.readFileSync(path.join(root, 'js', 'pools.js'), 'utf8');
  // exactly one real (non-comment) const, the same rule as main's checker (AB-094: a commented copy must not pass)
  const pins = [...p.matchAll(/^[ \t]*(?:export[ \t]+)?const[ \t]+OFFERS_WASM_SHA256[ \t]*=[ \t]*'([0-9a-f]{64})';/gm)];
  assert.strictEqual(pins.length, 1);
  assert.strictEqual(pins[0][1], built);
  const good = await fileOf(await deployOps());
  assert.strictEqual((await checkPreparedOffers(good, { ...want, wasmSha256: built })).ok, false, 'other code than the build');
  assert.strictEqual((await checkPreparedOffers(good, { ...want, wasmSha256: undefined })).ok, false, 'no fingerprint given: refused');
  const f = p.slice(p.indexOf('async function doSendFrozen('), p.indexOf('function renderFees()'));
  assert.match(p, /offers: \{ name: 'offer board', abi: \(\) => window\.OFFERS_ABI, sha: OFFERS_WASM_SHA256[\s\S]*?checkPreparedOffers[\s\S]*?offersSetupOps/);
  assert.match(p, /const doSendOffers = fileObj => doSendFrozen\('offers', fileObj\);/);
  assert.ok(f.indexOf('K.check(') > 0 && f.indexOf('K.check(') < f.indexOf('await review(') && f.indexOf('await review(') < f.indexOf('signTransaction'));
  assert.match(f, /checkSigned\(signed, r\.tx/);
  assert.match(f, /W\.address !== OWNER/);
});

const bad = {
  'not JSON': async () => 'nope',
  'a Baskets file': async () => fileOf(await deployOps(), {}, { what: 'baskets-deploy' }),
  'a Roadmap votes file': async () => fileOf(await deployOps(), {}, { what: 'votes-deploy' }),
  'a pool upgrade file': async () => fileOf(await deployOps(), {}, { what: 'upgrade' }),
  'upload flag off (code could be replaced)': async () => fileOf(await deployOps({ authorizesUploadContract: false })),
  'call flag off': async () => fileOf(await deployOps({ authorizesCallContract: false })),
  'transaction flag off': async () => fileOf(await deployOps({ authorizesTransactionApplication: false })),
  'another ABI': async () => fileOf(await deployOps({}, { abi: '{}' })),
  'upload to another address than the file names': async () => fileOf(await deployOps({}, { id: OTHER })),
  'the owner wallet as the contract': async () => fileOf(await deployOps({}, { id: OWNER }), {}, { contract: OWNER }),
  'another owner': async () => fileOf(await deployOps(), {}, { owner: OTHER }),
  'a third operation': async () => { const o = await deployOps(); return fileOf([...o, { call_contract: { contract_id: OB, entry_point: 1, args: '' } }]); },
  'no initialize': async () => fileOf((await deployOps()).slice(0, 1)),
  'listing fee to another wallet': async () => fileOf(await deployOps({}, { settings: { ...SETTINGS, fee_to: OTHER } })),
  'another fee token': async () => fileOf(await deployOps({}, { settings: { ...SETTINGS, fee_token: OTHER } })),
  'a smaller listing fee': async () => fileOf(await deployOps({}, { settings: { ...SETTINGS, fee_amount: '1' } })),
  'initialize first, upload second': async () => fileOf((await deployOps()).reverse()),
  'paid by the contract': async () => fileOf(await deployOps(), { payer: OB }),
  'another payee': async () => fileOf(await deployOps(), { payee: OTHER }),
  'stale nonce': async () => fileOf(await deployOps(), { nonce: 'KAY=' }),
  'another network': async () => fileOf(await deployOps(), { chain_id: 'EiAAAA==' }),
  'wrong fingerprint': async () => fileOf(await deployOps(), {}, { wasm_sha256: 'ab'.repeat(32) }),
  'other code than the file names': async () => fileOf(await deployOps({}, { code: crypto.randomBytes(600) })),
  'id that does not match': async () => { const f = JSON.parse(await fileOf(await deployOps())); f.transaction.id = '0x1220' + 'cd'.repeat(32); return JSON.stringify(f); },
};
for (const [name, make] of Object.entries(bad)) {
  test('refused: ' + name, async () => {
    const r = await checkPreparedOffers(await make(), want);
    assert.strictEqual(r.ok, false, JSON.stringify(r.errors));
  });
}

test('the Owner page has the button, hides it once the board is configured, and loads the ABI before pools.js', () => {
  const html = fs.readFileSync(path.join(root, 'index.html'), 'utf8');
  assert.match(html, /id="obSend"/);
  assert.match(html, /id="obFile"/);
  assert.ok(html.indexOf('js/offersabi.js') > 0 && html.indexOf('js/offersabi.js') < html.indexOf('js/pools.js'));
  assert.match(fs.readFileSync(path.join(root, 'js', 'pools.js'), 'utf8'), /\$\('obSetup'\)\.hidden = !!CFG\.offers;/);
});
