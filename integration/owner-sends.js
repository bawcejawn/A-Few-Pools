// Does what the pools page owner panel's "Send prepared upgrade" button does with a file from deploy.js: checks it is
// paid by the owner and only uploads/calls the one contract, adds the owner's signature (Kondor on the site), checks
// the transaction id did not change and both signatures are there, sends it and waits for the block.
const fs = require('fs');
const { Transaction } = require('koilib');
module.exports = async function ownerSends(provider, owner, file) {
  const f = JSON.parse(fs.readFileSync(file, 'utf8'));
  const tx = f.transaction, id = tx.id;
  if (tx.header.payer !== owner.address) throw new Error('not paid by the owner');
  for (const op of tx.operations) {
    const cid = op.upload_contract ? op.upload_contract.contract_id : op.call_contract ? op.call_contract.contract_id : null;
    if (cid !== f.contract) throw new Error('an operation outside the contract');
  }
  // the id must be rebuilt from the operations themselves (the header's operation fingerprint can't name other ones)
  const h = tx.header;
  const rebuilt = (await Transaction.prepareTransaction({ header: { chain_id: h.chain_id, rc_limit: h.rc_limit, nonce: h.nonce, payer: h.payer, ...(h.payee ? { payee: h.payee } : {}) }, operations: JSON.parse(JSON.stringify(tx.operations)) })).id;
  if (rebuilt !== id) throw new Error('the header does not match the operations');
  await owner.signTransaction(tx);
  if (tx.id !== id || tx.signatures.length !== 2) throw new Error('the transaction changed while signing');
  const { transaction, receipt } = await provider.sendTransaction(tx);
  await transaction.wait('byBlock', 120000);
  return { id, reverted: !!(receipt && receipt.reverted), receipt };
};
// What Kondor can do instead (seen on mainnet, 3 Dec 2026): it re-makes the header with its own mana limit, so the id
// changes and only the owner's signature comes back. The owner panel then saves "<what>-tx-signed.json" (not sent) and
// the owner runs deploy.js send on it. This writes that file the way the page does.
module.exports.kondorRemakes = async function kondorRemakes(owner, file, rcLimit) {
  const f = JSON.parse(fs.readFileSync(file, 'utf8'));
  const t = await Transaction.prepareTransaction({ header: { ...f.transaction.header, rc_limit: String(rcLimit) }, operations: JSON.parse(JSON.stringify(f.transaction.operations)) });
  t.signatures = [];
  await owner.signTransaction(t);
  const out = file.replace(/\.json$/, '-signed.json');
  fs.writeFileSync(out, JSON.stringify({ ...f, signed_by_owner: new Date().toISOString(), transaction: JSON.parse(JSON.stringify(t)) }));
  return { out, id: t.id, oldId: f.transaction.id };
};
