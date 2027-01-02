// Audit AB-263 and AB-264: runs contracts/escrow/deploy.js for real (deploy, send, confirm) against a pretend node, with
// keys made here. A used key is refused before the file is made AND before it is sent, a changed file is refused, and
// confirm fails when anything read back from the chain is not the published set-up.
const test = require('node:test');
const assert = require('node:assert');
const crypto = require('crypto');
const fs = require('fs');
const os = require('os');
const path = require('path');
globalThis.window = globalThis; globalThis.self = globalThis;
require('../../vendor/koilib-9.4.1.min.js');
const { utils, Serializer, Signer } = globalThis;
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'escrow-flow-'));
process.env.TX_DIR = dir;
process.env.ESCROW_KEY = path.join(dir, 'made-for-this-test.key');
const wif = utils.bitcoinEncode(crypto.randomBytes(32), 'private', true);
fs.writeFileSync(process.env.ESCROW_KEY, wif);
const key = Signer.fromWif(wif), owner = Signer.fromWif(utils.bitcoinEncode(crypto.randomBytes(32), 'private', true));
const { deployScript } = require('./escrow-deploy-script.js');
const D = deployScript();
test.after(() => fs.rmSync(dir, { recursive: true, force: true }));

const ROOT = path.join(__dirname, '..', '..', 'contracts', 'escrow', 'build');
const ABI = JSON.parse(fs.readFileSync(path.join(ROOT, 'escrow-abi.json'), 'utf8'));
const WASM_SHA = crypto.createHash('sha256').update(fs.readFileSync(path.join(ROOT, 'release', 'escrow.wasm'))).digest('hex');
const MAINNET = 'EiBZK_GGVP0H_fXVAM3j6EAuz3-B-l3ejxRSewi7qIBfSA==';
const RPC = 'https://api.koinos.io', OTHER = 'https://api.koinosblocks.com';
const KOIN = '19GYjDBVXU7keLbYvMLazsGQn3GTWHjHkK', USED = '1AWBxG97KSXZmeYKRTX8LnCRY9g3R8wjSU', STRANGER = '17JXKTCKbhAemkUnU7414frEXBj2X6DebR';
const T = utils.tokenAbi.methods, E = ABI.methods;
const tokens = new Serializer(utils.tokenAbi.koilib_types), escrow = new Serializer(ABI.koilib_types);
const b64 = (u8) => utils.encodeBase64url(u8);

// chain: what the pretend chain says. live: the escrow is up, with these answers.
function node(chain, sent) {
  return async (url, init) => {
    const { method, params, id } = JSON.parse(init.body);
    const host = new URL(url).origin;
    const reply = (o) => ({ ok: true, status: 200, json: async () => ({ jsonrpc: '2.0', id, ...o }) });
    const answer = (result) => reply({ result }), fail = () => reply({ error: { message: 'no' } });
    const ask = async (ser, v, type) => answer({ result: b64(await ser.serialize(v, type)) });
    if (method === 'chain.get_chain_id') return answer({ chain_id: MAINNET });
    if (method === 'chain.get_account_nonce') return answer({ nonce: params.account === key.address && chain.keyNonce ? b64(Uint8Array.from([0x28, chain.keyNonce])) : 'KAA=' });
    if (method === 'chain.get_account_rc') return answer({ rc: '900000000000' });
    if (method === 'chain.get_resource_limits') return answer({ resource_limit_data: { disk_storage_cost: '10', network_bandwidth_cost: '10', compute_bandwidth_cost: '1' } });
    if (method === 'chain.submit_transaction') { sent.push(params.transaction); return answer({ receipt: { id: params.transaction.id, reverted: false, rc_used: '1' } }); }
    if (method === 'contract_meta_store.get_contract_meta') {
      return chain.live ? answer({ meta: { hash: '0x1220' + (chain.live.sha || WASM_SHA), authorizes_call_contract: true, authorizes_transaction_application: true, authorizes_upload_contract: chain.live.flag !== false } }) : answer({});
    }
    if (method === 'account_history.get_account_history') {
      assert.strictEqual(params.irreversible, false, 'the newest blocks count too');
      if ((chain.noHistory || []).includes(host)) return answer({});
      const ids = params.address === USED ? ['0xold'] : params.address === key.address ? chain.history || [] : [];
      return answer(ids.length ? { values: ids.map((x) => ({ trx: { transaction: { id: x } } })) } : {});
    }
    if (method === 'chain.read_contract') {
      const e = Number(params.entry_point);
      if (params.contract_id === key.address) {
        if (!chain.live) return fail();
        const l = chain.live;
        if (e === E.get_info.entry_point) return ask(escrow, { template: 'afp-escrow/1', owner: l.owner || owner.address, paused: !!l.paused }, E.get_info.return);
        if (e === E.get_owner.entry_point) return ask(escrow, { value: l.owner || owner.address }, E.get_owner.return);
        if (e === E.get_pending_owner.entry_point) return ask(escrow, {}, E.get_pending_owner.return);
        if (e === E.get_guardian.entry_point) return ask(escrow, l.guardian ? { value: l.guardian } : {}, E.get_guardian.return);
        if (e === E.get_settings.entry_point) return ask(escrow, { current: l.settings || D.SETTINGS }, E.get_settings.return);
        if (e === E.get_upgrade.entry_point) return ask(escrow, {}, E.get_upgrade.return);
        return fail();
      }
      if (e === T.decimals.entry_point) return ask(tokens, { value: chain.decimals || 8 }, T.decimals.return);
      if (e === T.getAllowances.entry_point) return ask(tokens, { allowances: params.contract_id === KOIN && chain.allowance ? [{ spender: STRANGER, value: '5' }] : [] }, T.getAllowances.return);
      if (e === T.allowance.entry_point) return ask(tokens, { value: '0' }, T.allowance.return);
    }
    return fail();
  };
}
async function run(chain, fn) {
  const real = [globalThis.fetch, globalThis.setTimeout, console.log, process.exitCode];
  const sent = [], said = [];
  globalThis.fetch = node(chain, sent);
  globalThis.setTimeout = (f) => real[1](f, 0); // no real waits
  console.log = (...a) => said.push(a.join(' '));
  let out, error;
  try { out = await fn(); } catch (e) { error = e; } finally { [globalThis.fetch, globalThis.setTimeout, console.log] = real; process.exitCode = real[3]; }
  return { out, error, sent, said: said.join('\n') };
}
// what the Owner page does with the file: the owner signs it in Kondor
async function signedFile(change = () => {}) {
  const r = await run({}, () => D.deploy(owner.address, RPC, { cleared: WASM_SHA }));
  assert.strictEqual(r.error, undefined, r.error && r.error.message);
  assert.strictEqual(r.sent.length, 0, 'deploy never sends');
  const f = JSON.parse(fs.readFileSync(r.out, 'utf8'));
  assert.strictEqual(f.transaction.signatures.length, 1, 'signed by the contract key only');
  await owner.signTransaction(f.transaction);
  await change(f);
  const p = path.join(dir, 'escrow-deploy-tx-signed.json');
  fs.writeFileSync(p, JSON.stringify(f));
  return { p, f };
}

test('deploy prepares one transaction (nothing sent), send sends exactly that once, confirm says CONFIRMED', async () => {
  const { p, f } = await signedFile();
  assert.deepStrictEqual(f.transaction.operations.map((o) => Object.keys(o)[0]), ['upload_contract', 'call_contract']);
  const s = await run({}, () => D.sendSigned(p, RPC, { cleared: WASM_SHA }));
  assert.strictEqual(s.error, undefined, s.error && s.error.message);
  assert.strictEqual(s.sent.length, 1);
  assert.strictEqual(s.sent[0].id, f.transaction.id);
  assert.deepStrictEqual((await Signer.recoverAddresses(s.sent[0])).sort(), [owner.address, key.address].sort());
  const c = await run({ live: {}, history: [f.transaction.id] }, () => D.confirm(p, RPC));
  assert.strictEqual(c.out, true, c.said);
  assert.match(c.said, /CONFIRMED/);
  assert.match(c.said, /at most 30\.00000000 a side/);
});
const USED_KEYS = {
  'it gave an allowance': { allowance: true }, 'it sent something': { keyNonce: 1 }, 'a transaction touched it': { history: ['0xaa'] },
  'a node that keeps no histories proves nothing (first node)': { noHistory: [RPC] }, '(second node)': { noHistory: [OTHER] },
};
for (const [name, chain] of Object.entries(USED_KEYS)) {
  test(`a key that is not proven brand-new is refused by deploy and by send: ${name}`, async () => {
    const { p } = await signedFile();
    const file = path.join(dir, 'escrow-deploy-tx.json');
    fs.rmSync(file);
    const d = await run(chain, () => D.deploy(owner.address, RPC, { cleared: WASM_SHA }));
    assert.match(String(d.error && d.error.message), /Not safe to upload with this key[\s\S]*Nothing was prepared/);
    assert.ok(!fs.existsSync(file), 'no file was made');
    const s = await run(chain, () => D.sendSigned(p, RPC, { cleared: WASM_SHA }));
    assert.match(String(s.error && s.error.message), /Not safe to upload with this key[\s\S]*Nothing was sent/);
    assert.strictEqual(s.sent.length, 0);
  });
}
test('deploy refuses: the fee wallet or the key itself as owner, code already there, a capped token without 8 decimals', async () => {
  for (const [who, chain, why] of [[D.SETTINGS.fee_to, {}, /must not be the fee wallet/], [key.address, {}, /never the contract itself/], [owner.address, { live: {} }, /already code/], [owner.address, { decimals: 6 }, /6 decimals, not 8/]]) {
    const r = await run(chain, () => D.deploy(who, RPC, { cleared: WASM_SHA }));
    assert.match(String(r.error && r.error.message), why);
  }
});
const CHANGED = {
  'other settings named': [(f) => { f.settings = { ...f.settings, fee_bps: 1 }; }, /other fee settings/],
  'other initialize arguments': [(f) => { f.transaction.operations[1].call_contract.args = f.transaction.operations[1].call_contract.args.slice(0, -8) + 'AAAAAAA='; }, /operations are not exactly/],
  'a permission flag off': [(f) => { f.transaction.operations[0].upload_contract.authorizes_upload_contract = false; }, /operations are not exactly/],
  'one more operation': [(f) => { f.transaction.operations.push(f.transaction.operations[1]); }, /operations are not exactly/],
  'another owner named': [(f) => { f.owner = STRANGER; }, /not paid by the owner wallet/],
  'another id': [(f) => { f.transaction.id = '0x1220' + '11'.repeat(32); }, /id does not match/],
  'no owner signature': [(f) => { f.transaction.signatures = f.transaction.signatures.slice(0, 1); }, /no valid signature from the owner/],
};
for (const [name, [change, why]] of Object.entries(CHANGED)) {
  test(`send refuses a changed file: ${name}`, async () => {
    const { p } = await signedFile(change);
    const s = await run({}, () => D.sendSigned(p, RPC, { cleared: WASM_SHA }));
    assert.match(String(s.error && s.error.message), why);
    assert.strictEqual(s.sent.length, 0);
  });
}
const c30 = (cap) => ({ ...D.SETTINGS, caps: D.SETTINGS.caps.map((c) => ({ ...c, cap })) });
const WRONG = {
  'another owner': [{ owner: STRANGER }, /FAIL {2}the owner is/],
  'another fee wallet': [{ settings: { ...D.SETTINGS, fee_to: STRANGER } }, /FAIL {2}the fee wallet, fee and caps/],
  'a cap of 30 base units instead of 30.00000000': [{ settings: c30('30') }, /FAIL {2}the fee wallet, fee and caps/],
  'a permission flag off': [{ flag: false }, /FAIL {2}all three permission flags/],
  'other code': [{ sha: 'ab'.repeat(32) }, /FAIL {2}the contract runs this build/],
  'a guardian nobody named': [{ guardian: STRANGER }, /FAIL {2}no handover and no guardian/],
  'paused': [{ paused: true }, /FAIL {2}it answers as/],
};
for (const [name, [live, why]] of Object.entries(WRONG)) {
  test(`confirm fails on: ${name}`, async () => {
    const { p, f } = await signedFile();
    const c = await run({ live, history: [f.transaction.id] }, () => D.confirm(p, RPC));
    assert.strictEqual(c.out, false);
    assert.match(c.said, why);
    assert.match(c.said, /NOT CONFIRMED/);
  });
}
test('confirm: another transaction on the address, or an open allowance, is shown and never confirmed', async () => {
  const { p, f } = await signedFile();
  const c = await run({ live: {}, history: [f.transaction.id, '0xother'] }, () => D.confirm(p, RPC));
  assert.strictEqual(c.out, false);
  assert.match(c.said, /FAIL {2}nothing else ever touched this address[\s\S]*0xother[\s\S]*can be harmless/);
  const a = await run({ live: {}, history: [f.transaction.id], allowance: true }, () => D.confirm(p, RPC));
  assert.strictEqual(a.out, false);
});

test('AB-322: until this build is cleared, nothing is prepared or sent on the main network', async () => {
  assert.strictEqual(require('../../js/prepared-upload.js').ESCROW_CLEARED, false);
  const r = await run({}, () => D.deploy(owner.address, RPC));
  assert.match(String(r.error), /not cleared for upload/); assert.deepStrictEqual(r.sent, []);
  const other = await run({}, () => D.deploy(owner.address, RPC, { cleared: 'ab'.repeat(32) }));
  assert.match(String(other.error), /not cleared for upload/, 'another build was cleared, not this one');
  const { p } = await signedFile(), s = await run({}, () => D.sendSigned(p, RPC));
  assert.match(String(s.error), /not cleared for upload/); assert.deepStrictEqual(s.sent, []);
});
