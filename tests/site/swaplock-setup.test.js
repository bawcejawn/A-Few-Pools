// Owner page "Send prepared swap lock setup" (AB-281 follow-up): the owner wallet only signs a contracts/swaplock/
// deploy.js file that uploads the audited lock with exactly the approved settings. The step is SWITCHED OFF until the
// lock's audit is finished: hidden card, and every file refused. The checks behind the switch are tried here with a
// stand-in build (and with the real one where contracts/swaplock is in the repo).
const test = require('node:test');
const assert = require('node:assert');
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const root = path.join(__dirname, '..', '..');
const read = f => fs.readFileSync(path.join(root, f), 'utf8');
const AFP = require('../../js/prepared-upload.js');

globalThis.window = globalThis; globalThis.self = globalThis;
require('../../vendor/koilib-9.4.1.min.js');
require('../../js/swaplockabi.js');
const { Transaction, Contract, Signer } = globalThis;
const ABI = globalThis.SWAPLOCK_ABI;
const sha256 = b => crypto.createHash('sha256').update(b).digest('hex');

const AUDITED = '5da982e105ecb79e4e36c27ce55a2bcab8e9de171e76bcdb77415095e8b212e3';
const KOIN = '19GYjDBVXU7keLbYvMLazsGQn3GTWHjHkK', FEE = '17sSArs9dkLDbDjt9Vj3vjKz3Uw3o7pvQJ';
const key = Signer.fromSeed('afp-test-swaplock-key'), owner = Signer.fromSeed('afp-test-owner'), OTHER = Signer.fromSeed('afp-test-other').address;
const LOCK = key.address, OWNER = owner.address;
const SETTINGS = { fee_to: FEE, fee_bps: 15, caps: [{ token: KOIN, cap: '100000000000' }], tokens: [KOIN] };
const CFG = { feeTo: FEE, tokens: [{ sym: 'KOIN', id: KOIN, dec: 8 }], koinosSwapLock: { feeBps: 15, caps: SETTINGS.caps, tokens: [KOIN] }, crossChain: { deployments: {} } };
const CHAIN = 'EiBZK_GGVP0H_fXVAM3j6EAuz3-B-l3ejxRSewi7qIBfSA==', NONCE = 'KAc=';
const code = crypto.randomBytes(600), sha = sha256(code);
const ON = AFP.makeSwaplock(true, sha);

const rebuildTx = async t => { const h = t.header; return JSON.parse(JSON.stringify(await Transaction.prepareTransaction({ header: { chain_id: h.chain_id, rc_limit: h.rc_limit, nonce: h.nonce, payer: h.payer, ...(h.payee ? { payee: h.payee } : {}) }, operations: JSON.parse(JSON.stringify(t.operations)) }))); };
const rebuildId = async t => (await rebuildTx(t)).id;
// exactly what contracts/swaplock/deploy.js builds (koilib deploy(), signer = the contract key)
const deployOps = async (flags = {}, o = {}) => {
  const c = new Contract({ id: o.id || LOCK, abi: o.with || ABI, signer: key, bytecode: o.code || code });
  return JSON.parse(JSON.stringify([
    (await c.deploy({ abi: o.abi || JSON.stringify(ABI), authorizesCallContract: true, authorizesTransactionApplication: true, authorizesUploadContract: true, ...flags, onlyOperation: true })).operation,
    (await c.functions.initialize(o.settings || SETTINGS, { onlyOperation: true })).operation,
  ]));
};
const fileOf = async (ops, header = {}, meta = {}) => {
  const tx = await Transaction.prepareTransaction({ header: { chain_id: CHAIN, rc_limit: '5000000000', nonce: NONCE, payer: OWNER, ...header }, operations: ops });
  await key.signTransaction(tx);
  return JSON.stringify({ what: 'swaplock-deploy', contract: LOCK, owner: OWNER, wasm_sha256: sha, settings: SETTINGS, ...meta, transaction: tx });
};
// what js/pools.js doSendFrozen hands over
const run = (S, text, { want = {}, abi = ABI, cfg = CFG } = {}) => S.check(text, { owner: OWNER, wasmSha256: S.sha, nonce: NONCE, chainId: CHAIN, rebuildId, expectedOps: (c, b) => S.ops(Contract, abi, c, b, cfg), ...want }, abi, cfg);

test('SWITCHED OFF: the page hides the step and refuses even a perfect file', async () => {
  const S = AFP.swaplock;
  assert.strictEqual(S.cleared, false, 'turn this on only in its own pull request, after the audit has cleared the build and Carl says so');
  assert.strictEqual(S.sha, AUDITED);
  assert.strictEqual(S.shown(CFG), false);
  const r = await run(S, await fileOf(await deployOps()));
  assert.strictEqual(r.ok, false);
  assert.match(r.errors[0], /switched off/);
});

test('the browser gets only the switched-off step, no way to make another', () => {
  const page = {};
  new Function('window', 'module', read('js/prepared-upload.js'))(page, undefined);
  assert.strictEqual(page.AFPPrepared.swaplock.cleared, false);
  assert.strictEqual(page.AFPPrepared.makeSwaplock, undefined);
});

// a wallet that signs like Kondor: adds the owner's signature, after `change` had its way with the transaction
const kondorSigns = (change = {}, dropFirst = false) => async t => {
  const s = await Transaction.prepareTransaction({ header: { ...t.header, ...(change.header || {}) }, operations: JSON.parse(JSON.stringify(change.operations || t.operations)) });
  s.signatures = dropFirst ? [] : [...t.signatures];
  await owner.signTransaction(s);
  return JSON.parse(JSON.stringify(s));
};
// the real functions out of js/pools.js, with stand-ins for the wallet, the node and the page
async function press({ swaplock, codes = [''], cfg = CFG, text, wallet = kondorSigns() }) {
  const js = read('js/pools.js'), out = { reads: 0, asked: 0, saved: null, signed: 0, sent: 0, rows: null, warn: '', error: '' };
  const cut = (a, b) => { const i = js.indexOf(a), j = js.indexOf(b, i); assert.ok(i > 0 && j > i, a); return js.slice(i, j); };
  const src = cut('  const liveCodeSha = async id =>', '  const BASKETS_TARGET') + cut('  // AB-218: the live code is checked', '  // Roadmap votes contract set-up (one time)') + cut('  const FROZEN_SETUP = {', '  function renderFees()');
  const provider = {
    invokeGetContractMetadata: async () => { const c = codes[Math.min(out.reads++, codes.length - 1)]; return c ? { value: { hash: '0x1220' + c } } : {}; },
    getNextNonce: async () => { out.asked++; return NONCE; }, getChainId: async () => CHAIN, getAccountRc: async () => '9000000000', wait: async () => ({}),
    sendTransaction: async tx => { out.sent++; out.tx = tx; return { receipt: {} }; },
  };
  const env = {
    window: { AFPPrepared: swaplock ? { ...AFP, swaplock } : undefined, SWAPLOCK_ABI: ABI, AFPCodePin: require('../../js/code-pin.js'), TermsGate: { beforeSend: async () => true } },
    Contract, provider, CFG: cfg, OWNER, CONTRACT: OTHER, W: { address: OWNER, busy: false }, rebuildId, rebuildTx, plainAbis: {},
    viaKV: () => false, viaWC: () => false, viaPS: () => false, renderAll() {}, toast() {}, logAct() {}, refresh: async () => {},
    review: async o => { out.rows = o.rows; return true; }, OFFERS_WASM_SHA256: '', VOTES_WASM_SHA256: '', SHARELOCK_WASM_SHA256: '',
    Blob: class { constructor(p) { this.text = p.join(''); } }, URL: { createObjectURL: b => { out.saved = { text: b.text }; return 'blob:x'; }, revokeObjectURL() {} }, setTimeout: () => 0,
    document: { body: { appendChild() {} }, createElement: () => ({ click() { out.saved.name = this.download; }, remove() {} }) },
    kondor: { getSigner: () => ({ signTransaction: async t => { out.signed++; return wallet(t); } }) },
  };
  try { await new Function(...Object.keys(env), src + '\nreturn doSendSwaplock;')(...Object.values(env))({ size: 10, text: async () => text }); } catch (e) { out.error = String(e.message || e); }
  return out;
}
test('the button: off = nothing is read, signed or sent; on = a good file is reviewed, signed and sent', async () => {
  const text = await fileOf(await deployOps());
  const off = await press({ swaplock: AFP.swaplock, text });
  assert.deepStrictEqual([off.asked, off.reads, off.rows, off.signed, off.sent], [0, 0, null, 0, 0]);
  assert.match(off.error, /switched off/);
  assert.match((await press({ swaplock: null, text })).error, /switched off/, 'js/prepared-upload.js did not load');
  const on = await press({ swaplock: ON, text });
  assert.deepStrictEqual([on.error, on.signed, on.sent], ['', 1, 1]);
  assert.strictEqual(JSON.stringify(on.tx.operations), JSON.stringify(await deployOps()));
});
test('the button: Kondor re-made the header = saved for deploy.js send, not sent; any other change = nothing saved or sent', async () => {
  const text = await fileOf(await deployOps());
  const re = await press({ swaplock: ON, text, wallet: kondorSigns({ header: { rc_limit: '6000000000' } }, true) });
  assert.deepStrictEqual([re.error, re.signed, re.sent, re.saved && re.saved.name], ['', 1, 0, 'swaplock-deploy-tx-signed.json']);
  const { transaction, signed_by_owner, ...meta } = JSON.parse(re.saved.text);
  assert.deepStrictEqual(meta, { what: 'swaplock-deploy', contract: LOCK, owner: OWNER, wasm_sha256: sha, settings: SETTINGS });
  assert.strictEqual(JSON.stringify(transaction.operations), JSON.stringify(await deployOps()));
  assert.deepStrictEqual([transaction.header.rc_limit, transaction.header.payer], ['6000000000', OWNER]);
  assert.strictEqual(transaction.id, await rebuildId(transaction));
  const changes = { cap: { operations: await deployOps({}, { settings: { ...SETTINGS, caps: [] } }) }, flag: { operations: await deployOps({ authorizesUploadContract: false }) }, payer: { header: { payer: OTHER } } };
  for (const [name, c] of Object.entries(changes)) {
    const r = await press({ swaplock: ON, text, wallet: kondorSigns(c) });
    assert.deepStrictEqual([r.signed, r.sent, r.saved], [1, 0, null], name); assert.match(r.error, /changed while signing/, name);
  }
});
test('start-up never throws: no prepared-upload.js, or an old copy of it, only keeps the card hidden', () => {
  const js = read('js/pools.js'), line = /const swaplockOn = .*;\n/.exec(js)[0];
  const on = w => new Function('window', 'CFG', line + 'return swaplockOn();')(w, CFG);
  assert.deepStrictEqual([on({}), on({ AFPPrepared: {} }), on({ AFPPrepared: AFP }), on({ AFPPrepared: { swaplock: ON } })], [false, false, false, true]);
});
test('the button: an address with code is refused, also when the code appears while the wallet is open', async () => {
  const text = await fileOf(await deployOps());
  const used = await press({ swaplock: ON, codes: ['ee'.repeat(32)], text });
  assert.deepStrictEqual([used.signed, used.sent], [0, 0]); assert.match(used.error, /already code/);
  const late = await press({ swaplock: ON, codes: ['', 'ee'.repeat(32)], text });
  assert.deepStrictEqual([late.signed, late.sent], [1, 0]); assert.match(late.error, /already code/);
});

test('a good set-up file passes and shows what will be sealed', async () => {
  const r = await run(ON, await fileOf(await deployOps()));
  assert.deepStrictEqual(r.errors, []);
  const rows = Object.fromEntries(r.rows);
  assert.strictEqual(rows['New swap lock contract'], LOCK);
  assert.strictEqual(rows['Owner of the contract'], 'none (nobody can change or replace it)');
  assert.strictEqual(rows['Fee wallet'], FEE);
  assert.match(rows.Fee, /^0\.15%/);
  assert.strictEqual(rows['Highest fee on one claim'], '1,000 KOIN');
  assert.strictEqual(rows['Coins it accepts'], 'KOIN only');
  assert.strictEqual(rows['Code fingerprint'], sha);
});

const noCaps = JSON.parse(JSON.stringify(ABI));
{ const seen = []; const walk = o => { for (const [k, v] of Object.entries(o || {})) { if (k === 'caps' && v && v.id) { delete o[k]; seen.push(k); } else if (v && typeof v === 'object') walk(v); } }; walk(noCaps.koilib_types); assert.ok(seen.length, 'setup: caps taken out'); }
const bad = {
  'not JSON': async () => 'nope',
  'an offer board file': async () => fileOf(await deployOps(), {}, { what: 'offers-deploy' }),
  'a flag off': async () => fileOf(await deployOps({ authorizesUploadContract: false })),
  'another ABI': async () => fileOf(await deployOps({}, { abi: '{}' })),
  'other code': async () => { const c = crypto.randomBytes(600); return fileOf(await deployOps({}, { code: c }), {}, { wasm_sha256: sha256(c) }); },
  'fee to another wallet': async () => fileOf(await deployOps({}, { settings: { ...SETTINGS, fee_to: OTHER } })),
  'another fee': async () => fileOf(await deployOps({}, { settings: { ...SETTINGS, fee_bps: 30 } })),
  'another cap': async () => fileOf(await deployOps({}, { settings: { ...SETTINGS, caps: [{ token: KOIN, cap: '1000000000000' }] } })),
  'no cap': async () => fileOf(await deployOps({}, { settings: { ...SETTINGS, caps: [] } })),
  'a second coin': async () => fileOf(await deployOps({}, { settings: { ...SETTINGS, tokens: [KOIN, OTHER] } })),
  'every coin': async () => fileOf(await deployOps({}, { settings: { ...SETTINGS, tokens: [] } })),
  'settings text that differs from the call': async () => fileOf(await deployOps(), {}, { settings: { ...SETTINGS, fee_bps: 30 } }),
  'no settings text': async () => fileOf(await deployOps(), {}, { settings: undefined }),
  'settings text of the wrong kind': async () => fileOf(await deployOps(), {}, { settings: { ...SETTINGS, caps: [null], tokens: [null] } }),
  'no initialize': async () => fileOf((await deployOps()).slice(0, 1)),
  'a third operation': async () => fileOf([...(await deployOps()), { call_contract: { contract_id: LOCK, entry_point: 1, args: '' } }]),
  'the owner wallet as the contract': async () => fileOf(await deployOps({}, { id: OWNER }), {}, { contract: OWNER }),
  'paid by the contract': async () => fileOf(await deployOps(), { payer: LOCK }),
  'an old transaction count': async () => fileOf(await deployOps(), { nonce: 'KAY=' }),
};
for (const [name, make] of Object.entries(bad)) test('refused: ' + name, async () => { assert.strictEqual((await run(ON, await make())).ok, false); });

test('the page\'s own copies can not talk it into other settings: ABI, config, network and build are all pinned', async () => {
  const good = await fileOf(await deployOps());
  // file and page agree with each other, both wrong
  const dropped = await fileOf(await deployOps({}, { with: noCaps, abi: JSON.stringify(noCaps) }));
  assert.match((await run(ON, dropped, { abi: noCaps })).errors[0], /not the audited one/);
  const s30 = { ...SETTINGS, fee_bps: 30 }, cfg30 = { ...CFG, koinosSwapLock: { ...CFG.koinosSwapLock, feeBps: 30 } };
  const r30 = await run(ON, await fileOf(await deployOps({}, { settings: s30 }), {}, { settings: s30 }), { cfg: cfg30 });
  assert.deepStrictEqual([r30.ok, r30.errors.length], [false, 1]); assert.match(r30.errors[0], /approved ones/);
  const TEST = 'EiAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA==';
  assert.match((await run(ON, await fileOf(await deployOps(), { chain_id: TEST }), { want: { chainId: TEST } })).errors[0], /main network/);
  assert.strictEqual((await run(ON, good, { want: { chainId: undefined } })).ok, false);
  assert.strictEqual((await run(ON, good, { want: { wasmSha256: undefined } })).ok, false);
  assert.strictEqual((await run(AFP.makeSwaplock(true), good)).ok, false, 'the audited pin takes no other code');
  const { koinosSwapLock, ...none } = CFG;
  assert.match((await run(ON, good, { cfg: none })).errors[0], /no published/);
  const listed = { ...CFG, crossChain: { deployments: { 'koinos-mainnet': LOCK } } };
  assert.strictEqual(ON.shown(listed), false);
  assert.match((await run(ON, good, { cfg: listed })).errors[0], /already set up/);
});

test('the pins match deploy.js, the build and the published settings, wherever those are in the repo', async () => {
  assert.strictEqual(sha256(JSON.stringify(ABI)), 'e9c399f4ff9a3c8c36cc135fa667d7eb66b39955b43d77782d59c910033d0ef7');
  const dir = path.join(root, 'contracts', 'swaplock');
  if (fs.existsSync(path.join(dir, 'deploy.js'))) {
    const d = fs.readFileSync(path.join(dir, 'deploy.js'), 'utf8');
    assert.ok(d.includes(`const SWAPLOCK_WASM_SHA256 = '${AUDITED}';`));
    assert.match(d, /what: 'swaplock-deploy'/);
  }
  const abiFile = path.join(dir, 'build', 'swaplock-abi.json'), wasm = path.join(dir, 'build', 'release', 'swaplock.wasm');
  if (fs.existsSync(abiFile)) assert.deepStrictEqual(JSON.parse(fs.readFileSync(abiFile, 'utf8')), ABI);
  if (fs.existsSync(wasm)) {
    const real = fs.readFileSync(wasm), r = await run(AFP.makeSwaplock(true), await fileOf(await deployOps({}, { code: real }), {}, { wasm_sha256: AUDITED }));
    assert.deepStrictEqual(r.errors, [], 'the audited build itself passes');
  }
  const w = {}; new Function('window', read('js/pools-config.js'))(w);
  if (w.POOLS_CONFIG.koinosSwapLock) assert.deepStrictEqual((await run(ON, await fileOf(await deployOps()), { cfg: { ...w.POOLS_CONFIG, crossChain: { deployments: {} } } })).errors, []);
});

test('the Owner page: the card starts hidden, only the switch shows it, and the ABI loads before pools.js', () => {
  const html = read('index.html'), p = read('js/pools.js');
  assert.match(html, /<div id="swSetup" class="ownCard" hidden>/);
  assert.match(html, /id="swSend"/); assert.match(html, /id="swFile"/);
  assert.ok(html.indexOf('js/swaplockabi.js') > 0 && html.indexOf('js/swaplockabi.js') < html.indexOf('js/pools.js'));
  assert.match(p, /\$\('swSetup'\)\.hidden = !swaplockOn\(\);/);
  assert.match(p, /guarded\(doSendSwaplock\)\(f\)/);
});
