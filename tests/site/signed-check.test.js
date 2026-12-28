// AB-073: js/pools.js and js/wallet.js send only what the wallet signed AFTER it is checked against what was built.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');

const root = path.join(__dirname, '..', '..');
globalThis.window = globalThis; globalThis.self = globalThis;
require('../../vendor/koilib-9.4.1.min.js');
require('../../js/code-pin.js'); // AB-218: signCheckSend refuses to send without it
require('../../js/signed-check.js');
const { Transaction, Signer, utils } = globalThis;
const C = globalThis.AFPSignedCheck;

const user = Signer.fromSeed('afp-test-signed-check-user'), other = Signer.fromSeed('afp-test-signed-check-other');
const KOIN = '19GYjDBVXU7keLbYvMLazsGQn3GTWHjHkK';
const CHAIN = 'EiBZK_GGVP0H_fXVAM3j6EAuz3-B-l3ejxRSewi7qIBfSA==', NONCE = 'KAc=';
const transferOp = (to, value) => ({ call_contract: { contract_id: KOIN, entry_point: 0x27f576ca, args: utils.encodeBase64url(new Uint8Array([10, 3, 1, 2, 3, 18, to.length, ...Buffer.from(to), 24, value])) } });
const build = async (ops, header = {}) => JSON.parse(JSON.stringify(await Transaction.prepareTransaction({ header: { chain_id: CHAIN, rc_limit: '500000000', nonce: NONCE, payer: user.address, ...header }, operations: ops })));
const sign = async (tx, s = user) => { const t = JSON.parse(JSON.stringify(tx)); await s.signTransaction(t); return t; };

test('the transaction the wallet signed as built passes, with our own operations', async () => {
  const built = await build([transferOp('AAA', 5)]);
  const signed = await sign(built);
  const out = await C.check(built, signed, '1000000000');
  assert.strictEqual(out.id, built.id);
  assert.deepStrictEqual(out.operations, built.operations);
  // a wallet that writes the operations its own way (base64 padding) but signs the same id passes too
  const reenc = { ...signed, operations: signed.operations.map((o) => ({ call_contract: { ...o.call_contract, args: o.call_contract.args + '==' } })) };
  assert.deepStrictEqual((await C.check(built, reenc, '1000000000')).operations, built.operations);
});

test('what is sent carries the payer\'s signature over the rebuilt id (header rebuilt here, not the wallet\'s object)', async () => {
  const built = await build([transferOp('AAA', 5)]);
  const signed = await sign(built);
  const out = await C.check(built, { ...signed, header: { ...signed.header, extra: 'x' } }, '1000000000');
  assert.strictEqual(out.header.extra, undefined, 'extra fields from the wallet are not sent');
  const [addr] = await Signer.recoverAddresses(out);
  assert.strictEqual(addr, user.address);
  await assert.rejects(C.signCheckSend({ signer: { signTransaction: async (t) => sign(t) }, provider: { getAccountRc: async () => 'NaN', sendTransaction: async () => { throw new Error('must not send'); } }, tx: built, rcAvailable: 'lots' }), /Nothing was sent/);
});

test('the wallet may set its own Mana limit, never above what the payer has', async () => {
  const built = await build([transferOp('AAA', 5)]);
  const rcSigned = await sign(await build([transferOp('AAA', 5)], { rc_limit: '700000000' }));
  assert.strictEqual((await C.check(built, rcSigned, '1000000000')).header.rc_limit, '700000000');
  await assert.rejects(C.check(built, rcSigned, '600000000'), /Mana limit above what the account has.*Nothing was sent/);
});

test('changed operations, payer, chain or nonce, or no signature, are refused: nothing is sent', async () => {
  const built = await build([transferOp('AAA', 5)]);
  // another receiver, signed honestly by the wallet for its own operations
  const swapped = await sign(await build([transferOp('BAD', 5)]));
  await assert.rejects(C.check(built, swapped, '1000000000'), /operations were changed/);
  // the right operations shown, but the id is of other operations
  await assert.rejects(C.check(built, { ...swapped, operations: built.operations }, '1000000000'), /operations were changed/);
  await assert.rejects(C.check(built, await sign(await build([transferOp('AAA', 5)], { payer: other.address }), other), '1000000000'), /another payer/);
  await assert.rejects(C.check(built, await sign(await build([transferOp('AAA', 5)], { chain_id: 'EiAAKqFi-puoXnuJTdn7qBGGJa8yd-dcS2P0ciODe4wupQ==' })), '1000000000'), /another chain/);
  await assert.rejects(C.check(built, await sign(await build([transferOp('AAA', 5)], { nonce: 'KAg=' })), '1000000000'), /another nonce/);
  await assert.rejects(C.check(built, { ...built, signatures: [] }, '1000000000'), /did not sign/);
  await assert.rejects(C.check(built, null, '1000000000'), /gave nothing back/);
  await assert.rejects(C.check(built, await sign(await build([transferOp('AAA', 5)], { payee: other.address })), '1000000000'), /another payee/);
  for (const rc of ['0', 'lots', '-5']) {
    await assert.rejects(C.check(built, { ...(await sign(built)), header: { ...built.header, rc_limit: rc } }, '1000000000'), /Mana limit above/);
  }
});

test('signCheckSend: signs without broadcast, checks, then sends through our node; a bad wallet sends nothing', async () => {
  const built = await build([transferOp('AAA', 5)]);
  const sent = [];
  const provider = { sendTransaction: async (tx, broadcast) => { sent.push([tx, broadcast]); return { receipt: { id: tx.id } }; } };
  const honest = { signTransaction: async (tx) => sign(tx) };
  const r = await C.signCheckSend({ signer: honest, provider, tx: built, rcAvailable: '1000000000', abis: {} });
  assert.strictEqual(r.transaction.id, built.id);
  assert.strictEqual(sent.length, 1);
  assert.strictEqual(sent[0][1], true);
  const evil = { signTransaction: async () => sign(await build([transferOp('BAD', 5)])), sendTransaction: async () => { throw new Error('must not broadcast itself'); } };
  await assert.rejects(C.signCheckSend({ signer: evil, provider, tx: built, rcAvailable: '1000000000' }), /Nothing was sent/);
  assert.strictEqual(sent.length, 1, 'nothing more was sent');
  // a wallet that can't take the ABIs signs without them, as before
  let calls = 0;
  const picky = { signTransaction: async (tx, abis) => { calls++; if (abis) throw new Error('DataCloneError: could not be cloned'); return sign(tx); } };
  await C.signCheckSend({ signer: picky, provider, tx: built, rcAvailable: '1000000000', abis: {} });
  assert.strictEqual(calls, 2);
  // a phone wallet that answers { transaction }; Mana that recharged while the person reviewed (limit above the first
  // reading, below the second)
  const rcSigned = await sign(await build([transferOp('AAA', 5)], { rc_limit: '700000000' }));
  const phone = { signTransaction: async () => ({ transaction: rcSigned }) };
  const p2 = { ...provider, getAccountRc: async () => '800000000' };
  assert.strictEqual((await C.signCheckSend({ signer: phone, provider: p2, tx: built, rcAvailable: '600000000' })).transaction.header.rc_limit, '700000000');
  await assert.rejects(C.signCheckSend({ signer: phone, provider: { ...provider, getAccountRc: async () => '650000000' }, tx: built, rcAvailable: '600000000' }), /Mana limit above/);
});

test('pools.js and wallet.js never let the wallet broadcast; both pages load the check first', () => {
  for (const f of ['js/pools.js', 'js/wallet.js']) {
    const src = fs.readFileSync(path.join(root, f), 'utf8');
    assert.doesNotMatch(src, /signer\.sendTransaction\(/, `${f}: the wallet must only sign`);
    assert.match(src, /AFPSignedCheck\.signCheckSend\(\{ signer, provider, tx, rcAvailable: rc, abis: plainAbis \}\)/);
  }
  for (const [page, script] of [['index.html', 'pools.js'], ['vhp.html', 'wallet.js']]) {
    const html = fs.readFileSync(path.join(root, page), 'utf8');
    const a = html.indexOf('js/signed-check.js?v='), b = html.indexOf(`js/${script}?v=`);
    assert.ok(a > 0 && a < b, `${page} loads signed-check.js before ${script}`);
  }
});
