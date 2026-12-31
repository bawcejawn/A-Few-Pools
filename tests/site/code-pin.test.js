// AB-116: right before a send, the code of every own contract the transaction calls must be a pinned build.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
require('../../js/code-pin.js');
const P = globalThis.AFPCodePin;
const root = path.join(__dirname, '..', '..');
const read = f => fs.readFileSync(path.join(root, f), 'utf8');
const ON = { authorizes_call_contract: true, authorizes_transaction_application: true, authorizes_upload_contract: true };
const cfg = { contract: '1Pool', baskets: '1Bask', votes: '1Vote', shareLock: '1Lock', tokens: [] };
const call = id => ({ call_contract: { contract_id: id, entry_point: 1, args: '' } });
const node = codes => ({ calls: [], async invokeGetContractMetadata(id) { this.calls.push(id); if (codes[id] instanceof Error) throw codes[id]; return codes[id] === undefined ? {} : { value: { ...ON, hash: codes[id] } }; } });
const V4 = P.PINS.contract[0], V5 = P.PINS.contract[1];

test('pinned code passes, any other code stops the send', async () => {
  assert.strictEqual(await P.check(node({ '1Pool': '0x1220' + V4 }), [call('1Pool')], cfg), true);
  assert.strictEqual(await P.check(node({ '1Pool': '0x1220' + V5 }), [call('1Pool')], cfg), true, 'the reviewed next build');
  await assert.rejects(P.check(node({ '1Pool': '0x1220' + 'ab'.repeat(32) }), [call('1Pool')], cfg), /contract code changed/i);
  await assert.rejects(P.check(node({ '1Pool': '0x1220' + P.PINS.baskets[0] }), [call('1Pool')], cfg), /contract code changed/i, "the Baskets build is not a pool build");
});
test('an unreadable fingerprint stops the send (fail closed)', async () => {
  await assert.rejects(P.check(node({ '1Pool': new Error('timeout') }), [call('1Pool')], cfg), /Could not read the code fingerprint/);
  await assert.rejects(P.check(node({}), [call('1Pool')], cfg), /Could not read the code fingerprint/);
});
test('ids are compared trimmed: a stray space in the config never turns the check off', async () => {
  await assert.rejects(P.check(node({ '1Pool': 'ee'.repeat(32) }), [call('1Pool')], { contract: ' 1Pool ' }), /contract code changed/i);
  await assert.rejects(P.check(node({ '1Pool': 'ee'.repeat(32) }), [call(' 1Pool')], { contract: '1Pool' }), /contract code changed/i);
});
test('every own contract in the transaction is read; other contracts are not', async () => {
  const n = node({ '1Pool': V4, '1Bask': P.PINS.baskets[0] });
  await P.check(n, [call('1Tok'), call('1Pool'), call('1Bask'), call('1Pool')], cfg);
  assert.deepStrictEqual(n.calls.sort(), ['1Bask', '1Pool']);
  await assert.rejects(P.check(node({ '1Pool': V4, '1Vote': 'cc'.repeat(32) }), [call('1Pool'), call('1Vote')], cfg), /contract code changed/i);
});
test('the new builds are the Owner page pins (one place to update when a contract is rebuilt)', () => {
  const p = read('js/pools.js');
  const pin = name => p.match(new RegExp(`const ${name} = '([0-9a-f]{64})'`))[1];
  assert.ok(P.PINS.contract.includes(pin('POOL_WASM_SHA256')));
  // AB-221: a build that is not cleared for upload is never known to the code check; a cleared one always is
  const { mayUpload } = require('../../js/prepared-upload.js');
  assert.strictEqual(P.PINS.baskets.includes(pin('BASKETS_WASM_SHA256')), mayUpload(pin('BASKETS_WASM_SHA256')));
  assert.ok(P.PINS.baskets.includes(pin('BASKETS_UPGRADE_FROM')));
  assert.strictEqual(P.PINS.votes.includes(pin('VOTES_WASM_SHA256')), mayUpload(pin('VOTES_WASM_SHA256')));
  assert.ok(P.PINS.shareLock.includes(pin('SHARELOCK_WASM_SHA256')));
});
test('wired into every send of the Pools engine, after signing and before the node', () => {
  const p = read('js/pools.js'), s = read('js/signed-check.js'), html = read('index.html');
  assert.match(p, /const pin = \(\) => window\.AFPCodePin\.check\(provider, ops\);/);
  assert.match(p, /if \(!window\.AFPCodePin\) throw new Error/);
  assert.match(p, /await pin\(\); \/\/ KOIN Vault/);
  assert.match(p, /await pin\(\);\s*res = await provider\.sendTransaction\(signed, true\);/);
  assert.match(p, /signCheckSend\(\{ signer, provider, tx, rcAvailable: rc, abis: plainAbis \}\); \/\/ \(runs the code pin/);
  assert.match(s, /const checked = await check\(built, signed, rc\.toString\(\)\);[\s\S]{0,250}if \(!g\.AFPCodePin \|\| typeof g\.AFPCodePin\.check !== 'function'\) throw new Error\([^\n]*\n\s*await g\.AFPCodePin\.check\(provider, checked\.operations\);\s*const res = await provider\.sendTransaction/);
  assert.ok(html.indexOf('js/code-pin.js?v=') > 0 && html.indexOf('js/code-pin.js?v=') < html.indexOf('js/pools.js?v='));
  // every page that signs through signed-check.js loads the code pin (AB-218: without it nothing is sent)
  for (const f of fs.readdirSync(root).filter(x => x.endsWith('.html'))) { const h = read(f); if (h.includes('js/signed-check.js?v=')) assert.ok(h.includes('js/code-pin.js?v='), f); }
});
test('signCheckSend runs the code pin after the check and sends nothing when it fails', async () => {
  require('../../js/signed-check.js');
  const S = globalThis.AFPSignedCheck;
  const prev = [globalThis.Transaction, globalThis.POOLS_CONFIG];
  globalThis.Transaction = { prepareTransaction: async t => ({ id: 'x', header: { ...t.header, operation_merkle_root: 'm' }, operations: t.operations }) };
  globalThis.POOLS_CONFIG = cfg;
  try {
    const tx = { header: { chain_id: 'c', nonce: 'n', payer: '1P', rc_limit: '10' }, operations: [call('1Pool')] };
    const signer = { signTransaction: async t => ({ ...t, id: 'x', header: { ...t.header, operation_merkle_root: 'm' }, signatures: ['sig'] }) };
    let sent = 0;
    const provider = code => ({ sendTransaction: async () => { sent++; return { receipt: {} }; }, invokeGetContractMetadata: async () => ({ value: { ...ON, hash: code } }) });
    await assert.rejects(S.signCheckSend({ signer, provider: provider('ee'.repeat(32)), tx, rcAvailable: '10' }), /contract code changed/i);
    assert.strictEqual(sent, 0, 'nothing sent');
    await S.signCheckSend({ signer, provider: provider(V4), tx, rcAvailable: '10' });
    assert.strictEqual(sent, 1);
  } finally { [globalThis.Transaction, globalThis.POOLS_CONFIG] = prev; }
});
