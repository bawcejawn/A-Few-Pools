// Code pin for the site's own contracts (audit AB-116). Plain browser script: window.AFPCodePin.
//
// A contract upload changes what a visitor's signature does, at once (Baskets and Votes live code has no upgrade delay,
// and the pool's upload clears the announcement the upgrade notice reads). So right before the site sends a transaction
// (after the wallet signed it, before it goes to the node) it reads the code fingerprint of every own contract the
// transaction calls (get_contract_metadata) and compares it with the builds below. Unknown code, or a fingerprint that
// can not be read, stops the send: "contract code changed". Nothing is sent.
// AB-201: the pinned bytes are not enough. An upload also sets three permission flags; with one off, the contract key alone
// could act for the contract, so all three must be on. A contract that calls another own contract while the signer's
// transaction runs (the Share lock calls the pool) has that contract checked too. And each role is bound to the reviewed
// address below: pinned code at any other address (a changed js/pools-config.js) is refused.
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
      'a8cf1a548de1750484714fa2d55fe87eaf651f336c5766f2a7dbde0800638c7f', // v4, live on 17JXKT (read 2026-12-21, all three flags on)
      '42225548c29413c133120663e3281da04f4d2c5c216f3ff45d54c92e90294d33', // v5 (contracts/pool/build/release)
    ]),
    baskets: Object.freeze([
      '8931872a83f63bb9f8cef0e4562adbce85bc35357a1d733b861b5b6945edeb6a', // v2, live on 175Wqv (read 2026-12-21, all three flags on)
      '461d208720091db25f825c86ec65f61104247b9289f29de4edc96c29faf659b6', // v3
    ]),
    votes: Object.freeze([
      '129ef5a9cf7d9212b48e3443548718fb303ee8de580cfd948252060bbb659c2f', // live on 13MaPx (read 2026-12-21, all three flags on)
      '8af19e6844b91bb96f3c9a4b92b371c085fdf3d9e950238c4e44e05201237a4e', // the Votes fix (24 h upgrade wait, AB-200 fixed rules)
    ]),
    shareLock: Object.freeze([
      '6909c35315e0052f9d08ce0e635ee5eaea796013b19548fd0e51ee1b21ff00b1', // Share lock v2 (the retired v1 is never sent to)
    ]),
    // the upgradeable escrow (AB-262). js/escrow-page.js names the escrow it is about to send to.
    // Its address comes with its upload: ADDRESSES below and POOLS_CONFIG.escrowUpgradeable, in one pull request
    escrowUpgradeable: Object.freeze([
      'a845ef917135bfa4c52c706b09de534bd5677c04271c04c796e894c263844148', // afp-escrow/1 (contracts/escrow/build/release)
    ]),
  });
  // The reviewed address(es) of each role (AB-201). A new contract address goes live only by adding it here, in a reviewed
  // pull request. Share lock v2 and the upgradeable escrow are not uploaded yet, so nothing may be sent to them.
  const ADDRESSES = Object.freeze({
    contract: Object.freeze(['17JXKTCKbhAemkUnU7414frEXBj2X6DebR']),
    baskets: Object.freeze(['175Wqv9SybhhC4j27wRYqFGRHmQ3k153Ch']),
    votes: Object.freeze(['13MaPxYJYkmbjthL9X9JCmXfjS5Gi1yr24']),
    shareLock: Object.freeze([]),
    escrowUpgradeable: Object.freeze([]),
  });
  // own contracts that a role's code calls inside the signer's transaction (contracts/sharelock: get_shares, transfer_shares)
  const CALLS = Object.freeze({ shareLock: Object.freeze(['contract']) });
  const FLAGS = ['authorizes_call_contract', 'authorizes_transaction_application', 'authorizes_upload_contract'];
  const CHANGED = 'The contract code changed since this page was made';
  const hex = (h) => String(h || '').replace(/^0x/i, '').toLowerCase().replace(/^1220(?=[0-9a-f]{64}$)/, '');
  // a complete Koinos address (anything shorter can't exist on the chain; the tests use such names)
  const isAddress = (a) => /^1[1-9A-HJ-NP-Za-km-z]{24,34}$/.test(a);
  // the addresses a config names for a role: a plain string, or a list { mainnet: [{ address }] } (escrowUpgradeable)
  function configured(cfg, role) {
    const v = cfg && cfg[role];
    const list = typeof v === 'string' ? [v] : v && Array.isArray(v.mainnet) ? v.mainnet.map((x) => x && x.address) : [];
    return list.filter((a) => typeof a === 'string' && a.trim()).map((a) => a.trim());
  }
  // the site's own contracts: { address: role }. The reviewed addresses always count, whatever the config says.
  function ownContracts(cfg, addresses = ADDRESSES) {
    const out = Object.create(null);
    for (const role of Object.keys(PINS)) for (const a of [...(addresses[role] || []), ...configured(cfg, role)]) if (!out[a]) out[a] = role;
    return out;
  }
  // the own contracts a transaction's operations call (or upload over), and the ones those call in turn: [address]
  function called(ops, cfg = pageConfig(), addresses = ADDRESSES) {
    const own = ownContracts(cfg, addresses), seen = new Set();
    const add = (id) => {
      if (seen.has(id)) return;
      seen.add(id);
      for (const role of CALLS[own[id]] || []) {
        const next = configured(cfg, role);
        if (!next.length) throw new Error(`This page does not know the ${role === 'contract' ? 'pool' : role} contract that ${id} calls, so this was not sent. Nothing was sent. Reload the page.`);
        next.forEach(add);
      }
    };
    for (const o of ops || []) {
      const id = String((o && o.call_contract && o.call_contract.contract_id) || (o && o.upload_contract && o.upload_contract.contract_id) || '').trim();
      if (own[id]) add(id);
    }
    return [...seen];
  }
  // AB-116: one node's word is not enough. Every node the page knows is asked by itself, so a node that lies is
  // contradicted by any other node that answers. A node that is down or answers nothing is left out: else one broken node
  // would lock everybody out, exits too. Known limits: while only one node answers, its word is all there is; and a node
  // that reports code we don't know stops every send until it is right again.
  const NODE_MS = 10000;
  function oneNode(provider, url) {
    const p = Object.create(provider); // the page's own provider (its node list and its place in it) is not touched
    if (g.AFPRpc && g.AFPRpc.harden) return g.AFPRpc.harden(p, [url]);
    p.rpcNodes = [url]; p.currentNodeId = 0; p.onError = () => true; // plain koilib: throw, never move on
    return p;
  }
  /** read(provider of one node) for every node: the answers (null, an error or 10 seconds without one = no answer). */
  async function everyNode(provider, read) {
    const urls = [...new Set((Array.isArray(provider.rpcNodes) ? provider.rpcNodes : []).filter(Boolean))];
    const ask = async (p) => {
      let timer;
      try { return await Promise.race([read(p), new Promise((_, no) => { timer = setTimeout(() => no(new Error('no answer in time')), NODE_MS); })]); }
      catch (e) { return null; } finally { clearTimeout(timer); }
    };
    return (await Promise.all((urls.length > 1 ? urls.map((u) => oneNode(provider, u)) : [provider]).map(ask))).filter(Boolean);
  }
  const readMetas = (provider, id) => everyNode(provider, async (p) => {
    const r = await p.invokeGetContractMetadata(id), meta = r && r.value;
    return meta && /^[0-9a-f]{64}$/.test(hex(meta.hash)) ? meta : null;
  });
  /**
   * Throws unless every own contract the operations reach is at its reviewed address and runs pinned code with all three
   * permission flags on, on every node that answers (at least one must). provider: koilib Provider (reads only). cfg: the
   * page's config (window.POOLS_CONFIG). pins, addresses: for tests.
   */
  const pageConfig = () => Object.assign({}, g.POOLS_CONFIG, g.POOLS_CONFIG_OVERRIDE || {}); // as js/pools.js reads it
  async function check(provider, ops, cfg = pageConfig(), pins = PINS, addresses = ADDRESSES) {
    const own = ownContracts(cfg, addresses);
    for (const id of called(ops, cfg, addresses)) {
      const role = own[id];
      // one role's config line naming another role's contract (it would be checked as that other contract, and pass)
      for (const r of Object.keys(PINS)) if (r !== role && configured(cfg, r).includes(id)) throw new Error(`This page mixes up two of its contracts (${id}). Nothing was sent. Reload the page; if this stays, wait for A Few Pools to confirm it.`);
      if (isAddress(id) && !(addresses[role] || []).includes(id)) throw new Error(`${id} is not the address A Few Pools has checked for this contract. Nothing was sent. Reload the page; if this stays, wait for A Few Pools to confirm it.`);
      const metas = await readMetas(provider, id);
      if (!metas.length) throw new Error(`Could not read the code fingerprint of ${id} from the node, so this was not sent. Nothing was sent. Try again in a minute.`);
      for (const meta of metas) {
        const live = hex(meta.hash);
        if (!(pins[role] || []).includes(live)) throw new Error(`${CHANGED}: ${id} now runs code ${live.slice(0, 16)}…, which this site has not checked. Nothing was sent. Reload the page; if this stays, wait for A Few Pools to confirm the new code.`);
        const off = FLAGS.filter((f) => meta[f] !== true);
        if (off.length) throw new Error(`${CHANGED}: ${id} was uploaded with a permission flag off (${off.join(', ')}). Nothing was sent. Wait for A Few Pools to confirm the contract.`);
      }
    }
    return true;
  }
  g.AFPCodePin = { PINS, ADDRESSES, check, called, configured, everyNode, CHANGED };
})(typeof window !== 'undefined' ? window : globalThis);
