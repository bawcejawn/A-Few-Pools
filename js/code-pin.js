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
// SHARELOCK_WASM_SHA256, ESCROW_WASM_SHA256), except a build that is not cleared for upload (js/prepared-upload.js NOT_CLEARED): that one is
// never listed here.
(function (g) {
  'use strict';
  const PINS = Object.freeze({
    contract: Object.freeze([ // the pool
      'a8cf1a548de1750484714fa2d55fe87eaf651f336c5766f2a7dbde0800638c7f', // v4, live on 17JXKT (read 2026-12-21, all three flags on)
      '42225548c29413c133120663e3281da04f4d2c5c216f3ff45d54c92e90294d33', // v5 (contracts/pool/build/release)
    ]),
    baskets: Object.freeze([
      '8931872a83f63bb9f8cef0e4562adbce85bc35357a1d733b861b5b6945edeb6a', // v2, live on 175Wqv (read 2026-12-21, all three flags on)
    ]),
    votes: Object.freeze([
      '129ef5a9cf7d9212b48e3443548718fb303ee8de580cfd948252060bbb659c2f', // live on 13MaPx (read 2026-12-21, all three flags on)
    ]),
    shareLock: Object.freeze([
      '6909c35315e0052f9d08ce0e635ee5eaea796013b19548fd0e51ee1b21ff00b1', // Share lock v2 (the retired v1 is never sent to)
    ]),
    // the upgradeable escrow (AB-262). js/escrow-page.js names the escrow it is about to send to.
    // Its address comes with its upload: ADDRESSES below and POOLS_CONFIG.escrowUpgradeable, in one pull request
    escrowUpgradeable: Object.freeze([
      '911fe25bca4ee81688f05eb1d098f33afd8c59b79d889b65aee1a113441d2773', // afp-escrow/1 (contracts/escrow/build/release)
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
  // AB-229: code of others that runs inside the signer's transaction and that its key holder can replace: the KOINDX token
  // and the KoinDX router. Read on both nodes on 2026-12-31. raw: the address as it stands inside an operation's bytes.
  // (KoinDX pairs: the KOIN/VHP one here, for the VHP page; js/swap.js checks the pairs of its routes with KOINDX_PAIR)
  const ROUTER = '17e1q6Fh5RgnuA8K7v4KvXXH4k9qHgsT5s', VHP_PAIR = '1NqLghiFRwkXZR7NBFHHiCJkF5gLHyJap1';
  // every KoinDX pair runs this code; the same as bot/src/code-check.js PAIR_CODE
  const KOINDX_PAIR = 'a3ca71ad5ca801080265aeec7842a1d51c1d220e6461c72a98344f49b8e5a532';
  const OUTSIDE = Object.freeze({
    '1DdERbxQte8XCwLQT8KVDyq1NJo5EGhpdg': Object.freeze({ name: 'the KOINDX token', code: '9959078247cb816a6aa318af6eedf951152697db8d40c38698d900566d9e30a2', raw: '008a7bb0a22835f7b6d8b57b31bdf77f1ac49ad2b462a0d43b' }),
    [ROUTER]: Object.freeze({ name: 'the KoinDX router', code: 'a835153f9259c73bc35cc4fd22027402fb2e3891d450f22d1719b4419c875fdf' }),
    [VHP_PAIR]: Object.freeze({ name: 'the KoinDX KOIN/VHP pool', code: KOINDX_PAIR }),
  });
  // the pool methods that call a pair's token contracts: add_liquidity, remove_liquidity, exit_liquidity, swap,
  // swap_exact_out, claim_owner_fees, claim_balance, create_pool. The others (pausing a token, moving shares) never do.
  const MOVES = new Set([117856717, 650612145, 4135314260, 3662136052, 1465001620, 2539712146, 1360663757, 3555924671]);
  // how often an address stands in an operation's arguments (base64url bytes): as bytes (our pool) or as text (the router)
  const bytes = (args) => { try { return atob(String(args || '').replace(/-/g, '+').replace(/_/g, '/')); } catch (e) { return ''; } };
  function mentions(args, id) {
    const s = bytes(args);
    const raw = OUTSIDE[id].raw.match(/../g).map((x) => String.fromCharCode(parseInt(x, 16))).join('');
    return s.split(raw).length + s.split(id).length - 2;
  }
  // the OUTSIDE contracts one operation runs: called itself, or as a token of a router swap or a pool operation. A token
  // named twice is one the caller holds back (hold_token): the pool does not call it, so leaving stays possible.
  function outside(c, role) {
    const id = String((c && c.contract_id) || '').trim();
    const vhp = () => { const s = bytes(c.args); return s.includes('\x04koin') && s.includes('\x03vhp'); }; // the router's names for them
    return Object.keys(OUTSIDE).filter((x) => id === x || (x === VHP_PAIR && id === ROUTER && vhp()) || (OUTSIDE[x].raw && (id === ROUTER ? mentions(c.args, x) > 0
      : role === 'contract' && MOVES.has(Number(c.entry_point)) && mentions(c.args, x) === 1)));
  }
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
      if (o && o.call_contract) for (const x of outside(o.call_contract, own[id])) if (!own[x]) seen.add(x);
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
  // KoinDX pairs named by js/swap.js when it builds a route: the router runs them, but its operation names only tokens. They
  // are read again on every later check of a router call, so also right after the wallet signed (its window can stay open).
  const PAIR_MS = 30 * 60e3, pairs = new Map(); // { pair: when it was named }
  const watchPairs = (ids) => { for (const id of ids || []) pairs.set(String(id), Date.now()); };
  async function checkWatched(provider, ops) {
    for (const [id, at] of pairs) if (Date.now() - at > PAIR_MS) pairs.delete(id);
    if (!pairs.size || !(ops || []).some((o) => o && o.call_contract && o.call_contract.contract_id === ROUTER)) return;
    await Promise.all([...pairs.keys()].map(async (id) => {
      const seen = (await readMetas(provider, id)).map((m) => hex(m.hash));
      if (!seen.length) throw new Error(`Could not read the code fingerprint of the KoinDX pool ${id} from the node, so this was not sent. Nothing was sent. Try again in a minute.`);
      if (seen.some((h) => h !== KOINDX_PAIR)) throw new Error(`The KoinDX pool ${id} on this route runs code this site has not checked. Nothing was sent. Do not trade through it until A Few Pools has checked it.`);
    }));
  }
  async function check(provider, ops, cfg = pageConfig(), pins = PINS, addresses = ADDRESSES) {
    const own = ownContracts(cfg, addresses);
    for (const id of called(ops, cfg, addresses)) {
      const role = own[id];
      if (!role) { // OUTSIDE: only its code is ours to know (its flags and address are not)
        const x = OUTSIDE[id], seen = await readMetas(provider, id);
        if (!seen.length) throw new Error(`Could not read the code fingerprint of ${x.name} (${id}) from the node, so this was not sent. Nothing was sent. Try again in a minute.`);
        const other = seen.map((m) => hex(m.hash)).find((h) => h !== x.code);
        if (other) throw new Error(`The code of ${x.name} (${id}) changed since this page was made: it now runs ${other.slice(0, 16)}…, which this site has not checked. Nothing was sent. Reload the page; if this stays, wait for A Few Pools to check the new code.${x.raw ? ' To take liquidity out meanwhile, use the emergency exit and hold KOINDX back.' : ''}`);
        continue;
      }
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
    await checkWatched(provider, ops);
    return true;
  }
  g.AFPCodePin = { PINS, ADDRESSES, OUTSIDE, KOINDX_PAIR, watchPairs, check, called, configured, everyNode, CHANGED };
})(typeof window !== 'undefined' ? window : globalThis);
