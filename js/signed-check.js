// Checks what a wallet signed before it is sent (audit AB-073). Plain browser script: window.AFPSignedCheck.
//
// The site builds a transaction, the person reviews it, the wallet (Kondor or a WalletConnect phone wallet) signs it.
// A broken or hostile wallet could sign something else: other operations, another payer, another chain. So the
// wallet only SIGNS (no broadcast); this checks the signed transaction against the one the site built, and only then
// does the site send it. Same rule as Koinos Tools signedAsBuilt (kt/tools/escrow/src/escrow.js):
//  - chain id, nonce, payer and payee must be the ones built;
//  - the wallet may set its own Mana limit (Kondor does), above 0 and at most the Mana the payer has;
//  - the signed id must be the id of OUR operations with that header (wallets re-encode operations their own way,
//    so the id is what counts: it is what the signature covers), and its operation_merkle_root must match;
//  - what is sent is the header and id rebuilt here, our own operations and the wallet's signatures.
// Anything else stops with "Nothing was sent".
(function (g) {
  'use strict';
  const REFUSE = 'The wallet signed something other than what you reviewed, so it was not sent';
  const refuse = (why) => { throw new Error(`${REFUSE} (${why}). Nothing was sent.`); };
  const clone = (x) => JSON.parse(JSON.stringify(x));
  // base64 written any way (url-safe or not, padded or not) -> one form
  const b64 = (s) => String(s || '').replace(/-/g, '+').replace(/_/g, '/').replace(/=+$/, '');
  const same = (a, b) => String(a ?? '') === String(b ?? '');

  /**
   * built: the transaction the site prepared (Transaction.prepareTransaction). signed: what the wallet returned.
   * rcAvailable: the payer's Mana read before signing (a number or string of base units). Returns the transaction to
   * send (the header rebuilt here from the wallet's header fields, our operations, the wallet's signatures). Throws when it is not what was built.
   */
  async function check(built, signed, rcAvailable, prepare = (tx) => g.Transaction.prepareTransaction(tx)) {
    if (!built || !built.header || !Array.isArray(built.operations)) refuse('the site lost the transaction it built');
    if (!signed || typeof signed !== 'object' || !signed.header) refuse('the wallet gave nothing back');
    if (!Array.isArray(signed.signatures) || !signed.signatures.length) refuse('the wallet did not sign');
    const want = built.header;
    const h = signed.header;
    if (!same(b64(h.chain_id), b64(want.chain_id))) refuse('another chain');
    if (!same(b64(h.nonce), b64(want.nonce))) refuse('another nonce');
    if (!same(h.payer, want.payer)) refuse('another payer');
    if (!same(h.payee || '', want.payee || '')) refuse('another payee');
    if (!same(h.rc_limit, want.rc_limit)) {
      const rc = String(h.rc_limit ?? '');
      if (!/^\d+$/.test(rc) || BigInt(rc) <= 0n || BigInt(rc) > BigInt(rcAvailable)) refuse('a Mana limit above what the account has');
    }
    let rebuilt;
    try {
      rebuilt = await prepare({
        header: { chain_id: h.chain_id, rc_limit: h.rc_limit, nonce: h.nonce, payer: h.payer, ...(h.payee ? { payee: h.payee } : {}) },
        operations: clone(built.operations),
      });
    } catch (e) {
      refuse('the operations were changed');
    }
    if (!signed.id || !rebuilt || rebuilt.id !== signed.id) refuse('the operations were changed');
    if (b64(rebuilt.header.operation_merkle_root) !== b64(h.operation_merkle_root)) refuse('the operations were changed');
    // what is sent: the header and id rebuilt here (never the wallet's own objects, which could carry extra fields),
    // our own operations, and the wallet's signatures (as prepared-upload.js does)
    if (!signed.signatures.every((x) => typeof x === 'string' && x)) refuse('the signature is not readable');
    return { id: rebuilt.id, header: clone(rebuilt.header), operations: clone(built.operations), signatures: [...signed.signatures] };
  }

  /**
   * Signs with the wallet (no broadcast), checks, then sends through the site's own node.
   * Returns { transaction, receipt } like signer.sendTransaction(tx, { broadcast: true }) did.
   */
  async function signCheckSend({ signer, provider, tx, rcAvailable, abis }) {
    const built = clone(tx);
    let signed;
    try { signed = await signer.signTransaction(clone(tx), abis); }
    catch (e) {
      // some wallets can't take the ABIs (a structured-clone error): sign without them, as before
      if (abis && /clone|serializ/i.test(String(e))) signed = await signer.signTransaction(clone(tx));
      else throw e;
    }
    // some phone wallets answer { transaction } rather than the transaction itself
    if (signed && !signed.header && signed.transaction && typeof signed.transaction === 'object') signed = signed.transaction;
    // Mana recharges while the person reviews: allow the wallet's limit up to the larger of the two readings
    let rc; try { rc = BigInt(String(rcAvailable)); } catch (e) { refuse('the account\'s Mana could not be read'); }
    try {
      const now = provider.getAccountRc && built.header && built.header.payer ? BigInt(await provider.getAccountRc(built.header.payer)) : 0n;
      if (now > rc) rc = now;
    } catch (e) { /* keep the first reading */ }
    const checked = await check(built, signed, rc.toString());
    // AB-116: the code of the site's own contracts is read again right before sending (js/code-pin.js).
    // AB-218: without that check nothing is sent, so a page that forgot to load it fails closed
    if (!g.AFPCodePin || typeof g.AFPCodePin.check !== 'function') throw new Error('The code check did not load. Refresh the page. Nothing was sent.');
    await g.AFPCodePin.check(provider, checked.operations);
    const res = await provider.sendTransaction(checked, true);
    return { transaction: checked, receipt: res && res.receipt };
  }

  g.AFPSignedCheck = { check, signCheckSend, REFUSE };
})(typeof window !== 'undefined' ? window : globalThis);
