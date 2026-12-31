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

  const pause = (ms) => new Promise((done) => setTimeout(done, ms));
  function within(ms, promise) {
    let timer;
    const late = new Promise((_, no) => { timer = setTimeout(() => no(new Error('no answer in time')), Math.max(ms, 0)); });
    return Promise.race([promise, late]).finally(() => clearTimeout(timer));
  }

  /**
   * Waits for the block of a sent transaction, then reads that block's own receipt. koilib's wait() only says which
   * block holds it: the block can still have reverted it (for example out of Mana), so nothing moved.
   * Returns { state: 'kept' }, { state: 'reverted', logs } or { state: 'unknown' } (sent, but nobody could say).
   * Only 'kept' may ever be shown as done. Never throws.
   * One node's word is not enough for 'kept' (as js/code-pin.js AB-116): every node the page knows is asked by itself, and
   * when two disagree the answer is 'unknown'. A node that is down, slow or a block behind has no say.
   */
  const OTHERS_MS = 5000; // how long the first answer waits for the other nodes
  function eachNode(provider) {
    const urls = [...new Set((Array.isArray(provider.rpcNodes) ? provider.rpcNodes : []).filter(Boolean))];
    if (urls.length < 2) return [provider];
    return urls.map((u) => { // (as js/code-pin.js oneNode; the page's own provider is not touched)
      const p = Object.create(provider);
      if (g.AFPRpc && g.AFPRpc.harden) return g.AFPRpc.harden(p, [u]);
      p.rpcNodes = [u]; p.currentNodeId = 0; p.onError = () => true; // plain koilib: throw, never move on
      return p;
    });
  }
  async function landed(provider, id, { waitMs = 60000, tries = 4, pauseMs = 1000, readMs = 20000 } = {}) {
    let height;
    try { height = Number((await within(waitMs + 5000, provider.wait(id, 'byBlock', waitMs))).blockNumber); } catch (e) { return { state: 'unknown' }; }
    const end = Date.now() + readMs;
    for (let i = 0; i < tries && Date.now() < end; i++) { // the node that answers may be a block behind
      if (i > 0) await pause(pauseMs);
      try {
        const read = async (p) => {
          const head = await p.getHeadInfo();
          const answer = await p.call('block_store.get_blocks_by_height', { head_block_id: head.head_topology.id, ancestor_start_height: height, num_blocks: 1, return_block: false, return_receipt: true });
          const item = answer && answer.block_items && answer.block_items[0];
          return ((item && item.receipt && item.receipt.transaction_receipts) || []).find(x => x && x.id === id) || null;
        };
        const said = [], left = end - Date.now();
        const all = eachNode(provider).map((p) => within(left, read(p)).then((r) => { if (r) said.push(r); return r; }));
        await Promise.any(all.map((x) => x.then((r) => { if (!r) throw new Error('not there yet'); }))).catch(() => {});
        await within(Math.min(OTHERS_MS, end - Date.now()), Promise.allSettled(all)).catch(() => {});
        const bad = said.find((r) => r.reverted === true);
        if (bad && said.some((r) => r.reverted !== true)) return { state: 'unknown' };
        if (bad) return { state: 'reverted', logs: Array.isArray(bad.logs) ? bad.logs.map(String) : [] };
        if (said.length) return { state: 'kept' };
      } catch (e) { /* try again */ }
    }
    return { state: 'unknown' };
  }

  /** The error to show for a reverted transaction: it was sent, it failed, and nothing moved. */
  function revertedError(logs) {
    const why = (Array.isArray(logs) ? logs : []).map(String).filter(Boolean).join('; ').slice(0, 300);
    const e = new Error(`The transaction failed on chain, so nothing changed. Only some mana was used, and it recharges.${why ? ` Reason: ${why}` : ''}`);
    e.revertedInBlock = true;
    return e;
  }

  g.AFPSignedCheck = { check, signCheckSend, landed, revertedError, REFUSE };
})(typeof window !== 'undefined' ? window : globalThis);
