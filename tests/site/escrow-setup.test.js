// Audit AB-263: the escrow is put on the chain in ONE transaction (upload + initialize) with the published settings.
// Owner page "Send prepared escrow setup": the owner wallet only signs a contracts/escrow/deploy.js file that uploads
// EXACTLY the committed escrow build to a new address, with all three permission flags on and the page's own ABI, plus
// initialize with that wallet as owner and the fixed fee settings (0.15% a side, caps of 30 vUSDT / 30 vUSDC).
const test = require('node:test');
const assert = require('node:assert');
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const root = path.join(__dirname, '..', '..');
const AFP = require('../../js/prepared-upload.js'), { escrowSetupOps, ESCROW_SETTINGS } = AFP;
// the checks behind the switch (AB-322); the page's own object has it off
const checkPreparedEscrow = (text, want, abi = ABI) => AFP.makeEscrow(want.wasmSha256).check(text, want, abi);

globalThis.window = globalThis; globalThis.self = globalThis;
require('../../vendor/koilib-9.4.1.min.js');
const { Transaction, Contract, Signer } = globalThis;
const { deployScript } = require('./escrow-deploy-script.js');

const ABI = JSON.parse(fs.readFileSync(path.join(root, 'contracts', 'escrow', 'build', 'escrow-abi.json'), 'utf8'));
const key = Signer.fromSeed('afp-test-escrow-key'), owner = Signer.fromSeed('afp-test-owner'), other = Signer.fromSeed('afp-test-other');
const OB = key.address, OWNER = owner.address, OTHER = other.address;
const VUSDT = '12VoHz41a4HtfiyhTWbg9RXqGMRbYk6pXh', VUSDC = '1N8iYrYEJdCVK1rhbqv3qZUzHcpoeKmFnj';
const SETTINGS = { fee_to: '17sSArs9dkLDbDjt9Vj3vjKz3Uw3o7pvQJ', fee_bps: 15, caps: [{ token: VUSDT, cap: '3000000000' }, { token: VUSDC, cap: '3000000000' }] };
const code = crypto.randomBytes(600), sha = crypto.createHash('sha256').update(code).digest('hex');
const CHAIN = 'EiBZK_GGVP0H_fXVAM3j6EAuz3-B-l3ejxRSewi7qIBfSA==', NONCE = 'KAc=';
const rebuildId = async t => { const h = t.header; return (await Transaction.prepareTransaction({ header: { chain_id: h.chain_id, rc_limit: h.rc_limit, nonce: h.nonce, payer: h.payer, ...(h.payee ? { payee: h.payee } : {}) }, operations: JSON.parse(JSON.stringify(t.operations)) })).id; };
// exactly what contracts/escrow/deploy.js builds (koilib deploy(), signer = the contract key)
const deployOps = async (flags = {}, opts = {}) => {
  const c = new Contract({ id: opts.id || OB, abi: ABI, signer: key, bytecode: opts.code || code });
  return JSON.parse(JSON.stringify([
    (await c.deploy({ abi: opts.abi || JSON.stringify(ABI), authorizesCallContract: true, authorizesTransactionApplication: true, authorizesUploadContract: true, ...flags, onlyOperation: true })).operation,
    (await c.functions.initialize({ owner: opts.owner || OWNER, settings: opts.settings || SETTINGS }, { onlyOperation: true })).operation,
  ]));
};
const prep = async (ops, header = {}) => {
  const tx = await Transaction.prepareTransaction({ header: { chain_id: CHAIN, rc_limit: '5000000000', nonce: NONCE, payer: OWNER, ...header }, operations: ops });
  await key.signTransaction(tx);
  return JSON.parse(JSON.stringify(tx));
};
const fileOf = async (ops, header, meta = {}) => JSON.stringify({ what: 'escrow-deploy', contract: OB, owner: OWNER, wasm_sha256: sha, ...meta, transaction: await prep(ops, header) });
const expectedOps = (contract, b64) => escrowSetupOps(Contract, ABI, contract, b64, OWNER);
const want = { owner: OWNER, wasmSha256: sha, nonce: NONCE, chainId: CHAIN, rebuildId, expectedOps };

test('the page builds the same upload + initialize as deploy.js, and both switch all three flags on', async () => {
  const ops = await deployOps();
  assert.strictEqual(JSON.stringify(await escrowSetupOps(Contract, ABI, OB, ops[0].upload_contract.bytecode, OWNER)), JSON.stringify(ops));
  // the script itself, with the site's copy of koilib in place of contracts/escrow/node_modules
  const d = deployScript();
  assert.deepStrictEqual(d.FLAGS, { authorizesCallContract: true, authorizesTransactionApplication: true, authorizesUploadContract: true });
  assert.deepStrictEqual(d.SETTINGS, SETTINGS, 'deploy.js sets the published fee');
  assert.deepStrictEqual(ESCROW_SETTINGS, SETTINGS, 'and so does the Owner page');
  const mine = JSON.parse(JSON.stringify(await d.setupOps(undefined, key, OWNER)));
  const built = fs.readFileSync(path.join(root, 'contracts', 'escrow', 'build', 'release', 'escrow.wasm'));
  assert.strictEqual(mine.length, 2, 'upload and initialize in one transaction, nothing else');
  assert.ok(Buffer.from(mine[0].upload_contract.bytecode, 'base64').equals(built), 'the committed build');
  assert.deepStrictEqual(mine, await escrowSetupOps(Contract, ABI, OB, mine[0].upload_contract.bytecode, OWNER));
});

test('the published settings: the site\'s fee wallet, 0.15%, and caps of 30.00000000 in base units (not 30)', () => {
  globalThis.POOLS_CONFIG = undefined;
  require('../../js/pools-config.js');
  const cfg = globalThis.POOLS_CONFIG;
  assert.strictEqual(SETTINGS.fee_to, cfg.feeTo);
  const tok = (sym) => cfg.tokens.find((t) => t.sym === sym);
  assert.deepStrictEqual([tok('vUSDT').id, tok('vUSDT').dec, tok('vUSDC').id, tok('vUSDC').dec], [VUSDT, 8, VUSDC, 8]);
  for (const c of SETTINGS.caps) assert.strictEqual(BigInt(c.cap), 30n * 10n ** 8n);
  const lines = deployScript().settingLines(SETTINGS).join('\n');
  assert.match(lines, /17sSArs9dkLDbDjt9Vj3vjKz3Uw3o7pvQJ/);
  assert.match(lines, /0\.15% of each side/);
  assert.match(lines, /vUSDT: at most 30\.00000000 a side/);
  assert.match(deployScript().settingLines({ ...SETTINGS, caps: [{ token: VUSDT, cap: '30' }] }).join('\n'), /at most 0\.00000030 a side/, 'a wrong unit is easy to see');
});

test('js/escrowabi.js is generated from the contract build ABI', () => {
  const abi = fs.readFileSync(path.join(root, 'contracts', 'escrow', 'build', 'escrow-abi.json'), 'utf8');
  assert.strictEqual(fs.readFileSync(path.join(root, 'js', 'escrowabi.js'), 'utf8'), '// Generated from contracts/escrow/build/escrow-abi.json - do not edit by hand\nwindow.ESCROW_ABI = ' + JSON.stringify(JSON.parse(abi)) + ';\n');
});

test('a good set-up file passes and shows the fingerprint', async () => {
  const r = await checkPreparedEscrow(await fileOf(await deployOps()), want);
  assert.deepStrictEqual(r.errors, []);
  assert.ok(r.rows.some(([l, v]) => l === 'Code fingerprint' && v === sha));
  assert.ok(r.rows.some(([l, v]) => l === 'New escrow contract' && v === OB));
  assert.ok(r.rows.some(([l, v]) => l === 'Fees go to' && v === SETTINGS.fee_to));
});

test('the page only uploads the committed escrow build, and checks the file before the review and Kondor', async () => {
  const built = crypto.createHash('sha256').update(fs.readFileSync(path.join(root, 'contracts', 'escrow', 'build', 'release', 'escrow.wasm'))).digest('hex');
  const p = fs.readFileSync(path.join(root, 'js', 'pools.js'), 'utf8');
  // exactly one real (non-comment) const, the same rule as main's checker (AB-094: a commented copy must not pass)
  const pins = [...p.matchAll(/^[ \t]*(?:export[ \t]+)?const[ \t]+ESCROW_WASM_SHA256[ \t]*=[ \t]*'([0-9a-f]{64})';/gm)];
  assert.strictEqual(pins.length, 1);
  assert.strictEqual(pins[0][1], built);
  const good = await fileOf(await deployOps());
  assert.strictEqual((await checkPreparedEscrow(good, { ...want, wasmSha256: built })).ok, false, 'other code than the build');
  assert.strictEqual((await checkPreparedEscrow(good, { ...want, wasmSha256: undefined })).ok, false, 'no fingerprint given: refused');
  const f = p.slice(p.indexOf('async function doSendFrozen('), p.indexOf('function renderFees()'));
  assert.match(p, /escrow: \{ name: 'escrow', abi: \(\) => window\.ESCROW_ABI, (?:sha: |get sha\(\) \{ return )ESCROW_WASM_SHA256[\s\S]*?AFPPrepared\.escrow\.check\(t, w, window\.ESCROW_ABI\)[\s\S]*?escrowSetupOps/);
  assert.match(p, /const doSendEscrow = fileObj => \{\s+if \(!escrowSetupOn\(\)\) throw [^\n]+\n\s+return doSendFrozen\('escrow', fileObj\);/);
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
  'fees to another wallet': async () => fileOf(await deployOps({}, { settings: { ...SETTINGS, fee_to: OTHER } })),
  'a cap of 30 units instead of 30.00000000': async () => fileOf(await deployOps({}, { settings: { ...SETTINGS, caps: [{ token: VUSDT, cap: '30' }, { token: VUSDC, cap: '3000000000' }] } })),
  'a missing cap': async () => fileOf(await deployOps({}, { settings: { ...SETTINGS, caps: SETTINGS.caps.slice(0, 1) } })),
  'another fee': async () => fileOf(await deployOps({}, { settings: { ...SETTINGS, fee_bps: 14 } })),
  'initialize names another owner': async () => fileOf(await deployOps({}, { owner: OTHER })),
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
    const r = await checkPreparedEscrow(await make(), want);
    assert.strictEqual(r.ok, false, JSON.stringify(r.errors));
  });
}

test('the Owner page has the button, hides it once the escrow is configured, and loads the ABI before pools.js', () => {
  const html = fs.readFileSync(path.join(root, 'index.html'), 'utf8');
  assert.match(html, /id="esSend"/);
  assert.match(html, /id="esFile"/);
  assert.ok(html.indexOf('js/escrowabi.js') > 0 && html.indexOf('js/escrowabi.js') < html.indexOf('js/pools.js'));
  assert.match(fs.readFileSync(path.join(root, 'js', 'pools.js'), 'utf8'), /\$\('esSetup'\)\.hidden = !escrowSetupOn\(\);/);
});

test('AB-322: the set-up is switched off: the card is hidden and a good file is refused', async () => {
  const good = await fileOf(await deployOps());
  assert.strictEqual(AFP.ESCROW_CLEARED, false);
  assert.strictEqual(AFP.escrow.shown({}), false);
  const r = await AFP.escrow.check(good, want, ABI);
  assert.strictEqual(r.ok, false); assert.match(r.errors.join(' '), /switched off/);
  assert.match(fs.readFileSync(path.join(root, 'index.html'), 'utf8'), /id="esSetup" class="ownCard" hidden/);
  assert.strictEqual(AFP.makeEscrow(want.wasmSha256).shown({}), true);
  assert.strictEqual(AFP.makeEscrow(want.wasmSha256).shown({ escrowUpgradeable: { mainnet: [{ address: OB }] } }), false, 'gone once one is listed');
  const other = await AFP.makeEscrow('ab'.repeat(32)).check(good, want, ABI); assert.strictEqual(other.ok, false); assert.match(other.errors.join(' '), /audited escrow build/);
  assert.strictEqual(AFP.makeEscrow(true).shown({}), false, 'a bare "yes" names no build');
  // the page's library must know the build before it is cleared: else makers could not even cancel (kt/, Koinos Tools PR)
  if (AFP.ESCROW_CLEARED) assert.ok(fs.readFileSync(path.join(root, 'kt/tools/escrow/src/escrow.js'), 'utf8').includes(`'${AFP.ESCROW_CLEARED}': 'afp-escrow/1'`));
});

test('AB-322: a description without caps is refused even when the file and the page agree', async () => {
  const thin = JSON.parse(JSON.stringify(ABI));
  const walk = (o) => { if (o && typeof o === 'object') { if (o.fee_settings && o.fee_settings.fields) delete o.fee_settings.fields.caps; Object.values(o).forEach(walk); } };
  walk(thin); assert.notStrictEqual(JSON.stringify(thin), JSON.stringify(ABI));
  const good = await fileOf(await deployOps());
  assert.match((await checkPreparedEscrow(good, want, thin)).errors.join(' '), /not the audited one/);
  // and the file alone: another description inside the upload
  const file = await fileOf(await deployOps({}, { abi: JSON.stringify(thin) }));
  assert.match((await checkPreparedEscrow(file, want)).errors.join(' '), /ABI\) in the file is not the audited one/);
});
