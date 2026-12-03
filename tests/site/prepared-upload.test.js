// AB-023: the owner panel's "Send prepared upgrade" only lets the owner sign a deploy.js upgrade file that uploads code
// to THIS pool, paid by the connected owner wallet, with all three permission flags on and the fingerprint it names.
const test = require('node:test');
const assert = require('node:assert');
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const { checkPrepared } = require('../../js/prepared-upload.js');

// the site's own koilib bundle (a browser script: it sets Transaction, Contract, Signer as globals)
globalThis.window = globalThis; globalThis.self = globalThis;
require('../../vendor/koilib-9.4.1.min.js');
const { Transaction, Contract, Signer } = globalThis;

const key = Signer.fromSeed('afp-test-contract-key'), owner = Signer.fromSeed('afp-test-owner'), other = Signer.fromSeed('afp-test-other');
const POOL = key.address, OWNER = owner.address, OTHER = other.address;
const code = crypto.randomBytes(500), sha = crypto.createHash('sha256').update(code).digest('hex');
const CHAIN = 'EiBZK_GGVP0H_fXVAM3j6EAuz3-B-l3ejxRSewi7qIBfSA==';
const NONCE = 'KAc=';
const rebuildId = async t => { const h = t.header; return (await Transaction.prepareTransaction({ header: { chain_id: h.chain_id, rc_limit: h.rc_limit, nonce: h.nonce, payer: h.payer, ...(h.payee ? { payee: h.payee } : {}) }, operations: JSON.parse(JSON.stringify(t.operations)) })).id; };
const prep = async (ops, header = {}) => {
  const tx = await Transaction.prepareTransaction({ header: { chain_id: CHAIN, rc_limit: '6000000000', nonce: NONCE, payer: OWNER, ...header }, operations: ops });
  await key.signTransaction(tx);
  return JSON.parse(JSON.stringify(tx));
};
// built the way deploy.js builds it (koilib's own operation and header format)
const uploadOp = async (flags = {}) => (await new Contract({ id: POOL, abi: { methods: {} }, signer: key, bytecode: code }).deploy({ abi: '{}', authorizesCallContract: true, authorizesTransactionApplication: true, authorizesUploadContract: true, ...flags, onlyOperation: true })).operation;
let GOOD;
async function file(edit = async () => {}) {
  if (!GOOD) GOOD = await prep([await uploadOp()]);
  const f = { what: 'upgrade', contract: POOL, owner: OWNER, wasm_sha256: sha, transaction: JSON.parse(JSON.stringify(GOOD)) };
  await edit(f, f.transaction, f.transaction.operations[0].upload_contract);
  return JSON.stringify(f);
}
// for an edit that changes the operations or the header: build and sign the transaction again so its id is consistent
const resign = async (f, ops, header) => { f.transaction = await prep(ops, header); };
const want = { owner: OWNER, contract: POOL, nonce: NONCE, chainId: CHAIN, rebuildId };

test('a good upgrade file passes and shows the fingerprint', async () => {
  const r = await checkPrepared(await file(), want);
  assert.deepStrictEqual(r.errors, []);
  assert.ok(r.ok);
  assert.ok(r.rows.some(([l, v]) => l === 'Code fingerprint' && v === sha));
});

const bad = {
  'not JSON': async () => 'nope',
  'a deploy file': () => file(f => { f.what = 'deploy'; }),
  'another contract': () => file(f => { f.contract = OTHER; }),
  'upload to another contract': () => file(async f => resign(f, [{ upload_contract: { ...(await uploadOp()).upload_contract, contract_id: OTHER } }])),
  'another payer (the pool itself)': () => file(async f => resign(f, [await uploadOp()], { payer: POOL })),
  'another payee': () => file(async f => resign(f, [await uploadOp()], { payee: OTHER })),
  'stale nonce': () => file(async f => resign(f, [await uploadOp()], { nonce: 'KAY=' })),
  'another network': () => file(async f => resign(f, [await uploadOp()], { chain_id: 'EiAAAA==' })),
  'a second operation': async () => { return file(async f => resign(f, [await uploadOp(), { call_contract: { contract_id: POOL, entry_point: 1, args: '' } }])); },
  'a call instead of an upload': () => file(async f => resign(f, [{ call_contract: { contract_id: POOL, entry_point: 1, args: '' } }])),
  'call flag off': () => file(async f => resign(f, [await uploadOp({ authorizesCallContract: false })])),
  'upload flag off': () => file(async f => resign(f, [await uploadOp({ authorizesUploadContract: false })])),
  'transaction-application flag off': () => file(async f => resign(f, [await uploadOp({ authorizesTransactionApplication: false })])),
  'code differs from the named fingerprint': () => file(f => { f.wasm_sha256 = 'ab'.repeat(32); }),
  'no contract-key signature': () => file((f, t) => { t.signatures = []; }),
  'already two signatures': () => file((f, t) => { t.signatures.push(t.signatures[0]); }),
  // the attack: a header (and so an id and a signature) made for OTHER operations, shown next to a harmless upload
  'a header made for different operations': () => file(async (f, t) => {
    const hidden = await prep([{ call_contract: { contract_id: '15DJN4a8SgrbGhhGksSBASiSYjGnMU8dGL', entry_point: 670398154, args: 'AAAA' } }]);
    t.header = hidden.header; t.id = hidden.id; t.signatures = hidden.signatures;
  }),
  'an id that does not match the header': () => file((f, t) => { t.id = '0x1220' + 'cd'.repeat(32); }),
};
for (const [name, mk] of Object.entries(bad)) {
  test('refused: ' + name, async () => {
    const r = await checkPrepared(await mk(), want);
    assert.strictEqual(r.ok, false);
    assert.ok(r.errors.length > 0);
  });
}

test('the owner panel checks the file, then makes sure Kondor changed nothing but adding a signature', () => {
  const js = fs.readFileSync(path.join(__dirname, '..', '..', 'js', 'pools.js'), 'utf8');
  const fn = js.slice(js.indexOf('async function doSendPrepared'), js.indexOf('function renderFees'));
  assert.match(fn, /W\.address !== OWNER/);
  assert.match(fn, /checkPrepared\(.*owner: W\.address, contract: CONTRACT, nonce, chainId, rebuildId/);
  assert.match(fn, /get_upgrade\(\)/);
  assert.match(fn, /if \(!r\.ok\) throw/);
  assert.match(fn, /await review\(/);
  assert.match(fn, /TermsGate/);
  assert.match(fn, /signed\.id !== id/);
  assert.match(fn, /\(await rebuildId\(signed\)\) !== id/);
  assert.match(js, /const rebuildId = async t => .*prepareTransaction\(\{ header: \{ chain_id: h\.chain_id, rc_limit: h\.rc_limit, nonce: h\.nonce, payer: h\.payer/);
  assert.match(fn, /signed\.signatures\.length !== 2/);
  assert.match(fn, /signed\.signatures\[0\] !== first/);
  // checked before it is sent: the send comes after the check
  assert.ok(fn.indexOf('signed.id !== id') < fn.indexOf('provider.sendTransaction(signed'));
  const html = fs.readFileSync(path.join(__dirname, '..', '..', 'index.html'), 'utf8');
  assert.ok(html.indexOf('js/prepared-upload.js?v=') > 0 && html.indexOf('js/prepared-upload.js?v=') < html.indexOf('js/pools.js?v='));
});
