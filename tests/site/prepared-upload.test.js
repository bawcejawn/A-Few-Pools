// AB-023: the owner panel's "Send prepared upgrade" only lets the owner sign a deploy.js upgrade file that uploads code
// to THIS pool, paid by the connected owner wallet, with all three permission flags on and the fingerprint it names.
const test = require('node:test');
const assert = require('node:assert');
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const { checkPrepared } = require('../../js/prepared-upload.js');

const POOL = '17JXKTCKbhAemkUnU7414frEXBj2X6DebR', OWNER = '1DAHmrQJMAbn4FmMMrew78wPUizjVdbBrd', OTHER = '1NsQbH5AhQXgtSNg1ejpFqTi2hmCWz1eQS';
const code = crypto.randomBytes(500), sha = crypto.createHash('sha256').update(code).digest('hex');
const NONCE = 'KAc=', CHAIN = 'EiBZK_GGVP0H_fXVAM3j6EAuz3-B-l3ejxRSewi7qIBfSA==';
function file(edit = () => {}) {
  const f = { what: 'upgrade', contract: POOL, owner: OWNER, wasm_sha256: sha, transaction: {
    id: '0x1220' + 'ab'.repeat(32),
    header: { chain_id: CHAIN, rc_limit: '6000000000', nonce: NONCE, operation_merkle_root: 'x', payer: OWNER },
    operations: [{ upload_contract: { contract_id: POOL, bytecode: code.toString('base64url'), abi: '{}', authorizes_call_contract: true, authorizes_transaction_application: true, authorizes_upload_contract: true } }],
    signatures: ['c2ln'] } };
  edit(f, f.transaction, f.transaction.operations[0].upload_contract);
  return JSON.stringify(f);
}
const want = { owner: OWNER, contract: POOL, nonce: NONCE, chainId: CHAIN };

test('a good upgrade file passes and shows the fingerprint', async () => {
  const r = await checkPrepared(file(), want);
  assert.deepStrictEqual(r.errors, []);
  assert.ok(r.ok);
  assert.ok(r.rows.some(([l, v]) => l === 'Code fingerprint' && v === sha));
});

const bad = {
  'not JSON': () => 'nope',
  'a deploy file (more than an upload)': () => file(f => { f.what = 'deploy'; }),
  'another contract': () => file((f, t, u) => { f.contract = OTHER; u.contract_id = OTHER; }),
  'upload to another contract': () => file((f, t, u) => { u.contract_id = OTHER; }),
  'another payer (the pool itself)': () => file((f, t) => { t.header.payer = POOL; }),
  'another payee': () => file((f, t) => { t.header.payee = OTHER; }),
  'stale nonce': () => file((f, t) => { t.header.nonce = 'KAY='; }),
  'another network': () => file((f, t) => { t.header.chain_id = 'xyz'; }),
  'a second operation': () => file((f, t) => { t.operations.push({ call_contract: { contract_id: POOL, entry_point: 1, args: '' } }); }),
  'a call instead of an upload': () => file((f, t) => { t.operations = [{ call_contract: { contract_id: POOL, entry_point: 1, args: '' } }]; }),
  'call flag off': () => file((f, t, u) => { delete u.authorizes_call_contract; }),
  'upload flag off': () => file((f, t, u) => { u.authorizes_upload_contract = false; }),
  'transaction-application flag off': () => file((f, t, u) => { delete u.authorizes_transaction_application; }),
  'code differs from the named fingerprint': () => file((f, t, u) => { u.bytecode = crypto.randomBytes(500).toString('base64url'); }),
  'no contract-key signature': () => file((f, t) => { t.signatures = []; }),
  'already two signatures': () => file((f, t) => { t.signatures.push('eHg'); }),
};
for (const [name, mk] of Object.entries(bad)) {
  test('refused: ' + name, async () => {
    const r = await checkPrepared(mk(), want);
    assert.strictEqual(r.ok, false);
    assert.ok(r.errors.length > 0);
  });
}

test('an id that does not match the header is refused', async () => {
  const r = await checkPrepared(file(), { ...want, computeId: () => '0x1220' + 'cd'.repeat(32) });
  assert.strictEqual(r.ok, false);
});

test('the owner panel checks the file, then makes sure Kondor changed nothing but adding a signature', () => {
  const js = fs.readFileSync(path.join(__dirname, '..', '..', 'js', 'pools.js'), 'utf8');
  const fn = js.slice(js.indexOf('async function doSendPrepared'), js.indexOf('function renderFees'));
  assert.match(fn, /W\.address !== OWNER/);
  assert.match(fn, /checkPrepared\(.*owner: W\.address, contract: CONTRACT, nonce, chainId, computeId/);
  assert.match(fn, /if \(!r\.ok\) throw/);
  assert.match(fn, /await review\(/);
  assert.match(fn, /TermsGate/);
  assert.match(fn, /signed\.id !== id/);
  assert.match(fn, /computeTransactionId\(signed\.header\) !== id/);
  assert.match(fn, /signed\.signatures\.length !== 2/);
  assert.match(fn, /signed\.signatures\[0\] !== first/);
  // checked before it is sent: the send comes after the check
  assert.ok(fn.indexOf('signed.id !== id') < fn.indexOf('provider.sendTransaction(signed'));
  const html = fs.readFileSync(path.join(__dirname, '..', '..', 'index.html'), 'utf8');
  assert.ok(html.indexOf('js/prepared-upload.js?v=') > 0 && html.indexOf('js/prepared-upload.js?v=') < html.indexOf('js/pools.js?v='));
});
