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
