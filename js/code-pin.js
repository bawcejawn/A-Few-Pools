// Code pin for the site's own contracts (audit AB-116). Plain browser script: window.AFPCodePin.
//
// A contract upload changes what a visitor's signature does, at once (Baskets and Votes live code has no upgrade delay,
// and the pool's upload clears the announcement the upgrade notice reads). So right before the site sends a transaction
// (after the wallet signed it, before it goes to the node) it reads the code fingerprint of every own contract the
// transaction calls (get_contract_metadata) and compares it with the builds below. Unknown code, or a fingerprint that
// can not be read, stops the send: "contract code changed". Nothing is sent.
// This blocks every send into unknown code, exits and pauses too, on purpose: code nobody checked can use the
// signer's authority (a token checks the transaction's signatures), so even a "safe" call into it is not safe. The
// owner can still act from Kondor or contracts/*/deploy.js; the fix for a new build is a pull request adding its pin.
//
// Each list holds the live build and, during a migration, the one reviewed build that replaces it. When a new build is
// uploaded, a pull request adds its fingerprint here (and later drops the old one). A test keeps the new builds the
// same as the pins on the Owner page (js/pools.js POOL_WASM_SHA256, BASKETS_WASM_SHA256, VOTES_WASM_SHA256,
// SHARELOCK_WASM_SHA256, ESCROW_WASM_SHA256).
(function (g) {
  'use strict';
  const PINS = Object.freeze({
    contract: Object.freeze([ // the pool
      'a8cf1a548de1750484714fa2d55fe87eaf651f336c5766f2a7dbde0800638c7f', // v4, live on 17JXKT (read 2026-12-19)
      '2ae999c5333fc3262d08d8bb7d0b2d3bd60db9732859f6ac8c8697018a9ab86b', // v5 (contracts/pool/build/release)
    ]),
    baskets: Object.freeze([
      '8931872a83f63bb9f8cef0e4562adbce85bc35357a1d733b861b5b6945edeb6a', // v2, live on 175Wqv
      '461d208720091db25f825c86ec65f61104247b9289f29de4edc96c29faf659b6', // v3
    ]),
    votes: Object.freeze([
      '129ef5a9cf7d9212b48e3443548718fb303ee8de580cfd948252060bbb659c2f', // live on 13MaPx (read 2026-12-19)
      'a354cf6ffa237bd82264492527168669ff984195f6815ba8c1a609433a11250e', // the Votes fix (24 h upgrade wait)
    ]),
    shareLock: Object.freeze([
      '6909c35315e0052f9d08ce0e635ee5eaea796013b19548fd0e51ee1b21ff00b1', // Share lock v2 (the retired v1 is never sent to)
    ]),
    // the upgradeable escrow (AB-262). js/escrow-page.js names the escrow it is about to send to; not in POOLS_CONFIG
    escrowUpgradeable: Object.freeze([
      '18588e866d5c564730281571954f506c08a45e3545b578d80cbc9a43850f048f', // afp-escrow/1 (contracts/escrow/build/release)
    ]),
  });
  const CHANGED = 'The contract code changed since this page was made';
  const hex = (h) => String(h || '').replace(/^0x/i, '').toLowerCase().replace(/^1220(?=[0-9a-f]{64}$)/, '');
  // the own contracts this config names: { address: role }
  function ownContracts(cfg) {
    const out = {};
    for (const role of Object.keys(PINS)) if (cfg && typeof cfg[role] === 'string' && cfg[role].trim()) out[cfg[role].trim()] = role;
    return out;
  }
  // the own contracts a transaction's operations call (or upload over): [address]
  function called(ops, cfg) {
    const own = ownContracts(cfg), seen = new Set();
    for (const o of ops || []) {
      const id = String((o && o.call_contract && o.call_contract.contract_id) || (o && o.upload_contract && o.upload_contract.contract_id) || '').trim();
      if (own[id]) seen.add(id);
    }
    return [...seen];
  }
  /**
   * Throws unless every own contract the operations call runs pinned code. provider: koilib Provider (reads only).
   * cfg: the page's config (window.POOLS_CONFIG: its contract, baskets, votes, shareLock addresses). pins: for tests.
   */
  const pageConfig = () => Object.assign({}, g.POOLS_CONFIG, g.POOLS_CONFIG_OVERRIDE || {}); // as js/pools.js reads it
  async function check(provider, ops, cfg = pageConfig(), pins = PINS) {
    const own = ownContracts(cfg);
    for (const id of called(ops, cfg)) {
      let live = '';
      try { const r = await provider.invokeGetContractMetadata(id); live = hex(r && r.value && r.value.hash); } catch (e) { live = ''; }
      if (!/^[0-9a-f]{64}$/.test(live)) throw new Error(`Could not read the code fingerprint of ${id} from the node, so this was not sent. Nothing was sent. Try again in a minute.`);
      if (!(pins[own[id]] || []).includes(live)) throw new Error(`${CHANGED}: ${id} now runs code ${live.slice(0, 16)}…, which this site has not checked. Nothing was sent. Reload the page; if this stays, wait for A Few Pools to confirm the new code.`);
    }
    return true;
  }
  g.AFPCodePin = { PINS, check, called, CHANGED };
})(typeof window !== 'undefined' ? window : globalThis);
