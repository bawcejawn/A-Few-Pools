// "Look up any token" on the Holders page: the pure parts (no network, no page), so they can be tested.
// js/holders.js reads the chain with these: it walks the token contract's own history newest first, notes every account
// the token's events touched, then asks the token for each account's balance. Read-only: nothing is signed or sent.
// Browser: window.AFPHoldersLive. Node (tests): module.exports.
(function (root) {
  const PAGE = 500;          // history entries per request (the node's limit)
  const STEP = 50000;        // entries read per "batch" before the page stops and offers to read further back
  // a Koinos address (base58, starts with 1)
  const isAddress = a => typeof a === 'string' && /^1[1-9A-HJ-NP-Za-km-z]{25,34}$/.test(a);
  // a token's symbol as written by its maker: anything can be in it, so keep it short and plain before showing it
  const cleanSymbol = s => String(s == null ? '' : s).replace(/[\u0000-\u001f\u007f-\u009f<>"'`&]/g, '').trim().slice(0, 16) || '?';
  // newest-first page starts for history entries [lo, hi): the request for start s reads s, s-1, … (at most PAGE)
  function pageStarts(hi, lo) {
    const out = [];
    for (let s = hi - 1; s >= lo; s -= PAGE) out.push({ seq: s, limit: Math.min(PAGE, s - lo + 1) });
    return out;
  }
  // every account a page of history entries touched for this token (the token itself left out)
  function touched(values, token) {
    const out = new Set();
    for (const v of values || []) {
      const evs = [...((v && v.trx && v.trx.receipt && v.trx.receipt.events) || []), ...((v && v.block && v.block.receipt && v.block.receipt.events) || [])];
      for (const e of evs) if (e && e.source === token) for (const a of e.impacted || []) if (a !== token && isAddress(a)) out.add(a);
    }
    return out;
  }
  // holder-list data in the same shape as the published stats files (holders-<token>.json), so the page shows both alike
  function build({ token, symbol, decimals, supply, balances, read, total, top = 2000 }) {
    const rows = Object.entries(balances || {}).map(([a, b]) => [a, BigInt(b)]).filter(([, b]) => b > 0n)
      .sort((x, y) => (y[1] > x[1] ? 1 : y[1] < x[1] ? -1 : 0));
    return {
      token, symbol, decimals, totalSupply: String(supply || 0), updated: new Date().toISOString(),
      holderCount: rows.length, heldTotal: rows.reduce((s, [, b]) => s + b, 0n).toString(),
      complete: read >= total, historyRead: read, historyTotal: total, activeSince: null, source: 'live',
      holders: rows.slice(0, top).map(([a, b]) => ({ a, b: b.toString() })),
    };
  }
  // A token that is not official and not in A Few Pools but reads like an official one ("KOIN", "vUSDT", "V H P"):
  // returns the real token it copies, or null. trusted = [{sym, id}]. Uses the swap box's look-alike rules if loaded.
  function copies(sym, id, trusted, look) {
    const f = look || (s => String(s || '').toLowerCase().replace(/[^a-z0-9]/g, ''));
    const k = f(sym); if (!k) return null;
    return (trusted || []).find(t => t && String(t.id) !== String(id) && f(t.sym) === k) || null;
  }
  // What kind of account a holder is, from the chain's contract meta (contract_meta_store.get_contract_meta result):
  // '' a plain wallet (no contract), 'w' a smart wallet (a contract that only guards its own account: authorize plus at
  // most two other methods, like the bot's Bot Guard), 'p' a liquidity pool (it swaps and has reserves), 'c' any other
  // contract (staking, locks, escrow, bridges…: it holds tokens for other people). The pie chart leaves out 'p' and 'c'.
  function accountKind(meta) {
    const m = meta && meta.meta;
    if (!m || typeof m !== 'object' || !Object.keys(m).length) return '';
    let names = [];
    try { names = Object.keys((JSON.parse(m.abi || '{}') || {}).methods || {}).map(n => String(n).toLowerCase()); } catch (e) { return 'c'; }
    if (names.includes('swap') && (names.includes('get_reserves') || names.includes('getreserves'))) return 'p';
    if (names.includes('authorize') && names.length <= 3) return 'w';
    return 'c';
  }
  // the Koinos token addresses on the official list, read from the text of js/official-tokens.js (the data job uses
  // this; the Ethereum part of that file is left out)
  function officialKoinosIds(text) {
    const t = String(text || ''), a = t.indexOf('koinos:'), b = t.indexOf('ethereum:');
    if (a < 0) return [];
    const part = t.slice(a, b > a ? b : undefined), out = [];
    for (const m of part.matchAll(/\{ sym: '[^']+', name: '[^']*', id: '([^']+)'/g)) if (isAddress(m[1]) && !out.includes(m[1])) out.push(m[1]);
    return out;
  }
  const KIND_TOP = 100;      // how many of the largest holders get their kind checked
  const api = { PAGE, STEP, KIND_TOP, isAddress, cleanSymbol, pageStarts, touched, build, copies, accountKind, officialKoinosIds };
  if (typeof module !== 'undefined' && module.exports) module.exports = api; else root.AFPHoldersLive = api;
})(typeof window !== 'undefined' ? window : globalThis);
