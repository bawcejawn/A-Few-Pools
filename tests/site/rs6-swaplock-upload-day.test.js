// RUN 6 (AB-281, AB-283): contracts/swaplock/deploy.js run from start to end (deploy, send, confirm) in a throwaway folder
// with the real koilib and a pretend node. No network, no real key: every key here is made for one run and thrown away.
// Only the two audited fingerprints in the copied script are swapped for those of the little stand-in build.
'use strict';
const test = require('node:test');
const assert = require('node:assert');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const ROOT = path.join(__dirname, '..', '..');
const { SWAPLOCK_WASM_SHA256, AUDITED_ABI_SHA256, MAINNET_CHAIN_ID, MAINNET_KOIN, MAINNET_SETTINGS, checkInitialize } = require('../../contracts/swaplock/deploy.js');
const sha = (b) => crypto.createHash('sha256').update(b).digest('hex');
const idBytes = Buffer.from(MAINNET_CHAIN_ID, 'base64');
const TEST_ID = (() => { const b = Buffer.from(idBytes); b[5] ^= 1; return b.toString('base64url'); })();

const btype = (t) => ({ '(koinos.btype)': t });
function abiOf({ caps = true } = {}) {
  const fee = { fee_to: { type: 'bytes', id: 1, options: btype('ADDRESS') }, fee_bps: { type: 'uint32', id: 2 }, caps: { rule: 'repeated', type: 'fee_cap', id: 3 }, tokens: { rule: 'repeated', type: 'bytes', id: 4, options: btype('CONTRACT_ID') } };
  if (!caps) delete fee.caps;
  return {
    methods: { initialize: { argument: 'swaplock.fee_settings', return: '', entry_point: 1192148610, read_only: false }, get_info: { argument: '', return: 'swaplock.info', entry_point: 3179243600, read_only: true } },
    koilib_types: { nested: { swaplock: { nested: {
      fee_cap: { fields: { token: { type: 'bytes', id: 1, options: btype('CONTRACT_ID') }, cap: { type: 'uint64', id: 2, options: { jstype: 'JS_STRING' } } } },
      fee_settings: { fields: fee },
      info: { fields: { template: { type: 'string', id: 1 }, lock_count: { type: 'uint64', id: 2 }, settings: { type: 'fee_settings', id: 3 } } },
    } } } },
  };
}

// one throwaway copy of the script's folder, with its own pretend chain
// waits between retries are skipped
const realTimeout = globalThis.setTimeout;
test.before(() => { globalThis.setTimeout = (fn, ms, ...a) => realTimeout(fn, ms > 1000 ? 0 : ms, ...a); });
const made = [];
test.after(() => { globalThis.setTimeout = realTimeout; for (const d of made) fs.rmSync(d, { recursive: true, force: true }); });

function world({ chainId = MAINNET_CHAIN_ID, config = (s) => s, abi = abiOf(), pinAbi = abiOf() } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'afp-lock-'));
  made.push(dir);
  const at = (...p) => path.join(dir, ...p);
  const wasm = Buffer.from([0, 97, 115, 109, 1, 0, 0, 0]);
  for (const d of ['js', 'contracts/swaplock/build/release', 'node_modules/koilib']) fs.mkdirSync(at(d), { recursive: true });
  fs.writeFileSync(at('js/pools-config.js'), config(fs.readFileSync(path.join(ROOT, 'js', 'pools-config.js'), 'utf8')));
  fs.writeFileSync(at('contracts/swaplock/build/release/swaplock.wasm'), wasm);
  fs.writeFileSync(at('contracts/swaplock/build/swaplock-abi.json'), JSON.stringify(abi, null, 1));
  const src = fs.readFileSync(path.join(ROOT, 'contracts', 'swaplock', 'deploy.js'), 'utf8')
    .replace(SWAPLOCK_WASM_SHA256, sha(wasm)).replace(AUDITED_ABI_SHA256, sha(JSON.stringify(pinAbi)))
    .replace(/module\.exports = \{/, 'module.exports = { deploy, sendSigned, confirm,');
  fs.writeFileSync(at('contracts/swaplock/deploy.js'), src);
  const chain = { chainId, live: null, sent: [], infoSettings: null, busy: false, dropReply: false, nonce: 'OAE=' };
  globalThis.window = globalThis; globalThis.self = globalThis;
  if (!globalThis.Koilib6) {
    for (const f of ['vendor/long-5.3.2.js', 'vendor/koilib-10.0.0.min.js']) require('node:vm').runInThisContext(fs.readFileSync(path.join(ROOT, f), 'utf8'));
    globalThis.Koilib6 = { Signer: globalThis.Signer, Contract: globalThis.Contract, Transaction: globalThis.Transaction, utils: globalThis.utils };
  }
  const K = globalThis.Koilib6;
  class Provider {
    async getChainId() { if (chain.chainId instanceof Error) throw chain.chainId; return chain.chainId; }
    async getNextNonce() { return chain.nonce; }
    async getAccountRc() { return '100000000000'; }
    async call(m) { if (m === 'chain.get_resource_limits') return { resource_limit_data: { disk_storage_cost: '10', network_bandwidth_cost: '10', compute_bandwidth_cost: '10' } }; throw new Error('no such call'); }
    async invokeGetContractMetadata() { if (chain.busy) throw new Error('429'); return { value: chain.live ? { hash: `0x1220${sha(wasm)}`, authorizes_call_contract: true, authorizes_transaction_application: true, authorizes_upload_contract: true } : {} }; }
    async readContract() {
      if (chain.busy) throw new Error('429 Too Many Requests');
      if (!chain.live) throw new Error('contract does not exist');
      const c = new K.Contract({ id: MAINNET_KOIN, abi: abiOf() });
      return { result: K.utils.encodeBase64url(await c.serializer.serialize({ template: 'afp-htlc/1', settings: chain.infoSettings }, 'swaplock.info')) };
    }
    async sendTransaction(t) { chain.sent.push(t); chain.live = true; if (chain.dropReply) throw new Error('fetch failed'); return { transaction: { ...t, wait: async () => {} }, receipt: { reverted: false } }; }
  }
  globalThis.Koilib6Provider = Provider;
  fs.writeFileSync(at('node_modules/koilib/index.js'), 'module.exports = { ...globalThis.Koilib6, Provider: globalThis.Koilib6Provider };');
  const mk = () => K.Signer.fromSeed(crypto.randomBytes(32).toString('hex'));
  const lock = mk(), owner = mk();
  fs.writeFileSync(at('contracts/swaplock/swaplock-contract.key'), lock.getPrivateKey('wif', true));
  const d = require(at('contracts/swaplock/deploy.js'));
  const file = at('contracts/swaplock/swaplock-deploy-tx.json');
  const out = [];
  const quiet = async (fn) => {
    const log = console.log; const code = process.exitCode; console.log = (...a) => out.push(a.join(' '));
    try { return await fn(); } finally { console.log = log; process.exitCode = code; }
  };
  return {
    chain, out, file, owner, lock,
    deploy: (s = 'published') => quiet(() => d.deploy(owner.address, s, 'https://node.invalid')),
    // the owner's wallet signs the prepared file; edit() is what someone could change before or after
    sign: async (edit = () => {}, resign = false) => {
      const f = JSON.parse(fs.readFileSync(file, 'utf8'));
      edit(f);
      if (resign) f.transaction = await K.Transaction.prepareTransaction({ header: { ...f.transaction.header }, operations: f.transaction.operations });
      f.transaction.signatures = [];
      await owner.signTransaction(f.transaction);
      fs.writeFileSync(file, JSON.stringify(f));
    },
    send: () => quiet(() => d.sendSigned(file, 'https://node.invalid')),
    confirm: () => quiet(() => d.confirm(file, 'https://node.invalid')),
  };
}

test('upload day, all correct: the published settings go in, are sent once and confirmed on mainnet', async () => {
  const b64 = idBytes.toString('base64');
  for (const chainId of [MAINNET_CHAIN_ID, idBytes.toString('base64url'), b64, b64.replace(/=+$/, ''), `0x${idBytes.toString('hex')}`]) {
    const w = world({ chainId });
    await w.deploy();
    assert.match(w.out.join('\n'), /Network\s+Koinos MAINNET/);
    assert.match(w.out.join('\n'), /Most per claim[^\n]*\(1000 KOIN\)/);
    await w.sign();
    // a wallet may write the network id its own way
    const f = JSON.parse(fs.readFileSync(w.file, 'utf8'));
    f.transaction.header.chain_id = chainId;
    fs.writeFileSync(w.file, JSON.stringify(f));
    await w.send();
    assert.strictEqual(w.chain.sent.length, 1, chainId);
    assert.strictEqual(w.chain.sent[0].signatures.length, 2);
    const [up, init, ...rest] = w.chain.sent[0].operations;
    assert.strictEqual(rest.length, 0);
    assert.deepStrictEqual([up.upload_contract.authorizes_call_contract, up.upload_contract.authorizes_transaction_application, up.upload_contract.authorizes_upload_contract], [true, true, true]);
    checkInitialize(init, w.lock.address, MAINNET_SETTINGS);
    w.chain.infoSettings = MAINNET_SETTINGS;
    await w.confirm();
    assert.match(w.out.join('\n'), /\nCONFIRMED  the swap lock is live on Koinos MAINNET/);
  }
});

test('AB-281: mainnet refuses a settings file with no cap, and one slipped into the prepared file later', async () => {
  const w = world();
  const s = path.join(path.dirname(w.file), 'settings.json');
  fs.writeFileSync(s, JSON.stringify({ ...MAINNET_SETTINGS, caps: [] }));
  await assert.rejects(w.deploy(s), /exactly the published ones/);
  assert.ok(!fs.existsSync(w.file));
  await w.deploy();
  await w.sign((f) => { f.settings.caps = []; });
  await assert.rejects(w.send(), /exactly the published ones/);
  assert.strictEqual(w.chain.sent.length, 0);
});

test('AB-281 review: an edited pools-config.js can not change the cap or the fee wallet on mainnet', async () => {
  const other = '1KoxeNMCRjwYTmigXYrmmpXr7Gt3z7L4dL';
  for (const config of [(s) => s.replace("cap: '100000000000'", "cap: '10000000000'"), (s) => s.replace(/feeTo: '17sSArs9dkLDbDjt9Vj3vjKz3Uw3o7pvQJ'/, `feeTo: '${other}'`)]) {
    const w = world({ config: (s) => { const t = config(s); assert.notStrictEqual(t, s); return t; } });
    await assert.rejects(w.deploy(), /not say what this script was audited with/);
  }
});

test('AB-281 review: an ABI that drops the cap is refused by its fingerprint, and by the bytes even if that were pinned', async () => {
  const bad = abiOf({ caps: false });
  await assert.rejects(world({ abi: bad }).deploy(), /swaplock-abi\.json is not the audited one/);
  await assert.rejects(world({ abi: bad, pinAbi: bad }).deploy(), /does not carry exactly these settings/);
});

test('AB-283: a file for another network, or changed operations, is never sent', async () => {
  const w = world({ chainId: TEST_ID });
  await w.deploy();
  assert.match(w.out.join('\n'), /TEST NETWORK \(not mainnet\)/);
  await w.sign();
  w.chain.chainId = MAINNET_CHAIN_ID;
  await assert.rejects(w.send(), /for another network/);
  const x = world();
  await x.deploy();
  await x.sign((f) => { f.transaction.operations.pop(); }, true);
  await assert.rejects(x.send(), /not exactly the upload/);
  assert.strictEqual(w.chain.sent.length + x.chain.sent.length, 0);
});

test('confirm: a wrong cap on chain is NOT CONFIRMED even when the file was edited to match; a silent node is inconclusive', async () => {
  const w = world();
  await w.deploy(); await w.sign(); await w.send();
  const wrong = { ...MAINNET_SETTINGS, caps: [{ token: MAINNET_KOIN, cap: '1' }] };
  w.chain.infoSettings = wrong;
  const f = JSON.parse(fs.readFileSync(w.file, 'utf8'));
  fs.writeFileSync(w.file, JSON.stringify({ ...f, settings: wrong }));
  w.out.length = 0; await w.confirm();
  assert.match(w.out.join('\n'), /NOT CONFIRMED/);
  fs.writeFileSync(w.file, JSON.stringify(f));
  w.chain.infoSettings = MAINNET_SETTINGS;
  w.chain.chainId = 'garbage';
  w.out.length = 0; await w.confirm();
  assert.match(w.out.join('\n'), /INCONCLUSIVE/);
  assert.doesNotMatch(w.out.join('\n'), /NOT CONFIRMED/);
});

test('confirm: a busy node is INCONCLUSIVE, never "the settings differ"', async () => {
  const w = world();
  await w.deploy(); await w.sign(); await w.send();
  w.chain.infoSettings = MAINNET_SETTINGS;
  w.chain.busy = true;
  w.out.length = 0; await w.confirm();
  assert.match(w.out.join('\n'), /INCONCLUSIVE/);
  assert.doesNotMatch(w.out.join('\n'), /FAIL|differ/);
});

test('send: when the reply is lost, or the address can not be read, it never says "prepare it again"', async () => {
  const w = world();
  await w.deploy(); await w.sign();
  w.chain.busy = true;
  await assert.rejects(w.send(), /kept failing on whether this address already has a contract[^]*Nothing was sent/);
  assert.strictEqual(w.chain.sent.length, 0);
  w.chain.busy = false; w.chain.dropReply = true;
  await assert.rejects(w.send(), /may or may not have been sent[^]*confirm/);
  w.chain.nonce = 'OAI=';
  await assert.rejects(w.send(), /already code at this address[^]*confirm/);
  assert.strictEqual(w.chain.sent.length, 1);
});

test('send: refuses another build, payer, id, an old file and a missing owner signature', async () => {
  const cases = [
    [(f) => { f.wasm_sha256 = '0'.repeat(64); }, /other code than the audited build/],
    [(f) => { f.transaction.header.payer = f.contract; }, /not paid by the owner wallet/],
    [(f) => { f.transaction.id = `0x1220${'0'.repeat(64)}`; }, /id does not match/],
    [(f) => { f.transaction.header.nonce = 'OAk='; }, /out of date/],
    [(f) => { f.transaction.signatures = []; }, /no valid signature from the owner/],
  ];
  const w = world();
  await w.deploy(); await w.sign();
  const good = fs.readFileSync(w.file, 'utf8');
  for (const [edit, why] of cases) {
    const f = JSON.parse(good); edit(f); fs.writeFileSync(w.file, JSON.stringify(f));
    await assert.rejects(w.send(), why);
  }
  fs.writeFileSync(w.file, good);
  fs.writeFileSync(path.join(path.dirname(w.file), 'build', 'release', 'swaplock.wasm'), Buffer.from([0, 97, 115, 109, 1, 0, 0, 1]));
  await assert.rejects(w.send(), /not the audited one/);
  assert.strictEqual(w.chain.sent.length, 0);
});
