// Pools page: swap, add/remove liquidity, and (for the owner) create pools and claim fees.
// Security model: the page never sees your key. Each transaction is shown to you, then signed in Kondor.
// Every trade carries an on-chain minimum (min_out / min_shares / min_a+min_b), so it cancels rather than fill worse.
(() => {
  const $ = id => document.getElementById(id);
  // The pool contract and the nodes come ONLY from pools-config.js, never from the address bar: a link must not be
  // able to choose where a user's tokens go. (POOLS_CONFIG_OVERRIDE is set only by the automated page test.)
  const CFG = Object.assign({}, window.POOLS_CONFIG, window.POOLS_CONFIG_OVERRIDE || {});
  CFG.tokens = CFG.tokens.slice(); CFG.pairs = CFG.pairs.slice();
  const CONTRACT = (CFG.contract || '').trim();

  // a second public node: when one is slow, down or limits requests, reads move to the next (js/rpc-failover.js:
  // 8 seconds per request, back to the first node after a minute, a transaction is never sent twice)
  const NODES = [...new Set([CFG.rpc, ...(CFG.rpcBackups || ['https://api.koinos.io', 'https://api.koinosblocks.com'])])];
  const provider = new Provider(NODES);
  if (window.AFPRpc) window.AFPRpc.harden(provider, NODES);
  const T = {}; for (const t of CFG.tokens) T[t.sym] = t;
  // The site's own tokens: the official list and the tokens in js/pools-config.js. Tokens found later in pools the
  // owner created (launched pairs, js/pool-discovery.js) are added to CFG.tokens but are NOT site tokens (AB-071).
  // (the automated page test's override counts as the config, as everywhere else on this page)
  const configTokens = () => ((window.POOLS_CONFIG_OVERRIDE && window.POOLS_CONFIG_OVERRIDE.tokens) || (window.POOLS_CONFIG || {}).tokens || []);
  const siteIds = () => new Set([...((window.OFFICIAL_TOKENS || {}).koinos || []).map(t => t.id), ...configTokens().map(t => t.id)]);
  const isLaunchPair = p => !!p && ![p.A, p.B].every(sym => T[sym] && siteIds().has(T[sym].id));
  // a launched pool not launched properly: its site-token side is worth less than half the Launch page's minimum
  // (AFPLaunch.openFloor: a proper launch may drop that far with its price), so someone put liquidity in from outside the site to skip the minimum and the lock (AB-071: the old
  // "less than 1 whole token" rule let a 2 KOIN seed through). A KOIN side counts in KOIN; another site token counts at
  // its chain-read KOIN price, and with no price the pool stays guarded (fail closed: the Launch page has no price
  // either, so no proper launch could have been made with it).
  const ownerOpened = p => !!(window.AFPLaunch && T[p.A] && T[p.B] && ((window.AFPLaunch.ownersPool && window.AFPLaunch.ownersPool(p.fee)) || window.AFPLaunch.openedByOwner(T[p.A].id, T[p.B].id))); // not marked as a launch for someone else, or on Carl's list
  // KOIN worth of a pool's site-token side (null: no site-token side, 0: no chain price). Not capped by CHAIN_DEPTH like
  // isDust: a pool that grew past the depth of its pricing pool would look less locked than it is.
  const baseWorth = p => {
    const ids = siteIds(), side = T[p.A] && ids.has(T[p.A].id) ? ['A', p.ra] : T[p.B] && ids.has(T[p.B].id) ? ['B', p.rb] : null;
    if (!side) return null;
    const sym = p[side[0]], dec = Number(T[sym].dec || 0), whole = Number(BigInt(side[1] || 0)) / 10 ** dec;
    const kp = T[sym].id === (T.KOIN || {}).id ? 1 : (typeof CHAIN_KOIN !== 'undefined' && CHAIN_KOIN[sym] > 0 ? CHAIN_KOIN[sym] : 0);
    return kp > 0 ? whole * kp : 0;
  };
  // AB-220: a site token other than KOIN counts for at most the KOIN in the pool that priced it (CHAIN_DEPTH), as on the
  // Launch page (js/launch.js koinWorth): a thin pool pushed up by the launcher can't make a small deposit reach the minimum.
  const isDust = p => {
    if (!p) return false;
    if (ownerOpened(p)) return BigInt(p.total || 0) === 0n; // the owner's own pools have no minimum
    const ids = siteIds(), side = T[p.A] && ids.has(T[p.A].id) ? ['A', p.ra] : T[p.B] && ids.has(T[p.B].id) ? ['B', p.rb] : null;
    if (!side) return BigInt(p.total || 0) === 0n;
    const sym = p[side[0]], dec = Number(T[sym].dec || 0), whole = Number(BigInt(side[1] || 0)) / 10 ** dec;
    const min = window.AFPLaunch ? window.AFPLaunch.openFloor() : 5000;
    const kp = T[sym].id === (T.KOIN || {}).id ? 1 : (typeof CHAIN_KOIN !== 'undefined' && CHAIN_KOIN[sym] > 0 ? CHAIN_KOIN[sym] : 0);
    return !(kp > 0) || Math.min(whole * kp, typeof CHAIN_DEPTH !== 'undefined' ? CHAIN_DEPTH[sym] || 0 : Infinity) < min;
  };
  // AB-117: the lock rule lives only on the site (the pool contract has none), so a launch pool
  // counts as launched only when the Share lock's ISSUED locks for that pair meet the rule, or the owner opened it
  // (js/launch-rules.js ownersPool, OWNER_OPENED). Until then it stays guarded like dust: no deposits from the Pools page, no swaps
  // routed through it, and the list shows "Not locked". LOCKS = every lock of the open Share lock (get_locks), or null
  // when the lock contract is closed (retired) or could not be read: then no launch pool counts as locked
  // (fail closed).
  let LOCKS = null, LOCKS_AT = 0;
  // AB-214: every lock id up to the contract's next_id is read, however many there are (a fixed limit let anyone hide
  // later launch locks behind thousands of 1-share locks). A full page of 50 never needs reading again: a lock's pair,
  // shares and start are fixed, and it can't be withdrawn before its end or end earlier (an extended lock only counts
  // for more, after a page reload). So after the first load only the newest pages are read. A page is kept for good only
  // when it was at least two pages behind the newest lock as it was read (a block replaced at the tip can't leave a lock
  // that never happened in the list). A read that fails part way keeps the pages it has and goes on from there next time;
  // until then those later locks don't count (fail closed).
  const LOCK_PAGES = new Map(), LOCK_PAGE = 50, LOCK_READS = 6; // page start -> { got, final }; reads at the same time
  let LOCKS_BUSY = null; // the read going on now: the 20-second refresh joins it instead of starting another
  const loadLocks = () => LOCKS_BUSY || (LOCKS_BUSY = readLocks().finally(() => { LOCKS_BUSY = null; }));
  const lockContract = () => { const f = window.AFPLaunchPage && window.AFPLaunchPage.openShareLock; return f && CFG.shareLock ? f(CFG.shareLock) : ''; };
  async function readLocks() {
    const id = lockContract();
    if (!id || !window.SHARELOCK_ABI || !CONTRACT) { LOCKS = null; return; }
    if (LOCKS && Date.now() - LOCKS_AT < 300000) return; // every 5 minutes is plenty
    if (LOCKS && Date.now() - LOCKS_AT > 900000) LOCKS = null; // a list that could not be read again for 15 minutes is dropped (fail closed)
    const c = new Contract({ id, abi: window.SHARELOCK_ABI, provider });
    const st = (await c.functions.get_settings({})).result || {};
    if (st.pool !== CONTRACT) { LOCKS = null; console.warn('Share lock holds shares of another pool contract: locks not counted'); return; }
    const next = Number(st.next_id || 1);
    const page = async start => {
      const got = ((await c.functions.get_locks({ start: String(start), limit: 50 })).result || {}).locks || [];
      if (got.length < Math.min(LOCK_PAGE, next - start)) throw new Error('the Share lock list came back short');
      LOCK_PAGES.set(start, { got, final: start + 2 * LOCK_PAGE < next });
    };
    for (let start = 1; start < next; start += LOCK_PAGE * LOCK_READS) {
      const todo = [];
      for (let i = 0; i < LOCK_READS; i++) {
        const at = start + i * LOCK_PAGE;
        if (at < next && !(LOCK_PAGES.get(at) || {}).final) todo.push(page(at));
      }
      await Promise.all(todo);
    }
    LOCKS = Object.freeze([...LOCK_PAGES].filter(([start]) => start < next).flatMap(([, x]) => x.got)); LOCKS_AT = Date.now();
  }
  // -> null when the pool needs no lock check, else AFPLaunch.lockCoverage's answer
  const lockState = p => {
    const L = window.AFPLaunch;
    if (!p || !isLaunchPair(p) || isDust(p)) return null;
    // fail closed: without the rules file, or with no site-token side to value, a launch pool is not counted as locked
    if (!L || !L.lockCoverage) return { covered: false, lockedWorth: 0, pct: 0, any: false, until: null, reason: 'The launch rules could not be loaded.' };
    const w = baseWorth(p) ?? (ownerOpened(p) ? 0 : null); // an own pool needs no worth
    if (w === null) return { covered: false, lockedWorth: 0, pct: 0, any: false, until: null, reason: 'Neither token is an official one, so its worth can not be counted.' };
    return L.lockCoverage({ worth: w, total: p.total, locks: LOCKS ? L.pairLocks(LOCKS, T[p.A].id, T[p.B].id) : [], ownerOpened: ownerOpened(p), now: Date.now() }, L.SETTINGS);
  };
  // the warning a swap that buys token `id` through our pool of tokens `pair` shows ('' = none)
  const lockWarn = (pair, id) => {
    const p = POOLS.find(x => T[x.A] && T[x.B] && pair.includes(T[x.A].id) && pair.includes(T[x.B].id));
    if (!p || siteIds().has(id) || !isLaunchPair(p) || !window.AFPLaunch) return '';
    // an own pool may have been filled by strangers, so its buyers are told what is not locked. Not for the pools on Carl's
    // list: A Few Pools filled those itself
    const c = lockState(p), listed = window.AFPLaunch.openedByOwner(T[p.A].id, T[p.B].id);
    return window.AFPLaunch.lockWarning((byId(id) || {}).sym || 'token', c && !listed ? { ...c, ownerOpened: false } : c);
  };
  const notLocked = p => { const c = lockState(p); return !!c && !c.covered; };
  // a launch pool not (yet) properly launched: dust or not locked. The Pools page refuses deposits into it (except from
  // A Few Pools' own wallets), and swaps never route through it (js/swap.js).
  const guardedLaunch = p => !!p && isLaunchPair(p) && (isDust(p) || notLocked(p));
  const bySym = s => T[s], byId = id => CFG.tokens.find(t => t.id === id);
  const token = sym => new Contract({ id: T[sym].id, abi: TOKEN_ABI, provider });
  const pool = CONTRACT ? new Contract({ id: CONTRACT, abi: POOL_ABI, provider }) : null;
  const PERIPHERY = '17e1q6Fh5RgnuA8K7v4KvXXH4k9qHgsT5s'; // KoinDX router
  const periphery = new Contract({ id: PERIPHERY, abi: PERIPHERY_ABI, provider });
  const plainAbis = JSON.parse(JSON.stringify(Object.assign({ [CONTRACT || 'none']: POOL_ABI, '17e1q6Fh5RgnuA8K7v4KvXXH4k9qHgsT5s': PERIPHERY_ABI }, ...CFG.tokens.map(t => ({ [t.id]: TOKEN_ABI })))));
  if (CFG.baskets && window.BASKETS_ABI) plainAbis[CFG.baskets] = JSON.parse(JSON.stringify(window.BASKETS_ABI)); // so the wallet can show Baskets calls
  if (CFG.votes && window.VOTES_ABI) plainAbis[CFG.votes] = JSON.parse(JSON.stringify(window.VOTES_ABI)); // and Roadmap votes
  if (CFG.shareLock && window.SHARELOCK_ABI) plainAbis[CFG.shareLock] = JSON.parse(JSON.stringify(window.SHARELOCK_ABI)); // and the liquidity lock

  const W = { address: null, bal: {}, mana: 0, busy: false };
  let POOLS = [], OWNER = null, KOIN_USD = 0;
  // token ids of the bridged tokens (js/koinprice.js; the same ids as js/pools-config.js)
  const KP_IDS = window.KoinPrice || { VUSDT: '12VoHz41a4HtfiyhTWbg9RXqGMRbYk6pXh', VUSDC: '1N8iYrYEJdCVK1rhbqv3qZUzHcpoeKmFnj', VETH: '1Tf1QKv3gVYLjq34yURSHw5ErTYbFjqTG' };
  const SEEN = {}; // pools seen at least once, by sorted pair

  // ---------- helpers ----------
  const fmt = (x, d = 4) => (+x).toLocaleString(undefined, { maximumFractionDigits: d, minimumFractionDigits: Math.min(2, d) });
  const usd = x => x ? '$' + (+x).toLocaleString(undefined, { maximumFractionDigits: x < 10 ? 2 : 0, minimumFractionDigits: x < 10 ? 2 : 0 }) : '—';
  // KOIN kept unspent by every KOIN Max button: KOIN used as mana can't move until it refills, and one transaction
  // may use up to 5 KOIN of mana (the site's normal limit; a swap measured on mainnet used ~2.8-3.5)
  const MANA_KEEP = 5;
  const toRaw = (x, dec = 8) => { const s = String(x).trim(); if (!/^\d*\.?\d*$/.test(s) || s === '' || s === '.') return 0n; const [i, f = ''] = s.split('.'); return BigInt(i || '0') * 10n ** BigInt(dec) + BigInt((f + '0'.repeat(dec)).slice(0, dec) || '0'); };
  const fromRaw = (x, dec = 8) => Number(x) / 10 ** dec;
  // exact text for an input box (never "5e-7", never rounded past the raw amount): toRaw(rawStr(x, d), d) === x
  const rawStr = (x, dec = 8) => { x = BigInt(x || 0); const neg = x < 0n; if (neg) x = -x; const d = 10n ** BigInt(dec), i = x / d, f = (x % d).toString().padStart(Number(dec), '0').replace(/0+$/, ''); return (neg ? '-' : '') + i + (f ? '.' + f : ''); };
  const short = a => a ? a.slice(0, 6) + '…' + a.slice(-4) : '';
  const esc = s => String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const slipBps = () => { const v = parseFloat($('slip').value); return BigInt(Math.round((v > 0 && v <= 20 ? v : 0.5) * 100)); };
  const big = v => BigInt(v || 0);
  const withTimeout = (p, ms, msg) => Promise.race([p, new Promise((_, r) => setTimeout(() => r(new Error(msg)), ms))]);

  // same math as the contract's _quote: fee rounded up, LP + owner fee taken from the input
  function quote(p, inSym, amountIn) {
    const inIsA = inSym === p.A;
    const rin = inIsA ? p.ra : p.rb, rout = inIsA ? p.rb : p.ra;
    if (amountIn <= 0n || rin === 0n || rout === 0n) return { out: 0n, fee: 0n };
    const fee = (amountIn * BigInt(p.fee) + 9999n) / 10000n;
    const x = amountIn - fee;
    const out = x > 0n ? (x * rout) / (rin + x) : 0n;
    return { out: out >= rout ? 0n : out, fee, rin, rout };
  }
  const findPool = (a, b) => POOLS.find(p => (p.A === a && p.B === b) || (p.A === b && p.B === a));

  // ---------- chain reads ----------
  function pb(buf) {
    const o = {}; let i = 0;
    const vr = () => { let r = 0n, s = 0n, b; do { b = buf[i++]; r |= BigInt(b & 127) << s; s += 7n; } while (b & 128); return r; };
    while (i < buf.length) { const k = Number(vr()), f = k >> 3, t = k & 7; if (t === 0) o[f] = vr(); else if (t === 2) { const l = Number(vr()); o[f] = buf.slice(i, i + l); i += l; } else break; }
    return o;
  }
  const b64 = s => Uint8Array.from(atob(String(s || '').replace(/-/g, '+').replace(/_/g, '/')), c => c.charCodeAt(0));
  // 64 hex characters (a sha256) -> base64url, how koilib takes a plain bytes field
  const b64url = hex => btoa(String.fromCharCode(...String(hex).match(/../g).map(x => parseInt(x, 16)))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
  // KOIN's USD price: the liquidity-weighted median of every KOIN/stablecoin pool with enough money in it
  // (js/koinprice.js). One near-empty pool must not move the price the whole site shows, so there is no
  // single-pool fallback: no usable pool = no USD price shown.
  let KOIN_USD_SRC = null;
  async function koinUsd() {
    try {
      if (!window.KoinPrice) return 0;
      const p = await window.KoinPrice.read((m, q) => provider.call(m, q), utils.encodeBase58, { own: CFG.contract || '' });
      KOIN_USD_SRC = p;
      return p ? p.price : 0;
    } catch (e) { return 0; }
  }
  const RANK = { KOIN: 0, vETH: 1, UP: 2, vUSDT: 8, vUSDC: 9 };
  const rank = sym => (sym in RANK ? RANK[sym] : 5);
  let LOADED = false;
  let FOUND = false; // true once the pool search has ended (or an earlier visit saved its pools): no totals before that
  async function loadPools() {
    if (!pool) { POOLS = []; return; }
    // all pools at once (one request each, in parallel) instead of one after another
    const one = async ([a, b]) => {
      const key = [a, b].sort().join('/');
      try {
        const { result: r } = await pool.functions.get_pool({ token_a: T[a].id, token_b: T[b].id });
        // Pools can never be removed. The public API is several nodes behind one address, and one that is a
        // block or two behind (or a failed request) can briefly say a new pool doesn't exist: keep what we saw.
        if (!r || !r.exists) return SEEN[key] || null;
        let A = byId(r.token_a).sym, B = byId(r.token_b).sym;
        let p = { A, B, ra: big(r.reserve_a), rb: big(r.reserve_b), fee: +r.fee_bps, os: r.owner_share_bps === undefined ? 1000 : +r.owner_share_bps, total: big(r.total_shares), ofA: big(r.owner_fees_a), ofB: big(r.owner_fees_b), mine: 0n };
        // show pairs the same way round everywhere: KOIN first, stablecoins last (the contract itself
        // orders tokens by address; every call passes the tokens explicitly, so this is display only)
        if (rank(B) < rank(A)) { p = { ...p, A: B, B: A, ra: p.rb, rb: p.ra, ofA: p.ofB, ofB: p.ofA }; A = p.A; B = p.B; }
        // a failed share read keeps the last one seen instead of dropping the whole pool from the table
        if (W.address) { try { p.mine = big((await pool.functions.get_shares({ token_a: T[A].id, token_b: T[B].id, account: W.address })).result?.value); } catch (e) { p.mine = SEEN[key] && SEEN[key].who === W.address ? SEEN[key].mine : 0n; } p.who = W.address; }
        return (SEEN[key] = p);
      } catch (e) { console.warn('get_pool', a, b, e); return SEEN[key] || null; }
    };
    POOLS = (await Promise.all(CFG.pairs.map(one))).filter(Boolean);
    LOADED = true;
    saveCache();
  }
  // Show the last pools seen on this browser straight away, then update them from the chain.
  // (v2, AB-075: older caches could hold a copy's token under the plain symbol; v3: older ones lack the raw symbol)
  const CACHE_KEY = 'kc-pools-cache3:' + CONTRACT;
  function saveCache() {
    try {
      const extra = CFG.tokens.filter(t => !window.POOLS_CONFIG.tokens.some(k => k.id === t.id));
      localStorage.setItem(CACHE_KEY, JSON.stringify({ extra, pairs: CFG.pairs, pools: POOLS, owner: OWNER }, (k, v) => (typeof v === 'bigint' ? { $b: v.toString() } : v)));
    } catch (e) {}
  }
  function loadCache() {
    try {
      const c = JSON.parse(localStorage.getItem(CACHE_KEY) || 'null', (k, v) => (v && typeof v === 'object' && '$b' in v ? BigInt(v.$b) : v));
      if (!c || typeof c !== 'object') return;
      // AB-092: this browser's storage is not trusted. Anything else on this origin (a browser extension, a past bug)
      // could have written it, and its symbols and names go into the page as HTML. So only tokens shaped like real ones
      // (the same symbol rule as lookupToken), only numbers where numbers belong, and a base58 owner are kept.
      const arr = x => (Array.isArray(x) ? x : []);
      for (const t of arr(c.extra).map(cacheToken).filter(Boolean)) addToken(t);
      for (const pr of arr(c.pairs)) if (Array.isArray(pr) && own(T, pr[0]) && own(T, pr[1]) && !CFG.pairs.some(([x, y]) => x === pr[0] && y === pr[1])) CFG.pairs.push([pr[0], pr[1]]);
      POOLS = arr(c.pools).map(cachePool).filter(Boolean);
      for (const p of POOLS) SEEN[[p.A, p.B].sort().join('/')] = p;
      if (typeof c.owner === 'string' && B58.test(c.owner)) OWNER = c.owner;
    } catch (e) {}
  }
  const B58 = /^[1-9A-HJ-NP-Za-km-z]{25,40}$/;
  const own = (o, k) => (o && typeof o === 'object' && Object.prototype.hasOwnProperty.call(o, k) ? o[k] : undefined);
  // a token from the cache: kept only when shaped like one lookupToken would have made (addToken may add ·abcd)
  function cacheToken(t) {
    const id = own(t, 'id'), sym = own(t, 'sym'), dec = own(t, 'dec'), name = own(t, 'name'), raw = own(t, 'raw');
    if (typeof id !== 'string' || !B58.test(id) || typeof sym !== 'string' || !/^[\w.-]{1,12}(·[1-9A-HJ-NP-Za-km-z]{4})?$/.test(sym)) return null;
    if (!Number.isInteger(dec) || dec < 0 || dec > 30) return null;
    return { id, sym, dec, name: String(typeof name === 'string' ? name : sym).replace(/[<>&"'`]/g, '').slice(0, 64), ...(typeof raw === 'string' && raw ? { raw } : {}) };
  }
  // a pool from the cache: rebuilt field by field (nothing else carried over), amounts must be whole numbers
  function cachePool(p) {
    const A = own(p, 'A'), B = own(p, 'B');
    if (typeof A !== 'string' || typeof B !== 'string' || !own(T, A) || !own(T, B) || A === B) return null;
    const n = {};
    for (const k of ['ra', 'rb', 'total', 'ofA', 'ofB']) { const v = own(p, k); if (typeof v !== 'bigint' || v < 0n) return null; n[k] = v; }
    const fee = own(p, 'fee'), os = own(p, 'os');
    if (!Number.isInteger(fee) || fee < 0 || fee > 10000 || !Number.isInteger(os) || os < 0 || os > 10000) return null;
    return { A, B, ...n, fee, os, mine: 0n };
  }
  let FEES = {};
  // AB-099: every visitor (not only the owner) sees an announced upgrade of the pool or the Baskets contract, and this
  // page takes no new deposits while one is announced, until its upload window has closed. Withdrawals always work.
  const UPG = { pool: null, baskets: null };
  const UPG_NAME = { pool: 'pool', baskets: 'Baskets' };
  // AB-146(2): the window is judged by the chain's clock (head block time, carried forward by the time passed since it
  // was read), not the visitor's: a computer whose clock runs ahead would see an open window as closed and deposit
  let HEAD = null;
  const chainNow = () => (HEAD ? HEAD.ms + (Date.now() - HEAD.at) : Date.now());
  async function readHead() {
    const ms = Number(((await provider.getHeadInfo()) || {}).head_block_time);
    if (!(ms > 0)) throw new Error('no head block time');
    HEAD = { ms, at: Date.now() };
  }
  const upgOpen = (u, now = chainNow()) => !!u && Number(u.announced_at || 0) > 0 && !u.cancelled && now <= Number(u.allowed_until || 0);
  async function readUpgrade(kind) {
    if (kind === 'pool') return pool ? ((await pool.functions.get_upgrade()).result || {}) : null;
    return CFG.baskets && window.BASKETS_ABI ? ((await bkC().functions.get_upgrade()).result || {}) : null;
  }
  async function loadUpgrades() {
    try { await readHead(); } catch (e) { /* keep the last chain time */ }
    for (const k of Object.keys(UPG)) { try { UPG[k] = await readUpgrade(k); } catch (e) { /* keep the last answer */ } }
    paintUpgrade();
  }
  const upgWhen = ms => new Date(Number(ms)).toLocaleString();
  function upgText(kind, u) {
    const from = Number(u.allowed_from || u.announced_at || 0);
    return `Upgrade announced for the ${UPG_NAME[kind]} contract: new code may be uploaded ${Number(u.allowed_from || 0) > chainNow() ? `from ${upgWhen(from)} ` : ''}until ${upgWhen(u.allowed_until)}.`
      + ` New ${kind === 'pool' ? 'deposits into pools' : 'Basket sponsor payments'} are paused on this site until then; ${kind === 'pool' ? 'swaps and withdrawals still work, and you can take your liquidity out now if you prefer.' : 'a waiting request can still be withdrawn.'}`;
  }
  function paintUpgrade() {
    let el = document.getElementById('upgNotice');
    const open = Object.keys(UPG).filter(k => upgOpen(UPG[k]));
    if (!open.length) { if (el) el.hidden = true; return; }
    if (!el) {
      el = document.createElement('div'); el.id = 'upgNotice'; el.className = 'notice'; el.setAttribute('role', 'alert');
      const at = document.getElementById('notDeployed'); // the page's notice spot (index.html), shown on every view
      if (at && at.parentNode) at.parentNode.insertBefore(el, at); else document.body.insertBefore(el, document.body.firstChild);
    }
    el.textContent = open.map(k => upgText(k, UPG[k])).join(' ');
    el.hidden = false;
  }
  // right before a deposit: read again from the chain; a failed read stops the deposit (fail closed)
  async function upgradeCheck(kind) {
    let u;
    try { await readHead(); u = await readUpgrade(kind); } catch (e) { throw new Error('Could not check the contract for an announced upgrade. Nothing was sent. Try again in a minute.'); }
    UPG[kind] = u; paintUpgrade();
    if (upgOpen(u)) throw new Error(upgText(kind, u) + ' Nothing was sent.');
  }
  async function loadOwner() {
    // a failed read keeps the last owner and fee settings seen, so the owner area does not blink away
    try { OWNER = pool ? (await pool.functions.get_owner()).result?.value || null : null; } catch (e) {}
    try { FEES = pool ? (await pool.functions.get_fee_settings()).result || {} : {}; } catch (e) {}
    // v2 owner controls: only a v2 contract answers these (on v1 the calls fail and the controls stay hidden)
    if (pool && OWNER && W.address === OWNER) {
      try {
        const [d, pz, u] = await Promise.all([pool.functions.get_upgrade_delay(), pool.functions.get_paused(), pool.functions.get_upgrade()]);
        V2 = { delay: !!(d.result || {}).value, paused: !!(pz.result || {}).value, up: u.result || {} };
      } catch (e) { if (V2) V2.stale = true; /* keep the owner controls as last seen, marked as not refreshed */ }
    } else V2 = null;
    // v5 safety switches: only a v5 contract answers get_guardian (on older code the cards stay hidden)
    if (pool && OWNER && W.address === OWNER) {
      try {
        const [g, l] = await Promise.all([pool.functions.get_guardian(), pool.functions.get_limits()]);
        const toks = [...new Set([...CFG.tokens.map(t => t.sym), ...POOLS.flatMap(p => [p.A, p.B])])].filter(x => T[x]);
        const tp = {};
        await Promise.all(toks.map(async x => { tp[x] = !!((await pool.functions.get_token_paused({ token: T[x].id })).result || {}).value; }));
        // RUN 6 (AB-211, AB-212): what waits to take effect, and the Share lock now
        const [wf, wl, sl] = await Promise.all([pool.functions.get_pending_fee_settings(), pool.functions.get_pending_share_lock(), pool.functions.get_share_lock()]);
        V5 = { guardian: String((g.result || {}).value || ''), limits: l.result || {}, tokPaused: tp, waitFees: wf.result || {}, waitLock: wl.result || {}, lock: String((sl.result || {}).value || '') };
      } catch (e) { if (V5) V5.stale = true; }
      // a v5 pool whose settings could not be read must say so: a hidden card would hide a fee wallet that waits
      V5_UNREAD = false;
      if (!V5) { try { V5_UNREAD = Number((await pool.functions.get_version()).result?.value || 0) >= 5; } catch (e) { V5_UNREAD = true; } }
    } else { V5 = null; V5_UNREAD = false; }
    // v5: is this (non-owner) wallet the guardian? Then it gets the pause-only box
    if (pool && W.address && W.address !== OWNER) {
      try { GUARD_ME = String((await pool.functions.get_guardian()).result?.value || '') === W.address; } catch (e) { GUARD_ME = false; }
    } else GUARD_ME = false;
    // v3: a proposed next owner (only a v3 contract answers; on older code the handover controls stay hidden)
    if (pool && W.address) {
      try { const v = String((await pool.functions.get_pending_owner()).result?.value || ''); PENDING = { v3: true, addr: v }; } catch (e) { if (!PENDING || !PENDING.v3) PENDING = null; }
    } else PENDING = null;
    await loadVersion();
  }
  let V2 = null, PENDING = null, V5 = null, V5_UNREAD = false, GUARD_ME = false;
  // the one-way upgrade delay: 48 hours up to v4, 24 hours from v5 (Carl 2026-12-15)
  const delayH = () => (V5 ? 24 : 48);
  // v4: "Move shares" shows only once the contract answers get_version with 4 or more (older code has no
  // transfer_shares). A failed read keeps what was last seen; a "no" is asked again after 10 minutes.
  let V4 = false, V4_NEXT = 0;
  async function loadVersion() {
    if (!pool || V4 || Date.now() < V4_NEXT) return;
    V4_NEXT = Date.now() + 600000;
    try { V4 = Number((await pool.functions.get_version()).result?.value || 0) >= 4; } catch (e) {}
  }
  async function loadBalances() {
    if (!W.address) return;
    // each balance on its own, two tries; a failed read keeps the last known value instead of blanking the rest
    const addr = W.address;
    const one = async t => { for (let i = 0; i < 2; i++) { try { return big((await token(t.sym).functions.balanceOf({ owner: addr })).result?.value); } catch (e) { await new Promise(r => setTimeout(r, 600)); } } return null; };
    const rows = await Promise.all(CFG.tokens.map(async t => [t.sym, await one(t)]));
    if (W.address !== addr) return;
    const prev = W.bal || {};
    W.bal = Object.fromEntries(rows.map(([k, v]) => [k, v == null ? (prev[k] ?? 0n) : v]));
    W.balErr = rows.some(([, v]) => v == null);
    W.balFor = addr; // balances on screen are this account's (until then the wallet box says it is still reading)
    try { W.mana = Number(await provider.getAccountRc(addr)) / 1e8; } catch (e) {}
  }
  // USD value of each token at its price on Koinos (vUSDT = $1, KOIN from KoinDX's KOIN/vUSDT pool, every other
  // token from its KOIN pool). Bridged tokens can trade away from their outside price, e.g. vUSDC below $1.
  const pxOf = sym => {
    const t = T[sym]; if (t.usd) return t.usd; if (sym === 'KOIN') return KOIN_USD;
    const p = POOLS.find(q => (q.A === 'KOIN' && q.B === sym) || (q.B === 'KOIN' && q.A === sym));
    if (p && p.ra && p.rb && KOIN_USD) {
      const k = fromRaw(p.A === 'KOIN' ? p.ra : p.rb, T.KOIN.dec), o = fromRaw(p.A === 'KOIN' ? p.rb : p.ra, t.dec);
      if (o > 0) return KOIN_USD * k / o;
    }
    return mkt(sym);
  };
  const usdOf = (sym, raw) => fromRaw(raw, T[sym].dec) * pxOf(sym);
  const poolUsd = p => { const a = usdOf(p.A, p.ra), b = usdOf(p.B, p.rb); return a && b ? a + b : (a || b) * 2; };
  // Display only (the pools table, totals, volume, pool stats, positions). Values are shown in KOIN or in US dollars,
  // the visitor's choice (KOIN | USD in the top bar, js/koin-value.js; Carl 2026-12-15). With no trustworthy KOIN dollar
  // price (KOIN_USD = 0, e.g. after the 10 Dec 2026 bridge exploit) they are in KOIN whatever the choice.
  // KOIN prices come only from pool reserves (ours + KoinDX's pairs, js/koin-value.js): every token a pool links to
  // KOIN has one, so every pool counts both of its sides (never one side doubled, never one side left out). A pool
  // no route links to KOIN (BUN/FLOUR) has no value and says why. Deposits, warnings and start prices still use pxOf.
  const KVAL = window.KoinValue;
  const inKoin = () => !(KOIN_USD > 0) || !!(KVAL && KVAL.get() === 'KOIN');
  let KPX = null, KPX_FOR = null;
  const koinMap = () => {
    if (!KVAL) return new Map();
    if (KPX && KPX_FOR && KPX_FOR[0] === POOLS && KPX_FOR[1] === KDX_RAW) return KPX;
    const idOf = t => (t === 'koin' ? T.KOIN.id : t);
    const pairs = POOLS.filter(p => T[p.A] && T[p.B]).map(p => ({ a: T[p.A].id, b: T[p.B].id, ra: fromRaw(p.ra, T[p.A].dec), rb: fromRaw(p.rb, T[p.B].dec), venue: 'A Few Pools' }))
      .concat((KDX_RAW || []).filter(p => p && p.token0 && p.token1).map(p => ({ a: idOf(p.token0.id), b: idOf(p.token1.id), ra: +p.reserve0, rb: +p.reserve1, venue: 'KoinDX' })));
    KPX = KVAL.prices(pairs, T.KOIN.id); KPX_FOR = [POOLS, KDX_RAW];
    return KPX;
  };
  const koinOf = sym => { const t = T[sym], v = t && koinMap().get(t.id); return v ? v.koin : 0; };
  // dollars: a token counted as $1 (`usd` in js/pools-config.js) and KOIN at their own dollar price; any other token at its KOIN price (our pool's when ours is the
  // deepest, js/koin-value.js) times KOIN's dollar price, so both units say the same thing. Display only.
  const usdPx = sym => {
    const v = koinMap().get(T[sym].id);
    if (T[sym].usd || sym === 'KOIN' || !v || v.ours) return pxOf(sym); // our KOIN pool sets it: that is pxOf
    return v.koin * KOIN_USD || pxOf(sym);
  };
  const valOf = (sym, raw) => fromRaw(raw, T[sym].dec) * (inKoin() ? koinOf(sym) : usdPx(sym));
  // a pool counts both sides; a side with no price only when no route links that pool to KOIN (then the pool is '—')
  const poolVal = p => { const a = valOf(p.A, p.ra), b = valOf(p.B, p.rb); return a && b ? a + b : 0; };
  const money = x => (!inKoin() ? usd(x) : !x ? '—' : KVAL ? KVAL.fmtKoin(x) : x < 0.01 ? '< 0.01 KOIN' : `${fmt(x, x >= 100 ? 0 : 2)} KOIN`);
  const UNIT_NOTE = 'KOIN has no trustworthy dollar price right now: the Koinos pools of bridged dollar tokens (vUSDT, vUSDC, vETH) are nearly empty since the bridge behind them was exploited, and KOIN has no other live dollar market. Values are shown in KOIN, at what each token trades for in KOIN in the pools right now.';
  const KOIN_NOTE = 'Values in KOIN, at what each token trades for in KOIN in the pools (ours and KoinDX) right now. A pool with no route to KOIN shows —.';
  // the column and total labels follow the unit (phone cards copy their labels from the table head)
  // (written only when the unit changes, so a translated label is left alone between renders)
  let UNIT_SHOWN = 'USD', NOTE_SHOWN = null; // what index.html starts with
  function paintUnits() {
    const k = inKoin();
    // written only when it changes (a translated note is left alone between renders)
    if ($('sUnitNote')) { const n = !(KOIN_USD > 0) ? UNIT_NOTE : k ? KOIN_NOTE : ''; $('sUnitNote').hidden = !n; if (NOTE_SHOWN !== n) { NOTE_SHOWN = n; $('sUnitNote').textContent = n; } }
    if ((k ? 'KOIN' : 'USD') === UNIT_SHOWN) return;
    UNIT_SHOWN = k ? 'KOIN' : 'USD';
    const set = (el, txt) => { const n = el && [...el.childNodes].find(c => c.nodeType === 3 && c.nodeValue.trim()); if (n) n.nodeValue = txt + ' '; };
    set($('sTvlL'), k ? 'Total liquidity (KOIN)' : 'Total liquidity (USD)');
    set($('sVolL'), k ? 'Volume, 24 hours (KOIN)' : 'Volume, 24 hours (USD)');
    set(document.querySelector('#list th[data-sort=liq] .thSort'), k ? 'Liquidity (KOIN)' : 'Liquidity (USD)');
    set($('stLiqL'), k ? 'Liquidity (KOIN)' : 'Liquidity (USD)');
  }

  // AB-112: KOIN per token read from the chain only (our pools' reserves, KoinDX's KOIN pairs through
  // KoinPrice.koinRates, and the $1 tokens through KOIN's on-chain dollar price), for the first-deposit fill and the
  // price warning on a deposit. Never the KoinDX API, and never in dollars, so the warning works while KOIN has no
  // dollar price. A pool counts only with at least 10 KOIN on its KOIN side; the deepest one wins.
  let CHAIN_KOIN = { KOIN: 1 }, CHAIN_DEPTH = { KOIN: Infinity };
  let NEW_TOKENS = []; // the two tokens of a pool being created: a pasted address may not be in CFG.tokens yet
  async function loadChainKoin() {
    const out = { KOIN: 1 }, depth = { KOIN: Infinity };
    const put = (sym, koin, d) => { if (sym && koin > 0 && Number.isFinite(koin) && d >= 10 && !(depth[sym] >= d)) { out[sym] = koin; depth[sym] = d; } };
    for (const p of POOLS) {
      if (!(p.ra && p.rb) || (p.A !== 'KOIN' && p.B !== 'KOIN')) continue;
      const kIsA = p.A === 'KOIN', o = kIsA ? p.B : p.A;
      if (!T[o]) continue;
      const k = fromRaw(kIsA ? p.ra : p.rb, T.KOIN.dec), q = fromRaw(kIsA ? p.rb : p.ra, T[o].dec);
      if (q > 0) put(o, k / q, k);
    }
    try {
      if (window.KoinPrice && window.KoinPrice.koinRates) {
        const r = await window.KoinPrice.koinRates((m, q) => provider.call(m, q), utils.encodeBase58, { ...window.KoinPrice.KOIN_PAIRS, ...window.KoinPrice.MORE_PAIRS });
        for (const [id, v] of Object.entries(r || {})) { const t = byId(id) || NEW_TOKENS.find(x => x.id === id); if (t && v) put(t.sym, +v.koin, +v.koinSide); }
      }
    } catch (e) { /* left out: no reference for those tokens */ }
    // a $1 token: KOIN's on-chain dollar price (KoinPrice.read, a median over several pools) gives its KOIN price
    if (KOIN_USD > 0) {
      const d = KOIN_USD_SRC && KOIN_USD_SRC.depthUsd > 0 ? KOIN_USD_SRC.depthUsd / KOIN_USD / 2 : 10; // KOIN behind that dollar price (depthUsd counts both sides of the pools, AB-220)
      for (const t of CFG.tokens) if (t.usd > 0 && !(t.sym in out)) { out[t.sym] = t.usd / KOIN_USD; depth[t.sym] = d; }
    }
    CHAIN_KOIN = out; CHAIN_DEPTH = depth;
    return out;
  }
  // B per 1 A from the chain-read KOIN prices; 0 when either side has none (then nothing is filled or compared)
  const chainRatio = (a, b) => (CHAIN_KOIN[a] > 0 && CHAIN_KOIN[b] > 0 ? CHAIN_KOIN[a] / CHAIN_KOIN[b] : 0);

  // KoinDX market prices (USD) per token, from each token's deepest KoinDX pair. Used to start a new pool at
  // the market price: starting off-price would let the first arbitrage trade take value from your deposit.
  let MARKET = {}, KDX = [], KDX_RAW = [], KDX_DONE = false, MARKET_KOINPX = 0;
  // a KoinDX list price in dollars, rescaled to KOIN's on-chain median price (AB-072): the list only gives the
  // ratio to KOIN; with no median KOIN price there is no list price (never one pool's say-so)
  const mkt = sym => {
    const t = T[sym]; if (t && t.usd) return t.usd;
    return KOIN_USD > 0 && MARKET_KOINPX > 0 && MARKET[sym] > 0 ? MARKET[sym] * KOIN_USD / MARKET_KOINPX : 0;
  };
  const useKdx = all => {
    const symOf = id => { const t = byId(id === 'koin' ? T.KOIN.id : id); return t && t.sym; };
    KDX = all.map(p => ({ id: p.id, a: symOf(p.token0.id), b: symOf(p.token1.id) })).filter(p => p.a && p.b && p.a !== p.b);
    KDX_RAW = all;
  };
  // KoinDX's pool list from this browser's last visit (2 days at most), so the swap can start routing at once.
  // Only the pool list: every quote re-reads the reserves of the pools it uses from the chain before it is shown
  // as live, and MARKET (the start price for a new pool) is only ever set from a fresh download.
  const KDX_CACHE = 'afp-kdx-pairs';
  const slimTok = t => ({ id: t.id, symbol: t.symbol, name: t.name, decimals: t.decimals });
  function loadKdxCache() {
    try {
      const c = JSON.parse(localStorage.getItem(KDX_CACHE) || 'null');
      if (!c || !Array.isArray(c.pairs) || !c.pairs.length || !(Date.now() - c.at < 2 * 864e5)) return;
      useKdx(c.pairs); KDX_DONE = true;
    } catch (e) {}
  }
  async function loadMarket() {
    try {
      // KoinDX's list, or its pools read from the chain when KoinDX's server is down (js/koindx-pools.js)
      let early = false;
      const { pairs: all, src, unread = [] } = await window.AFPKoindx.pairs({ extra: KDX_RAW, first: some => { if (!KDX_RAW.length) { useKdx(some); KDX_DONE = early = true; } } });
      // AB-072: KoinDX's own USD figure (reserveUSD) is not used: an attacker's deep-looking pair of a junk token could
      // set it. A token's start price comes only from its deepest pair with KOIN, and KOIN's from its deepest pair with
      // a $1 token of the site (vUSDT, vUSDC), counting KOIN reserves, not dollars.
      const idOf = t => (t === 'koin' ? T.KOIN.id : t);
      const usd1 = new Set(CFG.tokens.filter(t => t.usd === 1).map(t => t.id));
      const sides = p => [[idOf(p.token0.id), +p.reserve0], [idOf(p.token1.id), +p.reserve1]];
      let koinPx = 0, koinDepth = 0;
      for (const p of all) {
        const [[a, ra], [b, rb]] = sides(p);
        const k = a === T.KOIN.id ? [ra, b, rb] : b === T.KOIN.id ? [rb, a, ra] : null;
        if (k && usd1.has(k[1]) && k[0] > 0 && k[2] > 0 && k[0] > koinDepth) { koinDepth = k[0]; koinPx = k[2] / k[0]; }
      }
      const best = {};
      for (const id of usd1) best[id] = { px: 1, depth: Infinity };
      if (koinPx > 0) best[T.KOIN.id] = { px: koinPx, depth: Infinity };
      for (const p of all) {
        const [[a, ra], [b, rb]] = sides(p);
        const k = a === T.KOIN.id ? [ra, b, rb] : b === T.KOIN.id ? [rb, a, ra] : null;
        if (!k || !(k[0] > 0 && k[2] > 0) || !(koinPx > 0)) continue;
        if (k[0] > ((best[k[1]] || {}).depth || 0)) best[k[1]] = { px: koinPx * k[0] / k[2], depth: k[0] };
      }
      MARKET = Object.fromEntries(CFG.tokens.map(t => [t.sym, best[t.id] ? best[t.id].px : 0]));
      MARKET_KOINPX = koinPx;
      // KoinDX pairs between tokens this page knows, for the best-price router
      // (a pool no node answered for keeps the row this page had: every quote reads its pools' reserves again anyway)
      const gone = new Set(unread);
      useKdx(gone.size ? [...all, ...KDX_RAW.filter(p => p && gone.has(p.id))] : all);
      if (early && window.AFPSwapEngine && window.AFPSwapEngine.poolsChanged) window.AFPSwapEngine.poolsChanged();
      // only KoinDX's own answer is saved, so the saved list never gets older than its 2 days say
      if (src === 'koindx') try { localStorage.setItem(KDX_CACHE, JSON.stringify({ at: Date.now(), pairs: all.map(p => ({ id: p.id, token0: slimTok(p.token0), token1: slimTok(p.token1), reserve0: p.reserve0, reserve1: p.reserve1, reserveUSD: p.reserveUSD })) })); } catch (e) {}
    } catch (e) { MARKET = {}; }
    KDX_DONE = true;
  }

  // ---------- any token: pools created from the Owner panel are found on chain ----------
  // The pool contract announces every new pool (pool.pool_created_event). Only the owner can create pools,
  // so the owner wallet's history lists them all: no list to edit when a new pair is added.
  // KOINDX pools are allowed since 2026-12-22 (Carl), for the real token only. VHP is allowed only as a small seed pool (Carl, 2026-12-04: VHP in a pool is VHP
  // that is not mining), so the page lets the owner create KOIN/VHP but never pools a fake token named VHP or KOINDX
  // (addToken's "NAME·1234" for a second token of the same name counts as that name too).
  const VHP_ID = '12Y5vW6gk8GceH53YfRkRre2Rrcsgw7Naq';
  const KOINDX_ID = '1DdERbxQte8XCwLQT8KVDyq1NJo5EGhpdg';
  const blocked = t => (/^KOINDX(·|$)/i.test(t.sym) && t.id !== KOINDX_ID) || (/^VHP(·|$)/i.test(t.sym) && t.id !== VHP_ID);
  // near-copies of an official token's name (K0INDX, look-alike letters, hidden characters) and the scam list, by the symbol
  // exactly as the chain gives it: the same check as the Launch page (js/launch.js blockedWhy)
  const copycat = t => {
    const S = window.AFPSafety, off = ((window.OFFICIAL_TOKENS || {}).koinos || []).map(o => ({ sym: o.sym, id: o.id }));
    if (siteIds().has(t.id)) return null;
    const pooled = Object.values(T).filter(k => isAddr(k.id) && k.id !== t.id && !off.some(o => o.id === k.id)).map(k => ({ sym: String(k.sym).split('·')[0], id: k.id })); // tokens that have a pool here already
    return S && S.blockReason && off.length ? S.blockReason({ sym: t.raw || t.sym, id: t.id, official: false, listed: false }, [...off, ...pooled]) : 'The token safety check did not load. Reload the page.';
  };
  const isAddr = a => /^1[1-9A-HJ-NP-Za-km-z]{25,34}$/.test(a || '');
  function addToken(t) {
    const have = byId(t.id); if (have) { if (t.raw && !have.raw) have.raw = t.raw; return have; }
    const tk = { id: t.id, sym: T[t.sym] ? `${t.sym}·${t.id.slice(-4)}` : t.sym, dec: t.dec, name: t.name };
    if (t.raw) tk.raw = t.raw; // the chain's own symbol, for the swap box's copycat check only
    CFG.tokens.push(tk); T[tk.sym] = tk; plainAbis[tk.id] = JSON.parse(JSON.stringify(TOKEN_ABI));
    return tk;
  }
  const TOKEN_CACHE = {};
  async function lookupToken(id) {
    const known = byId(id); if (known) return known;
    if (TOKEN_CACHE[id]) return TOKEN_CACHE[id];
    const c = new Contract({ id, abi: utils.tokenAbi, provider });
    const get = f => c.functions[f]().then(r => r.result && r.result.value).catch(() => undefined);
    const [sym, dec, name] = await Promise.all([get('symbol'), get('decimals'), get('name')]);
    if (!sym || dec === undefined || dec === null) throw new Error(`${short(id)} doesn't answer like a token (no symbol or decimals). Check the address.`);
    // raw: the symbol exactly as the chain gives it, only for the copycat check (sym drops every character outside plain
    // letters, so a look-alike would be gone from it). Kept whole: cut short, padding could push the copied name out of it.
    // Never put raw on a page.
    return (TOKEN_CACHE[id] = { id, raw: String(sym), sym: String(sym).replace(/[^\w.-]/g, '').slice(0, 12) || 'TOKEN', dec: Number(dec), name: String(name || sym) });
  }
  // pools the owner created (js/pool-discovery.js: newest history first, then forward from where the last visit
  // got to; that position is a per-browser convenience in localStorage and the page works the same without it)
  async function discoverPools() {
    const who = OWNER || CFG.owner; if (!CONTRACT || !isAddr(who) || !window.AFPDiscover) return false;
    const KEY = 'afp-discover:' + CONTRACT;
    // (the finder checks the saved state and starts over if it is damaged or belongs to another owner)
    let state = {}; try { state = JSON.parse(localStorage.getItem(KEY) || '{}'); } catch (e) {}
    if (!state || typeof state !== 'object' || Array.isArray(state)) state = {};
    const pairs = await window.AFPDiscover.discover({ call: (m, p) => provider.call(m, p), decode: e => pool.decodeEvent(e), owner: who, contract: CONTRACT, state });
    try { localStorage.setItem(KEY, JSON.stringify(state)); } catch (e) {}
    const found = pairs.map(([a, b]) => ({ a, b }));
    let added = false;
    for (const f of found) {
      try {
        const ta = addToken(await lookupToken(f.a)), tb = addToken(await lookupToken(f.b));
        const has = CFG.pairs.some(([x, y]) => T[x] && T[y] && ((T[x].id === ta.id && T[y].id === tb.id) || (T[x].id === tb.id && T[y].id === ta.id)));
        if (!has) { CFG.pairs.push([ta.sym, tb.sym]); added = true; }
      } catch (e) { console.warn('pool tokens', f, e); }
    }
    return added;
  }

  // ---------- render ----------

  // ---------- 24-hour volume: the contract's own swap events from the last 24 hours, valued in USD ----------
  let VOL = null; // { 'idA/idB' (sorted): { usd, koin, n } }, or null until the first read
  const pairKey = (a, b) => [a, b].sort().join('/');
  // the scan itself is in js/pool-volume.js (few node calls; only the page that crosses the 24-hour line is timed swap by swap)
  async function loadVolume() {
    if (!CONTRACT || !window.AFPVolume) return;
    const cutoff = Date.now() - 864e5;
    const swapsOf = vals => {
      const out = [];
      for (const v of vals) for (const e of ((v.trx && v.trx.receipt && v.trx.receipt.events) || [])) {
        if (e.source !== CONTRACT || e.name !== 'pool.swap_event') continue;
        const d = pb(b64(e.data));
        if (d[2] && d[3]) out.push({ id: v.trx.transaction.id, a: utils.encodeBase58(d[2]), b: utils.encodeBase58(d[3]), amt: BigInt(d[4] || 0n), out: BigInt(d[5] || 0n) });
      }
      return out;
    };
    const swaps = await window.AFPVolume.scan({ call: (m, p) => provider.call(m, p), contract: CONTRACT, cutoff, swapsOf });
    const vol = {};
    for (const x of swaps) {
      const ti = byId(x.a), to = byId(x.b), k = pairKey(x.a, x.b);
      const v = vol[k] = vol[k] || { usd: 0, koin: 0, n: 0 };
      // valued at today's price of the token going in, or of the token coming out if the first has no price
      const vin = ti ? fromRaw(x.amt, ti.dec) * usdPx(ti.sym) : 0, vout = to ? fromRaw(x.out, to.dec) * usdPx(to.sym) : 0;
      // the same in KOIN (shown when KOIN is chosen, or when there is no trustworthy dollar price)
      const kin = ti ? fromRaw(x.amt, ti.dec) * koinOf(ti.sym) : 0, kout = to ? fromRaw(x.out, to.dec) * koinOf(to.sym) : 0;
      v.n++; v.usd += vin || vout; v.koin += kin || kout;
    }
    VOL = vol; renderPools();
  }
  const volOf = p => (VOL ? VOL[pairKey(T[p.A].id, T[p.B].id)] || { usd: 0, koin: 0, n: 0 } : null);
  const volVal = v => (inKoin() ? v.koin : v.usd);
  // pools table order: largest liquidity first; click Liquidity / Volume / Your share (or pick on a phone) to change it
  let SORT = { key: 'liq', dir: -1 };
  const LIST = { all: false, small: false }; // "Show all" / "Show small launch pools" (js/pools-list.js)
  const sortVal = { liq: p => poolVal(p), vol: p => { const v = volOf(p); return v ? volVal(v) : 0; }, share: p => (p.total ? Number(p.mine) / Number(p.total) : 0) };
  function paintSort() {
    document.querySelectorAll('#list th[data-sort]').forEach(th => {
      const on = th.dataset.sort === SORT.key;
      th.setAttribute('aria-sort', on ? (SORT.dir < 0 ? 'descending' : 'ascending') : 'none');
      th.querySelector('.arr').textContent = on ? (SORT.dir < 0 ? '▼' : '▲') : '';
    });
    if ($('pSort')) $('pSort').value = SORT.key;
  }
  function renderPools() {
    const body = $('pBody');
    if (!CONTRACT) {
      body.innerHTML = CFG.pairs.slice(0, 5).map(([a, b]) => `<tr><td>${a} / ${b}</td><td><span class="feeTag">${a === 'KOIN' ? '3%' : '1%'}</span></td><td colspan="6" class="mute">planned</td></tr>`).join('');
      return;
    }
    if (!POOLS.length) { body.innerHTML = `<tr><td colspan="8" class="empty">${LOADED ? 'No pools yet.' : 'Loading pools…'}</td></tr>`; return; }
    const by = sortVal[SORT.key];
    const sorted = POOLS.slice().sort((x, y) => (by(y) - by(x)) * -SORT.dir || poolVal(y) - poolVal(x));
    paintSort();
    // top pools first, search, small launch pools hidden (js/pools-list.js)
    let list = sorted, TAG = new Map(), shaped = null;
    if (window.AFPPoolsList) {
      const S5 = (window.AFPLaunch && window.AFPLaunch.SETTINGS) || {}, kpx = pxOf('KOIN');
      const rows = sorted.map(p => ({ p, A: p.A, B: p.B, idA: T[p.A].id, idB: T[p.B].id, mine: !!p.mine, owner: ownerOpened(p),
        koin: p.A === 'KOIN' ? fromRaw(p.ra, T.KOIN.dec) : p.B === 'KOIN' ? fromRaw(p.rb, T.KOIN.dec) : kpx ? poolUsd(p) / 2 / kpx : ((fromRaw(p.ra, T[p.A].dec) * koinOf(p.A) + fromRaw(p.rb, T[p.B].dec) * koinOf(p.B)) / 2 || null) }));
      shaped = window.AFPPoolsList.shape(rows, { query: ($('pFind') || {}).value, showAll: LIST.all, showSmall: LIST.small, top: S5.topPools || 10, minKoin: S5.minKoin ? window.AFPLaunch.openFloor() : 0,
        official: [...siteIds()], verified: ((window.AFPLaunch && window.AFPLaunch.OWNER_VERIFIED) || []).map(v => v.id) });
      list = shaped.rows.map(r => r.p.p); shaped.rows.forEach(r => TAG.set(r.p.p, r.tag));
    }
    const lockInfo = p => { // how much of a launched pool is locked right now, and until when
      const c = lockState(p); if (!c || c.ownerOpened) return ''; // A Few Pools' own pools carry no extra tag (Carl, 2026-12-30)
      const text = c.any ? `${window.AFPLaunch.lockPct(c)} locked, ${window.AFPLaunch.lockUntil(c)}` : '0% locked';
      return ` <span class="feeTag" title="${esc('Share of all the liquidity in this pool that is locked. The rest can be taken out by the people who added it at any time. A lock does not stop anyone from selling the token itself.')}">${esc(text)}</span>`;
    };
    const lockTag = p => (notLocked(p) ? ` <span class="feeTag" title="${esc('Not properly launched: ' + lockState(p).reason + ' The site does not add to it or trade through it.')}">Not locked</span>` : lockInfo(p));
    const tagHtml = t => (t === 'verified' ? ' <span class="feeTag" title="This token is on the Verified by A Few Pools list">Verified</span>' : t === 'launch' ? ' <span class="feeTag" title="A launched token: check it before you trade">Launch</span>' : '');
    if ($('pListNote')) {
      const bits = [];
      if (shaped && shaped.more) bits.push(`<button type="button" class="btn small" data-list="all">Show all ${shaped.total} pools</button>`);
      if (shaped && shaped.small) bits.push(`<button type="button" class="btn small" data-list="small">Show ${shaped.small} small launch pool${shaped.small === 1 ? '' : 's'}</button>`);
      if (LIST.all || LIST.small) bits.push('<button type="button" class="btn small" data-list="top">Top pools only</button>');
      $('pListNote').innerHTML = bits.join(' ');
    }
    if (!list.length) { body.innerHTML = '<tr><td colspan="8" class="empty">No pool matches that search.</td></tr>'; }
    else body.innerHTML = list.map(p => {
      const share = p.total ? Number(p.mine) / Number(p.total) * 100 : 0;
      const price = p.ra ? fromRaw(p.rb, T[p.B].dec) / fromRaw(p.ra, T[p.A].dec) : 0;
      return `<tr><td>${esc(p.A)} / ${esc(p.B)}${tagHtml(TAG.get(p))}${lockTag(p)}</td><td><span class="feeTag">${p.fee / 100}%</span></td>
        <td class="resCell"><span><span>${fmt(fromRaw(p.ra, T[p.A].dec), 4)} ${p.A}</span> <span>· ${fmt(fromRaw(p.rb, T[p.B].dec), 4)} ${p.B}</span></span></td>
        <td>${price && price < 0.001 ? `1 ${p.B} = ${fmt(1 / price, 4)} ${p.A}` : `1 ${p.A} = ${fmt(price, price < 1 ? 8 : 4)} ${p.B}`}</td><td${poolVal(p) ? '' : ` title="${KVAL ? KVAL.NO_ROUTE : ''}"`}>${money(poolVal(p))}</td>
        <td>${(v => (v == null ? '…' : !v.n ? (inKoin() ? '0 KOIN' : '$0') : volVal(v) ? money(volVal(v)) : '—'))(volOf(p))}</td>
        <td>${p.mine ? fmt(share, 2) + '%' : '—'}</td>
        <td class="actCell"><span class="poolActs"><button type="button" class="go" data-pool-act="trade" data-a="${esc(p.A)}" data-b="${esc(p.B)}">Trade</button><button type="button" data-pool-act="add" data-a="${esc(p.A)}" data-b="${esc(p.B)}">Add liquidity</button></span></td></tr>`;
    }).join('');
    $('sPools').textContent = String(POOLS.length);
    paintUnits();
    $('sTvl').textContent = money(POOLS.reduce((a, p) => a + poolVal(p), 0));
    if (!FOUND) for (const id of ['sPools', 'sTvl']) $(id).textContent = '…'; // only some of the pools are read so far
    if ($('sVol')) $('sVol').textContent = VOL ? money(Object.values(VOL).reduce((a, v) => a + volVal(v), 0)) : '—';
  }
  function renderWallet() {
    const on = !!W.address;
    $('wBtns').hidden = on; $('wInfo').hidden = !on;
    $('wVia').textContent = on && viaKV(W.address) ? 'KOIN Vault' : on && viaWC(W.address) ? 'phone wallet' : on && viaPS(W.address) ? 'Pocket Signer' : '';
    if (on) {
      $('wAddr').textContent = short(W.address); $('wAddr').title = W.address;
      renderPick(W.address);
      const held = CFG.tokens.filter(t => (W.bal[t.sym] || 0n) > 0n);
      $('wBal').innerHTML = W.balFor !== W.address && !held.length ? '<div class="mute" style="grid-column:1/-1;font-size:14px">Reading balances…</div>' : (held.length ? held.map(t => `<div><b>${fmt(fromRaw(W.bal[t.sym], t.dec), t.sym === 'vETH' ? 6 : 2)}</b><span>${t.sym}</span></div>`).join('')
        : (W.balErr ? '' : '<div class="mute" style="grid-column:1/-1;font-size:14px">No KOIN, vETH, vUSDT, vUSDC or UP in this account yet.</div>'))
        + (W.balErr ? '<div class="mute" style="grid-column:1/-1;font-size:13.5px">Some balances could not be read just now; they refresh every few seconds.</div>' : '');
    }
    $('ownerBox').hidden = !(on && OWNER && OWNER === W.address);
    $('hoAcceptBox').hidden = !(on && PENDING && PENDING.addr && PENDING.addr === W.address && OWNER !== W.address);
    $('gdBox').hidden = !(on && GUARD_ME);
    if (on && GUARD_ME) {
      const html = CFG.tokens.map(t => `<option value="${esc(t.sym)}">${esc(t.sym)}</option>`).join('');
      if ($('gdTok').dataset.h !== html) { $('gdTok').innerHTML = html; $('gdTok').dataset.h = html; }
    }
    document.body.classList.toggle('txbusy', !!W.busy);
    window.dispatchEvent(new CustomEvent('afp:wallet', { detail: { address: W.address || null } }));
  }
  function fillSelects() {
    const syms = CFG.tokens.map(t => t.sym);
    const opt = (list, v) => list.map(s => `<option ${s === v ? 'selected' : ''}>${s}</option>`).join('');
    const lp = $('lPool').value;
    const list = CONTRACT ? POOLS.map(p => `${p.A}/${p.B}`) : CFG.pairs.slice(0, 5).map(x => x.join('/'));
    $('lPool').innerHTML = list.map(k => `<option ${k === lp ? 'selected' : ''}>${k}</option>`).join('');
    const other = v => `<option value="__other" ${v === '__other' ? 'selected' : ''}>Other token…</option>`;
    const ca = $('cA').value || 'KOIN', cb = $('cB').value || 'vETH';
    $('cA').innerHTML = opt(syms, ca) + other(ca);
    $('cB').innerHTML = opt(syms, cb) + other(cb);
    $('cAxRow').hidden = $('cA').value !== '__other'; $('cBxRow').hidden = $('cB').value !== '__other';
  }
  const UNREAD = ' Could not read the pool\'s newer safety settings (a waiting fee wallet, Share lock, guardian, limits). Reload the page before you change anything.';
  function renderFeeSettings() {
    $('fsNow').textContent = FEES.collector ? `Now: bot ${short(FEES.collector)} claims into ${short(FEES.fee_to)}` : 'Now: off (only you can claim)';
    if (V5_UNREAD) $('fsNow').textContent += '.' + UNREAD;
  }
  const waiting = x => Number((x || {}).allowed_from || 0) > 0;
  const waitText = x => { const t = v => new Date(Number(v)).toLocaleString(), now = Date.now();
    return now > Number(x.allowed_until) ? `expired ${t(x.allowed_until)}: name it again` : now >= Number(x.allowed_from) ? `can be switched on now, until ${t(x.allowed_until)}` : `can be switched on from ${t(x.allowed_from)} until ${t(x.allowed_until)}`; };
  async function doFeeSettings() {
    const a = $('fsAddr').value.trim();
    if (!/^1[1-9A-HJ-NP-Za-km-z]{25,34}$/.test(a)) throw new Error('That does not look like a Koinos address.');
    if (V5 && a === FEES.fee_to && a === FEES.collector) throw new Error('That address is already set. Nothing was sent.');
    if (V5_UNREAD) throw new Error('Nothing was sent.' + UNREAD);
    // AB-211: from pool v5 a new fee wallet waits 24 hours
    if (!(await review({ title: 'Let the bot auto-claim fees', intro: V5 ? 'Public and on-chain. This is the first of two steps: 24 hours to 8 days from now, come back and press "Switch the waiting setting on". Until then nothing changes.' : 'The bot will claim the owner fees and can only send them to this same address. You can change or turn this off any time.', rows: V5 ? [['Collector', a], ['Fees go to', a]] : [['Collector', short(a)], ['Fees go to', short(a)]] }))) return;
    await send([await op(pool, 'set_fee_settings', { fee_to: a, collector: a })], (V5 ? 'Name auto-claim address ' : 'Set auto-claim to ') + short(a));
  }
  // AB-211, step 2: switch on what waited (read from the chain, not the last refresh, and shown in full)
  async function doFeeAccept() {
    const w = (await pool.functions.get_pending_fee_settings()).result || {};
    if (!waiting(w)) throw new Error('No fee setting is waiting. Nothing was sent.');
    const now = Date.now();
    if (now < Number(w.allowed_from) || now > Number(w.allowed_until)) throw new Error(`The waiting setting ${waitText(w)}. Nothing was sent.`);
    if (!(await review({ title: 'Switch the waiting fee setting on', intro: 'From now on the collector can claim the owner fees, and they can only go to this wallet. Check every character: it must be the address you named.', rows: [['Collector', String(w.collector || '')], ['Fees go to', String(w.fee_to || '')]] }))) return;
    await send([await op(pool, 'accept_fee_settings', {})], 'Switch the waiting fee setting on');
  }
  // cancel: name what is set now (or "off") again; the contract then drops what waits. Off: at once, no wait.
  async function doFeeCancel(off) {
    const now = off ? {} : (await pool.functions.get_fee_settings()).result || {};
    if (!off && !waiting((await pool.functions.get_pending_fee_settings()).result)) throw new Error('No fee setting is waiting. Nothing was sent.');
    const to = String(now.fee_to || ''), collector = String(now.collector || '');
    if (!(await review({ title: off ? 'Turn auto-claim off' : 'Cancel the waiting fee setting', intro: off ? 'At once: only you can claim the owner fees after this. A waiting setting is dropped too.' : 'What is set now stays, and the waiting setting is dropped.', rows: [['Collector', collector || 'none'], ['Fees go to', to || 'none']] }))) return;
    await send([await op(pool, 'set_fee_settings', { fee_to: to, collector })], off ? 'Turn auto-claim off' : 'Cancel the waiting fee setting');
  }
  // the Share lock may move the shares of whoever signs a call to it; none = nobody. Clearing is instant and also drops
  // a waiting one (the contract keeps no way to drop only the waiting one).
  async function doLockOff() {
    if (!(await review({ title: 'Set the Share lock to none', intro: 'At once: no contract can move liquidity providers\' shares after this, and a waiting Share lock is dropped. Shares already locked stay locked until their own date. Naming one again is a separate step.', rows: [['Contract', short(CONTRACT)]] }))) return;
    await send([await op(pool, 'set_share_lock', { value: '' })], 'Set the Share lock to none');
  }
  // naming it (docs/pool-v5-upload.md): only the reviewed address in js/pools-config.js, never typed in, and only when it
  // runs the pinned code with all three flags on (the pool calls it once while it is named). A name can never be used for
  // anything else again (AB-213). With the upgrade delay on it waits 24 hours, so on upload day this comes before the delay.
  const lockWaits = (w, a) => waiting(w) && String(w.value || '') === a && Date.now() <= Number(w.allowed_until); // an expired one can be named again
  async function doLockName() {
    if (!V5 || V5_UNREAD) throw new Error('Could not read the pool\'s v5 settings, or the pool does not run v5 yet. Nothing was sent. Reload the page.');
    const a = lockContract();
    if (!a) throw new Error('This site does not name a new Share lock contract yet: its address first comes in a reviewed pull request. Nothing was sent.');
    if (String(((await pool.functions.get_share_lock()).result || {}).value || '') === a) throw new Error('The pool already names this Share lock. Nothing was sent.');
    if (lockWaits((await pool.functions.get_pending_share_lock()).result, a)) throw new Error('This Share lock already waits. Naming it again would start the 24 hours again. Nothing was sent.');
    await pinOps([{ call_contract: { contract_id: a } }]);
    const delay = !!((await pool.functions.get_upgrade_delay()).result || {}).value;
    if (!(await review({ title: 'Name the Share lock', intro: 'The one contract that may lock a liquidity provider\'s shares, when they sign for it. ' + (delay ? 'The upgrade delay is ON, so this only announces it: 24 hours to 8 days from now, come back and press "Switch the waiting Share lock on".' : 'The upgrade delay is off, so it works at once.'), rows: [['Share lock', a]], warn: 'Compare every character with the address deploy.js confirmed. This address can never be a wallet for shares or fees again.' }))) return;
    await send([await op(pool, 'set_share_lock', { value: a })], 'Name the Share lock');
  }
  function renderLockButtons() {
    const a = lockContract(), wl = (V5 && V5.waitLock) || {};
    $('slkName').disabled = !V5 || !a || V5.lock === a || lockWaits(wl, a);
    $('slkAccept').disabled = !waiting(wl);
  }
  async function doLockAccept() {
    const w = (await pool.functions.get_pending_share_lock()).result || {}, a = String(w.value || ''), now = Date.now();
    if (!waiting(w)) throw new Error('No Share lock is waiting. Nothing was sent.');
    if (a !== lockContract()) throw new Error(`${a} waits, but it is not the Share lock this site knows. Nothing was sent. If you did not name it, press "Set the Share lock to none" now.`);
    if (now < Number(w.allowed_from) || now > Number(w.allowed_until)) throw new Error(`The waiting Share lock ${waitText(w)}. Nothing was sent.`);
    await pinOps([{ call_contract: { contract_id: a } }]);
    if (!(await review({ title: 'Switch the waiting Share lock on', intro: 'From now on this contract may lock a liquidity provider\'s shares, when they sign for it. Check every character.', rows: [['Share lock', a]] }))) return;
    await send([await op(pool, 'accept_share_lock', {})], 'Switch the waiting Share lock on');
  }
  function renderV2() {
    // the v2+ tools sit in several sections of the Owner panel (Requests, Pools, Contracts, Owner role): all marked data-v2
    document.querySelectorAll('#ownerBox [data-v2]').forEach(el => { el.hidden = !V2; }); if (!V2) return;
    const keep = $('pfPool').value;
    const html = POOLS.map(p => `<option value="${p.A}/${p.B}">${p.A}/${p.B} · now ${p.fee / 100}% fee, owner ${(p.os ?? 1000) / 100}% of it</option>`).join('');
    if ($('pfPool').dataset.h !== html) { $('pfPool').innerHTML = html; $('pfPool').dataset.h = html; if (keep) $('pfPool').value = keep; }
    $('pzNow').textContent = (V2.paused ? 'PAUSED: swaps and deposits are stopped; withdrawals still work.' : 'Running normally.') + (V2.stale ? ' (could not refresh just now; the button checks the chain before it sends)' : '');
    $('pzGo').textContent = V2.paused ? 'Resume swaps and deposits' : 'Pause swaps and deposits';
    const t = x => new Date(Number(x)).toLocaleString();
    const a = Number(V2.up.announced_at || 0), now = Date.now();
    $('upNow').textContent = (V2.delay ? `${delayH()}-hour delay: ON. ` : `${delayH()}-hour delay: OFF (you can switch it on later; it is one way). `)
      + (!a ? 'No upgrade announced.' : now > Number(V2.up.allowed_until) ? 'The last announcement has expired.' : `Upgrade announced: the contract key may upload from ${t(V2.up.allowed_from)} until ${t(V2.up.allowed_until)}.${codeNamed(V2.up)}`)
      + (V5_UNREAD ? UNREAD : '');
    $('upCancel').disabled = !a;
    // AB-100: only on pool v5 (its delay is 24 h); Carl switches it on right after the v5 upload
    $('upDelayOn').hidden = !!V2.delay || !V5;
    $('upDelayOn').textContent = `Switch the ${delayH()}-hour upgrade delay ON (one way)`;
    $('upNow').classList.toggle('open', !!a && now >= Number(V2.up.allowed_from) && now <= Number(V2.up.allowed_until)); // an open window stands out on the card
    renderV5(); if (V5) renderLockButtons();
    $('hoBox').hidden = !(PENDING && PENDING.v3);
    if (PENDING && PENDING.v3) {
      $('hoNow').textContent = PENDING.addr ? `Proposed new owner: ${PENDING.addr}. It must connect here and press "Accept owner role".` : 'No owner change is proposed.';
      $('hoCancel').disabled = !PENDING.addr;
    }
  }
  // AB-212: does the open announcement name the build this page pins? (pool v4 names no code)
  function codeNamed(up) {
    const c = String(up.code_sha256 || '').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
    if (!c) return '';
    return c === b64url(POOL_WASM_SHA256) ? ' It names the new code this page knows.' : ' WARNING: it names code this page does NOT know. If Claude did not just give you a new build, press "Cancel upgrade" now.';
  }
  function renderV5() {
    document.querySelectorAll('#ownerBox [data-v5]').forEach(el => { el.hidden = !V5; }); if (!V5) return;
    const stale = V5.stale ? ' (could not refresh just now; the buttons check the chain before they send)' : '';
    const keep = $('tpTok').value;
    const toks = Object.keys(V5.tokPaused);
    const html = toks.map(x => `<option value="${esc(x)}">${esc(x)}${V5.tokPaused[x] ? ' (paused)' : ''}</option>`).join('');
    if ($('tpTok').dataset.h !== html) { $('tpTok').innerHTML = html; $('tpTok').dataset.h = html; if (keep) $('tpTok').value = keep; }
    const sel = $('tpTok').value, on = !!V5.tokPaused[sel];
    const paused = toks.filter(x => V5.tokPaused[x]);
    $('tpNow').textContent = (paused.length ? 'Paused now: ' + paused.join(', ') + '.' : 'No token is paused.') + stale;
    $('tpGo').textContent = on ? `Resume ${sel}` : `Pause ${sel || 'this token'}`;
    $('gdNow').textContent = (V5.guardian ? 'Now: ' + V5.guardian : 'Now: none') + stale;
    $('gdOff').disabled = !V5.guardian;
    // what waits (AB-211, AB-212)
    const wf = V5.waitFees, wl = V5.waitLock;
    $('fsWaitNow').textContent = (waiting(wf) ? `Waiting: collector ${wf.collector}, fees go to ${wf.fee_to}; it ${waitText(wf)}. If you did not name this, cancel it now.` : 'Nothing is waiting. A new address waits 24 hours before you can switch it on; turning auto-claim off is instant.') + stale;
    $('fsAccept').disabled = $('fsCancel').disabled = !waiting(wf);
    $('fsOff').disabled = !(FEES.collector || FEES.fee_to || waiting(wf));
    $('slkNow').textContent = `Now: ${V5.lock || 'none'}. ` + (waiting(wl) ? `Waiting: ${wl.value}; it ${waitText(wl)}. If you did not name this, press "Set the Share lock to none" now.` : 'Nothing is waiting.') + stale;
    $('slkOff').disabled = !(V5.lock || waiting(wl));
    const l = V5.limits, pc = b => (Number(b || 0) / 100);
    $('lmNow').textContent = (Number(l.outflow_bps || 0) || Number(l.price_bps || 0)
      ? `Now: outflow ${pc(l.outflow_bps) ? pc(l.outflow_bps) + '%' : 'off'}, price move ${pc(l.price_bps) ? pc(l.price_bps) + '%' : 'off'}, window ${Number(l.window_s || 0) ? Number(l.window_s) / 60 + ' min' : '60 min'}.`
      : 'Now: both limits are off.') + stale;
  }
  // v5: pause or resume one token (the button reads the chain first, like the platform pause)
  async function doTokenPause() {
    const x = $('tpTok').value; if (!x || !T[x]) throw new Error('Pick a token.');
    const on = !((await pool.functions.get_token_paused({ token: T[x].id })).result || {}).value;
    if (!(await review({ title: on ? `Pause ${x}` : `Resume ${x}`, intro: on ? `Every pool that holds ${x} stops swaps and deposits. Other pools keep trading. Withdrawals keep working. Only you can resume.` : `Swaps and deposits start again in every pool that holds ${x}.`, rows: [['Token', `${x} (${short(T[x].id)})`]] }))) return;
    await send([await op(pool, 'set_token_paused', { token: T[x].id, value: on })], on ? `Pause ${x}` : `Resume ${x}`);
  }
  // v5: the guardian's own pause-only box (it can never resume; the contract refuses that anyway)
  async function doGuardPause(oneToken) {
    const x = oneToken ? $('gdTok').value : '';
    if (oneToken && !(x && T[x])) throw new Error('Pick a token.');
    if (!(await review({ title: oneToken ? `Guardian: pause ${x}` : 'Guardian: pause every pool', intro: (oneToken ? `Every pool that holds ${x} stops swaps and deposits.` : 'Every pool stops swaps and deposits.') + ' Withdrawals keep working. Only the owner can resume.', rows: [['Contract', short(CONTRACT)]] }))) return;
    await send([oneToken ? await op(pool, 'set_token_paused', { token: T[x].id, value: true }) : await op(pool, 'set_paused', { value: true })], oneToken ? `Guardian pause ${x}` : 'Guardian pause');
  }
  // v5: name or remove the pause-only guardian
  async function doGuardian(remove) {
    const a = remove ? '' : String($('gdAddr').value || '').trim();
    if (!remove) {
      if (!isAddr(a)) throw new Error('Paste the guardian wallet address (it starts with 1).');
      if (a === OWNER) throw new Error('The guardian must be a different wallet from the owner.');
    }
    if (!(await review({ title: remove ? 'Remove the guardian' : 'Name a guardian', intro: remove ? 'Nobody but you can pause after this.' : 'This wallet can pause everything or one token, and nothing else. It can never resume, move money or change settings. You can remove it any time.', rows: [['Guardian', remove ? 'none' : short(a)]] }))) return;
    await send([await op(pool, 'set_guardian', { value: a })], remove ? 'Remove guardian' : 'Set guardian ' + short(a));
  }
  // v5: the outflow and price-move limits (0 = off, else 5%-90%; window 0 = 1 hour or 5-1440 minutes). The contract
  // enforces the same bounds.
  async function doLimits() {
    const num = id => { const v = String($(id).value || '').trim().replace(',', '.'); return v === '' ? 0 : parseFloat(v); };
    const o = Math.round(num('lmOut') * 100), px = Math.round(num('lmPx') * 100), w = Math.round(num('lmWin') * 60);
    const ok = b => b === 0 || (b >= 500 && b <= 9000);
    if (!(ok(o) && ok(px))) throw new Error('Each limit must be 0 (off) or between 5% and 90%.');
    if (!(w === 0 || (w >= 300 && w <= 86400))) throw new Error('The window must be 0 (one hour) or 5 to 1440 minutes.');
    const show = b => b ? b / 100 + '%' : 'off';
    if (!(await review({ title: 'Save safety limits', intro: 'A swap that goes past a limit is refused. Withdrawals are never limited. Set a box to 0 to turn that limit off.', rows: [['Outflow limit', show(o)], ['Price-move limit', show(px)], ['Window', w ? w / 60 + ' min' : '60 min']] }))) return;
    await send([await op(pool, 'set_limits', { outflow_bps: o, price_bps: px, window_s: String(w) })], 'Set limits');
  }
  // set_pool_fees: fee 0.01%-3%, owner cut 0-20% of the fee (the contract enforces the same caps)
  async function doPoolFees() {
    const [a, b] = ($('pfPool').value || '').split('/'); const p = findPool(a, b);
    if (!p) throw new Error('Pick a pool.');
    const num = id => parseFloat(String($(id).value).replace(',', '.'));
    const fee = Math.round(num('pfFee') * 100), os = Math.round(num('pfOwner') * 100);
    if (!(fee >= 1 && fee <= 300)) throw new Error('The pool fee must be between 0.01% and 3%.');
    if (!(os >= 0 && os <= 2000)) throw new Error('The owner cut must be between 0% and 20% of the fee.');
    // this one fee marks a pool launched for someone else (js/launch-rules.js ownersPool)
    const mark = window.AFPLaunch ? window.AFPLaunch.SETTINGS.launchFeeBps : 0;
    if (fee === mark && p.fee !== mark) throw new Error(`${mark / 100}% is kept for pools launched by others: the site would then ask for the launch lock on this pool. Pick another fee.`);
    const unmark = p.fee === mark && fee !== mark && isLaunchPair(p) ? `This pool was launched for someone else, and its ${mark / 100}% fee marks that. With another fee the site treats it as your own pool: open to everyone, whether its first deposit is locked or not.` : '';
    if (!(await review({ title: `Change the fees of ${a}/${b}`, intro: 'Takes effect from the next trade. You can change it again any time, within the caps.', rows: [['Pool fee', `${p.fee / 100}% → ${fee / 100}%`], ['Owner cut of the fee', `${(p.os ?? 1000) / 100}% → ${os / 100}%`], ['LPs get', `${+(fee / 100 * (1 - os / 10000)).toFixed(4)}% of every trade`]], warn: unmark }))) return;
    await send([await op(pool, 'set_pool_fees', { token_a: T[p.A].id, token_b: T[p.B].id, fee_bps: fee, owner_share_bps: os })], `Set fees ${a}/${b} to ${fee / 100}% / ${os / 100}%`);
  }
  async function doPause() {
    const on = !((await pool.functions.get_paused()).result || {}).value; // from the chain, not the last refresh
    if (!(await review({ title: on ? 'Pause swaps and deposits' : 'Resume swaps and deposits', intro: on ? 'Every pool stops swaps and deposits. Withdrawals keep working. Resume any time.' : 'Swaps and deposits start again in every pool.', rows: [['Contract', short(CONTRACT)]] }))) return;
    await send([await op(pool, 'set_paused', { value: on })], on ? 'Pause pools' : 'Resume pools');
  }
  // AB-100: switch the 24-hour upgrade delay ON (one way, it can never be switched off). Carl's plan: right after the
  // pool v5 upload. From then on any new code waits 24 hours after an announcement, which every visitor sees (AB-099).
  async function doDelayOn() {
    if (!W.address || W.address !== OWNER) throw new Error('Connect the owner wallet first.');
    if (!V5) throw new Error('Switch the delay on after the pool v5 upload. Nothing was sent.');
    if (((await pool.functions.get_upgrade_delay()).result || {}).value) throw new Error('The upgrade delay is already on. Nothing was sent.');
    const slk = String(((await pool.functions.get_share_lock()).result || {}).value || ''), noLock = !slk || slk !== lockContract();
    if (!(await review({ title: `Switch the ${delayH()}-hour upgrade delay ON`, intro: `From now on new pool code can be uploaded only ${delayH()} hours after an announcement, and everyone sees the announcement on the site. This can never be switched off, not even by a new owner. Any open announcement is cancelled.`, rows: [['Contract', short(CONTRACT)]], warn: (noLock ? 'The new Share lock is NOT named in the pool yet. Press Cancel and name it first (Share lock card), or it will have to wait 24 hours. ' : '') + 'One way: there is no button to undo this.' }))) return;
    await send([await op(pool, 'enable_upgrade_delay', {})], 'Switch the upgrade delay on');
  }
  async function doAnnounce() {
    // AB-123: from pool v5 the announcement names the new code (the reviewed build pinned here) and the three authorize
    // flags; only that exact upload is then accepted. (Pool v4 ignores these fields.)
    if (!(await review({ title: 'Announce a code upgrade', intro: V2.delay ? `Public and on-chain. The contract key can upload new code from ${delayH()} hours after this, for 7 days.` : 'Public and on-chain. The contract key can upload new code from now, for 24 hours. Press "Cancel upgrade" after the upload.', rows: [['Contract', short(CONTRACT)], ['New code (sha256)', POOL_WASM_SHA256]], warn: 'Only do this when you are about to upgrade (Claude gives you the steps).' }))) return;
    await send([await op(pool, 'announce_upgrade', { code_sha256: b64url(POOL_WASM_SHA256), authorizes_call_contract: true, authorizes_transaction_application: true, authorizes_upload_contract: true })], 'Announce upgrade');
  }
  // v3 owner handover, step 1 (owner): propose a new owner wallet, or cancel a proposal
  async function doPropose(cancel) {
    const to = cancel ? '' : String($('hoAddr').value || '').trim();
    if (!cancel) {
      if (!isAddr(to)) throw new Error('Paste the new owner wallet address (it starts with 1).');
      if (to === CONTRACT) throw new Error('The pool contract can not be its own owner.');
      if (to === W.address) throw new Error('That wallet is already the owner.');
    }
    if (!(await review(cancel
      ? { title: 'Cancel the owner proposal', intro: 'The proposed wallet can no longer accept. You stay the owner.', rows: [['Contract', short(CONTRACT)]] }
      : { title: 'Propose a new owner', intro: 'Nothing changes yet. The new wallet must connect here and press "Accept owner role". Then it is the owner and this wallet is not; the auto-claim setting is switched off and the new owner sets it again' + (V5 ? ' (a new setting waits 24 hours).' : '.'), rows: [['Contract', short(CONTRACT)], ['New owner', to]], warn: 'Check every character of the address. Only that wallet can accept. Use a normal wallet, never a contract address. If it is not accepted soon, press "Cancel proposal".' }))) return;
    await send([await op(pool, 'propose_owner', { owner: to })], cancel ? 'Cancel owner proposal' : 'Propose new owner');
  }
  // step 2 (the proposed wallet): take over the owner role
  async function doAcceptOwner() {
    const v = (await pool.functions.get_pending_owner()).result?.value || ''; // from the chain, not the last refresh
    if (v !== W.address) throw new Error('This wallet is not the proposed owner (any more).');
    if (!(await review({ title: 'Accept the owner role', intro: 'This wallet becomes the pool owner at once. The old owner wallet loses every owner right: its auto-claim setting is switched off and any announced upgrade is cancelled. Set auto-claim again in the owner panel if you want it (from pool v5 a new setting waits 24 hours).', rows: [['Contract', short(CONTRACT)], ['New owner', W.address]] }))) return;
    await send([await op(pool, 'accept_owner', {})], 'Accept owner role');
  }
  // AB-221: a build that is not cleared for upload is neither announced nor sent (js/prepared-upload.js NOT_CLEARED).
  // Without that file nothing is.
  const cleared = sha => !!(window.AFPPrepared && window.AFPPrepared.mayUpload && window.AFPPrepared.mayUpload(sha));
  const mustBeCleared = (sha, name) => { if (!cleared(sha)) throw new Error(`The ${name} build on this site is not cleared for upload. Nothing was sent. Ask Claude for the next step.`); };
  // Baskets contract upgrade window (audit round 3): its own buttons, so the pool's are never pressed by mistake
  async function doBkAnnounce() {
    mustBeCleared(BASKETS_WASM_SHA256, 'Baskets');
    if (!CFG.baskets) throw new Error('This page does not know the Baskets contract.');
    if (!W.address || ((await bkC().functions.get_settings()).result || {}).owner !== W.address) throw new Error('Connect the Baskets owner wallet first.');
    if (!(await review({ title: 'Announce a Baskets code upgrade', intro: 'Public and on-chain. It names the new Baskets code (this site\'s build). ONE upload of exactly that code, paid by this wallet and signed by the Baskets contract key, is allowed: from 24 hours to 8 days after this (the Baskets contract running today allows it at once, within 24 hours). Press "Cancel Baskets upgrade" right after the upload.', rows: [['Contract', CFG.baskets], ['New code (sha256)', BASKETS_WASM_SHA256.slice(0, 16) + '...']], warn: 'This is the Baskets contract, not the pool. Only do this when you are about to upgrade it (Claude gives you the steps).' }))) return;
    // RUN 5 AB-123: Baskets v3 takes the new code's sha256 and the three flags (the v2 running today ignores them)
    await send([await op(bkC(), 'announce_upgrade', { code_sha256: b64url(BASKETS_WASM_SHA256), authorizes_call_contract: true, authorizes_transaction_application: true, authorizes_upload_contract: true })], 'Announce Baskets upgrade');
    await paintBk();
  }
  async function doBkCancel() {
    if (!CFG.baskets) throw new Error('This page does not know the Baskets contract.');
    if (!W.address || ((await bkC().functions.get_settings()).result || {}).owner !== W.address) throw new Error('Connect the Baskets owner wallet first.');
    if (!(await review({ title: 'Cancel the Baskets upgrade window', intro: 'Closes the Baskets upload window. No upload is possible until the next announcement.', rows: [['Contract', CFG.baskets]] }))) return;
    await send([await op(bkC(), 'cancel_upgrade', {})], 'Cancel Baskets upgrade');
    await paintBk();
  }
  // RUN 5 AB-124: Roadmap votes upgrade window, its own buttons (as Baskets)
  async function vtOwnerCheck() {
    if (!CFG.votes || !window.VOTES_ABI) throw new Error('This page does not know the Roadmap votes contract.');
    if (!W.address || ((await vtC().functions.get_settings()).result || {}).owner !== W.address) throw new Error('Connect the Roadmap votes owner wallet first.');
  }
  async function doVtAnnounce() {
    mustBeCleared(VOTES_WASM_SHA256, 'Roadmap votes');
    await vtOwnerCheck();
    if (!(await review({ title: 'Announce a Roadmap votes code upgrade', intro: 'Public and on-chain. It names the new Roadmap votes code (this site\'s build). ONE upload of exactly that code, paid by this wallet and signed by the Roadmap votes contract key, is allowed (the Roadmap votes contract running today allows it at once, within 24 hours; the new code waits 24 hours for later upgrades). Press "Cancel Roadmap votes upgrade" right after the upload.', rows: [['Contract', CFG.votes], ['New code (sha256)', VOTES_WASM_SHA256.slice(0, 16) + '...']], warn: 'This is the Roadmap votes contract, not the pool. Only do this when you are about to upgrade it (Claude gives you the steps).' }))) return;
    // RUN 5 AB-123: the fixed Votes takes the new code's sha256 and the three flags (the code running today ignores them)
    await send([await op(vtC(), 'announce_upgrade', { code_sha256: b64url(VOTES_WASM_SHA256), authorizes_call_contract: true, authorizes_transaction_application: true, authorizes_upload_contract: true })], 'Announce Roadmap votes upgrade');
    await paintVt();
  }
  async function doVtCancel() {
    await vtOwnerCheck();
    if (!(await review({ title: 'Cancel the Roadmap votes upgrade window', intro: 'Closes the Roadmap votes upload window. No upload is possible until the next announcement.', rows: [['Contract', CFG.votes]] }))) return;
    await send([await op(vtC(), 'cancel_upgrade', {})], 'Cancel Roadmap votes upgrade');
    await paintVt();
  }
  async function paintVt() {
    const el = $('vtUpNow'); if (!el || !CFG.votes || !window.VOTES_ABI) return;
    try {
      const up = (await vtC().functions.get_upgrade()).result || {}, a = Number(up.announced_at || 0);
      const open = !!a && Date.now() <= Number(up.allowed_until), from = Number(up.allowed_from || a);
      el.textContent = !open ? 'No Roadmap votes upgrade window open.' : Date.now() < from ? `Roadmap votes upgrade ANNOUNCED: upload allowed from ${new Date(from).toLocaleString()} to ${new Date(Number(up.allowed_until)).toLocaleString()}. Press "Cancel Roadmap votes upgrade" if you did not do this.` : `Roadmap votes upgrade window OPEN until ${new Date(Number(up.allowed_until)).toLocaleString()}. Press "Cancel Roadmap votes upgrade" unless you are uploading right now.`;
      $('vtCancel').disabled = !a;
      el.classList.toggle('open', open);
    } catch (e) { el.textContent = 'Could not read the Roadmap votes upgrade window just now.'; }
  }
  async function paintBk() {
    const el = $('bkUpNow'); if (!el || !CFG.baskets) return;
    try {
      const up = (await bkC().functions.get_upgrade()).result || {}, a = Number(up.announced_at || 0);
      const open = !!a && Date.now() <= Number(up.allowed_until);
      // RUN 5 AB-116: from Baskets v3 the upload waits 24 hours (allowed_from); v2 has no allowed_from (at once)
      const from = Number(up.allowed_from || a);
      el.textContent = !open ? 'No Baskets upgrade window open.' : Date.now() < from ? `Baskets upgrade ANNOUNCED: upload allowed from ${new Date(from).toLocaleString()} to ${new Date(Number(up.allowed_until)).toLocaleString()}. Press "Cancel Baskets upgrade" if you did not do this.` : `Baskets upgrade window OPEN until ${new Date(Number(up.allowed_until)).toLocaleString()}. Press "Cancel Baskets upgrade" unless you are uploading right now.`;
      $('bkCancel').disabled = !a;
      el.classList.toggle('open', open);
    } catch (e) { el.textContent = 'Could not read the Baskets upgrade window just now.'; }
  }
  async function doCancelUp() {
    if (!(await review({ title: 'Cancel the announced upgrade', intro: 'Closes the upload window. No upload is possible until the next announcement.', rows: [['Contract', short(CONTRACT)]] }))) return;
    await send([await op(pool, 'cancel_upgrade', {})], 'Cancel upgrade');
  }
  // AB-023: the owner wallet pays for code uploads. deploy.js builds the upload (payer = owner, signed by the contract
  // key) into a file; here the file is checked (js/prepared-upload.js), Kondor adds the owner's signature, the page
  // makes sure nothing in the transaction changed while signing, and sends it.
  // the transaction id rebuilt offline from the header fields and the operations themselves (all fields given: no node call)
  const rebuildTx = async t => { const h = t.header; return JSON.parse(JSON.stringify(await Transaction.prepareTransaction({ header: { chain_id: h.chain_id, rc_limit: h.rc_limit, nonce: h.nonce, payer: h.payer, ...(h.payee ? { payee: h.payee } : {}) }, operations: JSON.parse(JSON.stringify(t.operations)) }))); };
  const rebuildId = async t => (await rebuildTx(t)).id;
  // the pool code an upgrade may replace
  const POOL_UPGRADE_FROM = 'a8cf1a548de1750484714fa2d55fe87eaf651f336c5766f2a7dbde0800638c7f'; // v4, live on 17JXKT
  // the pool code build "Send prepared upgrade" accepts: v5 (AB-064 amount bound, AB-067 upgrade events name pool + owner, AB-065 direct calls + Share lock, AB-050 hold_token on owner fees, AB-094 block-time busy flag, AB-095 direct calls for every user action, AB-113 handover clears Share lock + limits) (contracts/pool/build/release/pool.wasm; a test checks it)
  const POOL_WASM_SHA256 = '42225548c29413c133120663e3281da04f4d2c5c216f3ff45d54c92e90294d33';
  // Baskets (audit round 3): the same flow for an upgrade of the Baskets contract (contracts/baskets/deploy.js upgrade)
  const bkC = () => new Contract({ id: CFG.baskets, abi: window.BASKETS_ABI, provider });
  const POOL_TARGET = () => ({ contract: CONTRACT, kinds: ['upgrade', 'reupload'], wasm: POOL_WASM_SHA256, name: 'pool', abi: JSON.stringify(window.POOL_ABI),
    // AB-218: as contracts/pool/deploy.js: an upgrade replaces only pool v4, a re-upload only this same build
    from: async what => { const want = what === 'reupload' ? POOL_WASM_SHA256 : POOL_UPGRADE_FROM; let live = ''; try { live = await liveCodeSha(CONTRACT); } catch (e) {} return live === want ? null : live ? `The live pool code (${live.slice(0, 16)}...) is not ${what === 'reupload' ? 'this build' : 'pool v4, the only code this upgrade was rehearsed from'}. Send Claude a screenshot.` : 'Could not read the live pool code fingerprint from the node. Try again in a minute.'; },
    window: async () => { const up = (await pool.functions.get_upgrade()).result || {}, now = Date.now(); return !!Number(up.announced_at || 0) && !up.cancelled && now >= Number(up.allowed_from) && now <= Number(up.allowed_until); },
    owner: async () => OWNER, announce: 'Announce upgrade' });
  // AB-091: a Baskets upgrade replaces only the live Baskets v2 code (the code the upgrade was rehearsed from), as in deploy.js
  const BASKETS_UPGRADE_FROM = '8931872a83f63bb9f8cef0e4562adbce85bc35357a1d733b861b5b6945edeb6a';
  // the koilib system read (get_contract_metadata) answers '0x1220<sha256>' on mainnet nodes (contract_meta_store has the ABI only)
  const liveCodeSha = async id => {
    const r = await provider.invokeGetContractMetadata(id);
    const v = (r && r.value) || {}, h = String(v.hash || '').replace(/^0x/i, '').toLowerCase().replace(/^1220(?=[0-9a-f]{64}$)/, '');
    // a record without a readable fingerprint is an unread answer, never "no code here"
    if (Object.keys(v).length && !/^[0-9a-f]{64}$/.test(h)) throw new Error('The node gave no readable code fingerprint.');
    return h;
  };
  const BASKETS_TARGET = () => ({ contract: CFG.baskets, kinds: ['baskets-upgrade'], wasm: BASKETS_WASM_SHA256, name: 'Baskets', abi: JSON.stringify(window.BASKETS_ABI),
    from: async () => { let live = ''; try { live = await liveCodeSha(CFG.baskets); } catch (e) {} return live === BASKETS_UPGRADE_FROM ? null : live ? `The live Baskets code (${live.slice(0, 16)}...) is not Baskets v2, the only code this upgrade was rehearsed from. Send Claude a screenshot.` : 'Could not read the live Baskets code fingerprint from the node. Try again in a minute.'; },
    window: async () => upWindowOpen((await bkC().functions.get_upgrade()).result || {}),
    owner: async () => ((await bkC().functions.get_settings()).result || {}).owner, announce: 'Announce Baskets upgrade' });
  // RUN 5 AB-124: the same flow for an in-place upgrade of the live Roadmap votes contract, only over the code set up on
  // 2026-12-06 (contracts/votes/deploy.js upgrade; rehearsed in integration/votes.js)
  const VOTES_UPGRADE_FROM = '129ef5a9cf7d9212b48e3443548718fb303ee8de580cfd948252060bbb659c2f';
  const vtC = () => new Contract({ id: CFG.votes, abi: window.VOTES_ABI, provider });
  const VOTES_TARGET = () => ({ contract: CFG.votes, kinds: ['votes-upgrade'], wasm: VOTES_WASM_SHA256, name: 'Roadmap votes', abi: JSON.stringify(window.VOTES_ABI),
    from: async () => { let live = ''; try { live = await liveCodeSha(CFG.votes); } catch (e) {} return live === VOTES_UPGRADE_FROM ? null : live ? `The live Roadmap votes code (${live.slice(0, 16)}...) is not the code set up on 2026-12-06, the only code this upgrade was rehearsed from. Send Claude a screenshot.` : 'Could not read the live Roadmap votes code fingerprint from the node. Try again in a minute.'; },
    window: async () => upWindowOpen((await vtC().functions.get_upgrade()).result || {}),
    owner: async () => ((await vtC().functions.get_settings()).result || {}).owner, announce: 'Announce Roadmap votes upgrade' });
  // RUN 5 AB-116: Baskets v3 and the fixed Votes open the upload only from allowed_from (24 hours after announcing);
  // the code running today answers no allowed_from (open at once)
  function upWindowOpen(up, now = Date.now()) {
    const a = Number(up.announced_at || 0);
    // (cancelled: only the pool's answer has it; Baskets and Votes clear announced_at instead)
    return !!a && !up.cancelled && now >= Number(up.allowed_from || a) && now <= Number(up.allowed_until || 0);
  }
  // AB-218: the live code is checked right before an owner upload too, before Kondor opens and again before sending
  const pinOps = ops => { if (!window.AFPCodePin) throw new Error('The code check did not load. Refresh the page. Nothing was sent.'); return window.AFPCodePin.check(provider, ops); };
  // AB-105 + AB-218: a set-up goes only onto a brand-new address; also read again after the wallet popup
  async function mustBeEmpty(id, name) {
    let live;
    try { live = await liveCodeSha(id); } catch (e) { throw new Error('Could not read that contract address from the node. Nothing was sent. Try again in a minute.'); }
    if (live) throw new Error(`There is already code at ${id}. A ${name} set-up only goes onto a brand-new address. Nothing was sent. Send Claude a screenshot.`);
  }
  async function doSendPrepared(fileObj, tgt = POOL_TARGET()) {
    if (!tgt.contract) throw new Error('This page does not know that contract.');
    if (!W.address || W.address !== OWNER || (await tgt.owner()) !== W.address) throw new Error('Connect the owner wallet first.');
    if (viaKV(W.address) || viaWC(W.address) || viaPS(W.address)) throw new Error('Sending a prepared upgrade needs the Kondor browser wallet (KOIN Vault, Pocket Signer and phone wallets can not add a signature to it).');
    if (W.busy) throw new Error('Another transaction is still in progress.');
    if (fileObj.size > 2e6) throw new Error('That file is too big to be a prepared upgrade.');
    const [nonce, chainId] = await Promise.all([provider.getNextNonce(W.address), provider.getChainId()]);
    const r = await window.AFPPrepared.checkPrepared(await fileObj.text(), { owner: W.address, contract: tgt.contract, kinds: tgt.kinds, name: tgt.name, nonce, chainId, rebuildId, wasmSha256: tgt.wasm, abi: tgt.abi });
    if (!r.ok) throw new Error('Not sent. ' + r.errors.join(' '));
    // the contract only accepts the upload inside the announced window: check before the owner signs (else mana is wasted)
    if (!(await tgt.window())) throw new Error(`Not sent. The upload window is not open: press "${tgt.announce}" first (then get a fresh file from deploy.js).`);
    if (tgt.from) { const bad = await tgt.from(r.file.what); if (bad) throw new Error('Not sent. ' + bad); }
    await pinOps(r.tx.operations);
    if (!(await review({ title: r.file.what === 'reupload' ? 'Send the prepared re-upload' : r.file.what === 'baskets-upgrade' ? 'Send the prepared Baskets upgrade' : r.file.what === 'votes-upgrade' ? 'Send the prepared Roadmap votes upgrade' : 'Send the prepared code upgrade', intro: 'This replaces the ' + tgt.name + ' contract\'s code with the code in the file. Compare the fingerprint with the one Claude gave you in chat: every character must match.', rows: r.rows, warn: 'Only send a file Claude gave you, right after "' + tgt.announce + '". If anything looks different, press Cancel.' }))) return;
    if (!(window.TermsGate && await window.TermsGate.beforeSend())) throw new Error('You need to agree to the Terms of Use before sending a transaction.');
    W.busy = true; renderAll();
    try {
      const tx = JSON.parse(JSON.stringify(r.tx)), id = tx.id, first = tx.signatures[0];
      toast('Check the Kondor popup to review and sign.', 'info', 8000);
      const maxRc = await provider.getAccountRc(W.address).catch(() => 0);
      if (!(Number(maxRc) > 0)) throw new Error('Could not read the owner wallet\'s mana from the node. Nothing was sent. Try again in a minute.');
      const signed = await kondor.getSigner(W.address).signTransaction(tx, plainAbis);
      // Kondor may only add the owner's signature, or re-set the mana limit; the operations (as encoded), network, nonce
      // and payer must stay exactly as checked above
      const c = await window.AFPPrepared.checkSigned(signed, r.tx, { rebuildTx, maxRc });
      if (!c.ok) throw new Error('The transaction changed while signing. Nothing was sent. ' + c.errors.join(' '));
      if (!c.direct) {
        // Kondor re-made the header (new id): the contract key must sign that final id. Save it for deploy.js send.
        const name = `${r.file.what}-tx-signed.json`;
        const blob = new Blob([JSON.stringify({ ...r.file, signed_by_owner: new Date().toISOString(), transaction: c.tx })], { type: 'application/json' });
        const a = document.createElement('a'); a.href = URL.createObjectURL(blob); a.download = name; document.body.appendChild(a); a.click();
        setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 5000);
        logAct({ t: Date.now(), label: 'Signed ' + r.file.what + ' saved (not sent)', id: signed.id, status: 'saved' });
        toast(`Signed and saved as ${name} in your Downloads (NOT sent yet). Now run the deploy.js send command Claude gave you.`, 'ok', 30000);
        return;
      }
      await pinOps(c.tx.operations);
      if (tgt.from) { const bad = await tgt.from(r.file.what); if (bad) throw new Error('Not sent. ' + bad); }
      const { receipt } = await provider.sendTransaction(c.tx, true);
      logAct({ t: Date.now(), label: 'Send prepared ' + r.file.what, id, status: 'sent' });
      if (receipt && receipt.reverted) { logAct({ id, status: 'reverted' }); throw new Error('The chain refused the upload (reverted). The contract did not change. Send Claude this message.'); }
      const got = window.AFPSignedCheck ? await window.AFPSignedCheck.landed(provider, id) : { state: 'unknown' };
      if (got.state === 'reverted') { logAct({ id, status: 'reverted' }); throw new Error('The chain refused the upload (reverted). The contract did not change. Send Claude this message.'); }
      if (got.state === 'kept') { logAct({ id, status: 'confirmed' }); toast('Upload confirmed. Now run the deploy.js confirm command Claude gave you.', 'ok', 15000); }
      else { logAct({ id, status: 'sent (not yet confirmed)' }); toast('Sent, but not confirmed yet. Run the deploy.js confirm command in a minute, and do not send it again before that.', 'info', 15000); }
      await refresh();
    } catch (e) {
      const msg = String(e && e.message || e);
      if (/reject|denied|cancel/i.test(msg)) throw new Error('You rejected the transaction in Kondor. Nothing was sent.');
      throw e;
    } finally { W.busy = false; renderAll(); }
  }
  // Baskets contract set-up (one time): contracts/baskets/deploy.js prepares ONE transaction (upload + initialize, paid by
  // the owner wallet, signed by the new contract key). The page rebuilds both operations itself and refuses the file
  // unless they match exactly: the owner wallet, the official vUSDT, the site's fee wallet (CFG.feeTo, Carl's choice
  // 3 Dec 2026) and Carl's settings (10 vUSDT a week, 50 at once, 1 vUSDT request fee).
  const BASKETS_SETTINGS = { price_per_week: '1000000000', max_active: 50, request_fee: '100000000' };
  // the fingerprint of contracts/baskets/build/release/baskets.wasm: initialize RUNS inside a transaction the owner wallet
  // signs, so only this exact code may be set up from here (a test checks it against the build)
  const BASKETS_WASM_SHA256 = '461d208720091db25f825c86ec65f61104247b9289f29de4edc96c29faf659b6';
  const basketsOps = (contract, bytecodeB64) => window.AFPPrepared.basketsSetupOps(Contract, window.BASKETS_ABI, contract, bytecodeB64,
    { owner: W.address, pay_token: window.OFFICIAL_TOKENS.koinos.find(t => t.sym === 'vUSDT').id, fee_to: CFG.feeTo, ...BASKETS_SETTINGS });
  async function doSendBaskets(fileObj) {
    if (!W.address || W.address !== OWNER) throw new Error('Connect the owner wallet first.');
    if (viaKV(W.address) || viaWC(W.address) || viaPS(W.address)) throw new Error('Sending the Baskets setup needs the Kondor browser wallet (KOIN Vault, Pocket Signer and phone wallets can not add a signature to it).');
    if (W.busy) throw new Error('Another transaction is still in progress.');
    if (!window.BASKETS_ABI || !window.OFFICIAL_TOKENS || !window.OFFICIAL_TOKENS.koinos.some(t => t.sym === 'vUSDT')) throw new Error('This page could not load the Baskets contract description or the token list. Reload and try again.');
    if (fileObj.size > 2e6) throw new Error('That file is too big to be a Baskets setup file.');
    const [nonce, chainId] = await Promise.all([provider.getNextNonce(W.address), provider.getChainId()]);
    const r = await window.AFPPrepared.checkPreparedBaskets(await fileObj.text(), { owner: W.address, feeTo: CFG.feeTo, payToken: window.OFFICIAL_TOKENS.koinos.find(t => t.sym === 'vUSDT').id, settings: BASKETS_SETTINGS, wasmSha256: BASKETS_WASM_SHA256, nonce, chainId, rebuildId, expectedOps: basketsOps });
    if (!r.ok) throw new Error('Not sent. ' + r.errors.join(' '));
    await mustBeEmpty(r.file.contract, 'Baskets'); // AB-218, as doSendFrozen (AB-105)
    if (!(await review({ title: 'Set up the Baskets contract', intro: 'This uploads the Baskets contract and sets it up in one transaction. Compare the fingerprint with the one Claude gave you in chat: every character must match.', rows: r.rows, warn: 'Only send a file Claude gave you. If anything looks different, press Cancel.' }))) return;
    if (!(window.TermsGate && await window.TermsGate.beforeSend())) throw new Error('You need to agree to the Terms of Use before sending a transaction.');
    W.busy = true; renderAll();
    try {
      const tx = JSON.parse(JSON.stringify(r.tx)), id = tx.id;
      toast('Check the Kondor popup to review and sign.', 'info', 8000);
      const maxRc = await provider.getAccountRc(W.address).catch(() => 0);
      if (!(Number(maxRc) > 0)) throw new Error('Could not read the owner wallet\'s mana from the node. Nothing was sent. Try again in a minute.');
      const abis = { ...plainAbis, [r.file.contract]: JSON.parse(JSON.stringify(window.BASKETS_ABI)) };
      const signed = await kondor.getSigner(W.address).signTransaction(tx, abis);
      const c = await window.AFPPrepared.checkSigned(signed, r.tx, { rebuildTx, maxRc });
      if (!c.ok) throw new Error('The transaction changed while signing. Nothing was sent. ' + c.errors.join(' '));
      if (!c.direct) {
        // Kondor re-made the header (new id): the contract key must sign that final id. Save it for deploy.js send.
        const name = 'baskets-deploy-tx-signed.json';
        const blob = new Blob([JSON.stringify({ ...r.file, signed_by_owner: new Date().toISOString(), transaction: c.tx })], { type: 'application/json' });
        const a = document.createElement('a'); a.href = URL.createObjectURL(blob); a.download = name; document.body.appendChild(a); a.click();
        setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 5000);
        logAct({ t: Date.now(), label: 'Signed Baskets setup saved (not sent)', id: signed.id, status: 'saved' });
        toast(`Signed and saved as ${name} in your Downloads (NOT sent yet). Now run the deploy.js send command Claude gave you.`, 'ok', 30000);
        return;
      }
      await mustBeEmpty(r.file.contract, 'Baskets'); // still empty after the wallet popup
      const { receipt } = await provider.sendTransaction(c.tx, true);
      logAct({ t: Date.now(), label: 'Send Baskets setup', id, status: 'sent' });
      if (receipt && receipt.reverted) { logAct({ id, status: 'reverted' }); throw new Error('The chain refused it (reverted). Nothing was set up. Send Claude this message.'); }
      const got = window.AFPSignedCheck ? await window.AFPSignedCheck.landed(provider, id) : { state: 'unknown' };
      if (got.state === 'reverted') { logAct({ id, status: 'reverted' }); throw new Error('The chain refused it (reverted). Nothing was set up. Send Claude this message.'); }
      if (got.state === 'kept') { logAct({ id, status: 'confirmed' }); toast('Sent. Now run the deploy.js confirm command Claude gave you.', 'ok', 15000); }
      else { logAct({ id, status: 'sent (not yet confirmed)' }); toast('Sent, but not confirmed yet. Run the deploy.js confirm command in a minute, and do not send it again before that.', 'info', 15000); }
    } catch (e) {
      const msg = String(e && e.message || e);
      if (/reject|denied|cancel/i.test(msg)) throw new Error('You rejected the transaction in Kondor. Nothing was sent.');
      throw e;
    } finally { W.busy = false; renderAll(); }
  }
  // Roadmap votes contract set-up (one time): contracts/votes/deploy.js prepares ONE transaction (paid by the owner
  // wallet, signed by the new contract key): the upload with all three permission flags on plus initialize (this wallet
  // becomes owner). The page only sends the exact committed build with its own ABI (js/prepared-upload.js
  // checkPreparedVotes; a test checks the fingerprint).
  const VOTES_WASM_SHA256 = '8af19e6844b91bb96f3c9a4b92b371c085fdf3d9e950238c4e44e05201237a4e';
  // AB-049: only items the owner opened accept votes. Opening = set_rule(item, mode 0: one wallet, one vote), owner
  // only, once per item: its rule is fixed from then on (AB-200; the contract refuses a second one)
  async function doVtOpen() {
    if (!CFG.votes || !window.VOTES_ABI) throw new Error('This page does not know the Roadmap votes contract.');
    const item = String(($('vtItem') || {}).value || '').trim();
    if (!/^[a-z0-9-]{1,32}$/.test(item)) throw new Error('The item id must be 1 to 32 characters: a-z, 0-9 and -.');
    const vc = new Contract({ id: CFG.votes, abi: JSON.parse(JSON.stringify(window.VOTES_ABI)), provider });
    if (!W.address || ((await vc.functions.get_settings()).result || {}).owner !== W.address) throw new Error('Connect the Roadmap votes owner wallet first.');
    const t = (((await vc.functions.get_tallies({ ids: [item] })).result || {}).tallies || [])[0] || {};
    if (t.open) throw new Error('That item is already open for votes.');
    if (!(await review({ title: 'Open a Roadmap item for votes', intro: 'From now on every wallet can vote once on this item (one wallet, one vote). Votes are public and advisory.', rows: [['Item', item], ['Contract', CFG.votes]] }))) return;
    await send([await op(vc, 'set_rule', { item, mode: 0 })], 'Open Roadmap item: ' + item);
  }
  // Liquidity lock contract set-up (one time), the same way: contracts/sharelock/deploy.js prepares ONE transaction
  // (paid by the owner wallet, signed by the new contract key): the upload with all three flags on plus initialize with
  // this site's pool contract. The lock has no owner and its code can never change (js/prepared-upload.js
  // checkPreparedSharelock; a test checks the fingerprint).
  const SHARELOCK_WASM_SHA256 = '6909c35315e0052f9d08ce0e635ee5eaea796013b19548fd0e51ee1b21ff00b1';
  // Offer board set-up (one time, Escrow swap + Cross-chain swap pages), the same way: contracts/offers/deploy.js; the
  // upload with all three flags on plus initialize with the 1 vUSDT listing fee to the fee wallet. No owner. The page
  // only sends the exact committed build (js/p2p-board.js names the same fingerprint; a test checks both).
  const OFFERS_WASM_SHA256 = '83959847db9e119451b97a11e729ce05cccd80f65ed7a075f94a17217fae1e9a';
  // Escrow set-up (one time, Escrow swap page), the same way: contracts/escrow/deploy.js; the upload with all three flags
  // on plus initialize with the connected owner wallet and the published fee settings (AB-263). The script also refuses
  // a key that was ever used (AB-264) and reads everything back afterwards. js/escrow-page.js names the same fingerprint.
  const ESCROW_WASM_SHA256 = '911fe25bca4ee81688f05eb1d098f33afd8c59b79d889b65aee1a113441d2773';
  const FROZEN_SETUP = {
    escrow: { name: 'escrow', abi: () => window.ESCROW_ABI, get sha() { return ESCROW_WASM_SHA256; }, file: 'escrow-deploy-tx-signed.json',
      check: (t, w) => window.AFPPrepared.escrow.check(t, w, window.ESCROW_ABI), ops: (abi, c, b, owner) => window.AFPPrepared.escrowSetupOps(Contract, abi, c, b, owner),
      title: 'Set up the escrow', intro: 'This uploads the escrow contract for the Escrow swap page and makes this wallet its owner. New code later needs this wallet, a public 24-hour notice AND the contract key.' },
    offers: { name: 'offer board', abi: () => window.OFFERS_ABI, sha: OFFERS_WASM_SHA256, file: 'offers-deploy-tx-signed.json',
      check: (t, w) => window.AFPPrepared.checkPreparedOffers(t, w), ops: (abi, c, b) => window.AFPPrepared.offersSetupOps(Contract, abi, c, b),
      title: 'Set up the offer board', intro: 'This uploads the offer board for the Escrow swap and Cross-chain swap pages. Each listing will cost 1 vUSDT, paid to the A Few Pools fee wallet. Nobody owns the board and its code can never be replaced. This wallet only pays the mana.' },
    votes: { name: 'Roadmap votes', abi: () => window.VOTES_ABI, sha: VOTES_WASM_SHA256, file: 'votes-deploy-tx-signed.json',
      check: (t, w) => window.AFPPrepared.checkPreparedVotes(t, w), ops: (abi, c, b, owner) => window.AFPPrepared.votesSetupOps(Contract, abi, c, b, owner),
      title: 'Set up the Roadmap votes contract', intro: 'This uploads the Roadmap votes contract and makes this wallet its owner. New code later needs this wallet AND the contract key.' },
    sharelock: { name: 'liquidity lock', abi: () => window.SHARELOCK_ABI, sha: SHARELOCK_WASM_SHA256, file: 'sharelock-deploy-tx-signed.json',
      check: (t, w) => window.AFPPrepared.checkPreparedSharelock(t, w), ops: (abi, c, b) => window.AFPPrepared.sharelockSetupOps(Contract, abi, c, b, CFG.contract),
      title: 'Set up the liquidity lock contract', intro: 'This uploads the liquidity lock contract for this site\'s pool contract. It has no owner and its code can never change: nobody, not even you, can take locked shares out early (as long as the pool contract itself is not upgraded). This wallet only pays the mana.' },
    // the swap lock (Cross-chain swap page). SWITCHED OFF in js/prepared-upload.js (SWAPLOCK_CLEARED) until its audit is
    // finished; the pinned build and all its checks are there too
    swaplock: { name: 'swap lock', abi: () => window.SWAPLOCK_ABI, get sha() { return window.AFPPrepared.swaplock.sha; }, file: 'swaplock-deploy-tx-signed.json',
      check: (t, w) => window.AFPPrepared.swaplock.check(t, w, window.SWAPLOCK_ABI, CFG), ops: (abi, c, b) => window.AFPPrepared.swaplock.ops(Contract, abi, c, b, CFG),
      title: 'Set up the swap lock', intro: 'This uploads the Koinos swap lock for the Cross-chain swap page. Nobody owns it, and its code, fee wallet, fee, cap and coins can NEVER be changed afterwards. This wallet only pays the mana.' },
  };
  // off as well when js/prepared-upload.js did not load: this runs for every visitor at start-up and must never throw
  const swaplockOn = () => { const s = window.AFPPrepared && window.AFPPrepared.swaplock; return !!(s && s.shown(CFG)); };
  const doSendSwaplock = fileObj => {
    if (!swaplockOn()) throw new Error('The swap lock set-up is switched off. Nothing was sent.');
    return doSendFrozen('swaplock', fileObj);
  };
  const doSendVotes = fileObj => doSendFrozen('votes', fileObj);
  const escrowSetupOn = () => { const s = window.AFPPrepared && window.AFPPrepared.escrow; return !!(s && s.shown(CFG)); }; // as swaplockOn
  const doSendEscrow = fileObj => {
    if (!escrowSetupOn()) throw new Error('The escrow set-up is switched off. Nothing was sent.');
    return doSendFrozen('escrow', fileObj);
  };
  const doSendOffers = fileObj => doSendFrozen('offers', fileObj);
  const doSendSharelock = fileObj => doSendFrozen('sharelock', fileObj);
  async function doSendFrozen(kind, fileObj) {
    const K = FROZEN_SETUP[kind];
    if (!W.address || W.address !== OWNER) throw new Error('Connect the owner wallet first.');
    if (viaKV(W.address) || viaWC(W.address) || viaPS(W.address)) throw new Error(`Sending the ${K.name} setup needs the Kondor browser wallet (KOIN Vault, Pocket Signer and phone wallets can not add a signature to it).`);
    if (W.busy) throw new Error('Another transaction is still in progress.');
    const ABI = K.abi();
    if (!ABI) throw new Error(`This page could not load the ${K.name} contract description. Reload and try again.`);
    if (fileObj.size > 2e6) throw new Error(`That file is too big to be a ${K.name} setup file.`);
    const [nonce, chainId] = await Promise.all([provider.getNextNonce(W.address), provider.getChainId()]);
    const owner = W.address;
    const expectedOps = (contract, bytecodeB64) => K.ops(ABI, contract, bytecodeB64, owner);
    const r = await K.check(await fileObj.text(), { owner, pool: CFG.contract, wasmSha256: K.sha, nonce, chainId, rebuildId, expectedOps });
    if (!r.ok) throw new Error('Not sent. ' + r.errors.join(' '));
    // AB-105: a set-up goes only onto a brand-new address. Whoever held the contract key could have uploaded other code
    // there first and left records in its storage; the read must answer, and any code there stops the send.
    let liveCode;
    try { liveCode = await liveCodeSha(r.file.contract); } catch (e) { throw new Error('Could not read that contract address from the node. Nothing was sent. Try again in a minute.'); }
    if (liveCode) throw new Error(`There is already code at ${r.file.contract}. A ${K.name} set-up only goes onto a brand-new address. Nothing was sent. Send Claude a screenshot.`);
    if (!(await review({ title: K.title, intro: K.intro + ' Compare the fingerprint with the one Claude gave you in chat: every character must match.', rows: r.rows, warn: 'Only send a file Claude gave you. If anything looks different, press Cancel.' }))) return;
    if (!(window.TermsGate && await window.TermsGate.beforeSend())) throw new Error('You need to agree to the Terms of Use before sending a transaction.');
    W.busy = true; renderAll();
    try {
      const tx = JSON.parse(JSON.stringify(r.tx)), id = tx.id;
      toast('Check the Kondor popup to review and sign.', 'info', 8000);
      const maxRc = await provider.getAccountRc(W.address).catch(() => 0);
      if (!(Number(maxRc) > 0)) throw new Error('Could not read the owner wallet\'s mana from the node. Nothing was sent. Try again in a minute.');
      const abis = { ...plainAbis, [r.file.contract]: JSON.parse(JSON.stringify(ABI)) };
      const signed = await kondor.getSigner(W.address).signTransaction(tx, abis);
      const c = await window.AFPPrepared.checkSigned(signed, r.tx, { rebuildTx, maxRc });
      if (!c.ok) throw new Error('The transaction changed while signing. Nothing was sent. ' + c.errors.join(' '));
      if (!c.direct) {
        // Kondor re-made the header (new id): the contract key must sign that final id. Save it for deploy.js send.
        const name = K.file;
        const blob = new Blob([JSON.stringify({ ...r.file, signed_by_owner: new Date().toISOString(), transaction: c.tx })], { type: 'application/json' });
        const a = document.createElement('a'); a.href = URL.createObjectURL(blob); a.download = name; document.body.appendChild(a); a.click();
        setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 5000);
        logAct({ t: Date.now(), label: `Signed ${K.name} setup saved (not sent)`, id: signed.id, status: 'saved' });
        toast(`Signed and saved as ${name} in your Downloads (NOT sent yet). Now run the deploy.js send command Claude gave you.`, 'ok', 30000);
        return;
      }
      await mustBeEmpty(r.file.contract, K.name); // still empty after the wallet popup
      const { receipt } = await provider.sendTransaction(c.tx, true);
      logAct({ t: Date.now(), label: `Send ${K.name} setup`, id, status: 'sent' });
      if (receipt && receipt.reverted) { logAct({ id, status: 'reverted' }); throw new Error('The chain refused it (reverted). Nothing was set up. Send Claude this message.'); }
      const got = window.AFPSignedCheck ? await window.AFPSignedCheck.landed(provider, id) : { state: 'unknown' };
      if (got.state === 'reverted') { logAct({ id, status: 'reverted' }); throw new Error('The chain refused it (reverted). Nothing was set up. Send Claude this message.'); }
      if (got.state === 'kept') { logAct({ id, status: 'confirmed' }); toast('Sent. Now run the deploy.js confirm command Claude gave you.', 'ok', 15000); }
      else { logAct({ id, status: 'sent (not yet confirmed)' }); toast('Sent, but not confirmed yet. Run the deploy.js confirm command in a minute, and do not send it again before that.', 'info', 15000); }
    } catch (e) {
      const msg = String(e && e.message || e);
      if (/reject|denied|cancel/i.test(msg)) throw new Error('You rejected the transaction in Kondor. Nothing was sent.');
      throw e;
    } finally { W.busy = false; renderAll(); }
  }
  function renderFees() {
    renderFeeSettings(); renderV2();
    const rows = POOLS.filter(p => p.ofA || p.ofB);
    $('feeBody').innerHTML = rows.length ? rows.map(p => `<tr><td>${esc(p.A)}/${esc(p.B)}</td><td>${fmt(fromRaw(p.ofA, T[p.A].dec), 6)} ${p.A} · ${fmt(fromRaw(p.ofB, T[p.B].dec), 6)} ${p.B}</td><td><button class="btn small" data-claim="${esc(p.A)}/${esc(p.B)}">Claim</button>${V5 && p.ofA && p.ofB ? ` <button class="btn small" data-claim="${esc(p.A)}/${esc(p.B)}" data-hold="${esc(p.B)}" title="Claim ${esc(p.A)} only; the ${esc(p.B)} fees stay owed in the pool (for a token that can't move)">${esc(p.A)} only</button> <button class="btn small" data-claim="${esc(p.A)}/${esc(p.B)}" data-hold="${esc(p.A)}" title="Claim ${esc(p.B)} only; the ${esc(p.A)} fees stay owed in the pool (for a token that can't move)">${esc(p.B)} only</button>` : ''}</td></tr>`).join('')
      : '<tr><td class="empty">No fees waiting yet.</td></tr>';
    $('feeAll').hidden = rows.length < 2;
  }

  // ---------- swap ----------
  // ---------- liquidity ----------
  // shares an empty pool mints for a first deposit of a and b (the contract: floor(sqrt(a*b)) - 1000 locked shares)
  const isqrt = n => { if (n < 2n) return n; let x = n, y = (x + 1n) / 2n; while (y < x) { x = y; y = (x + n / x) / 2n; } return x; };
  const firstShares = (a, b) => { const r = isqrt(a * b); return r > 1000n ? r - 1000n : 0n; };
  // how far a pool price is from the market price, in % (0 when either is unknown)
  const priceGapPct = (pool, market) => (pool > 0 && market > 0 ? Math.abs(pool / market - 1) * 100 : 0);
  const selPool = () => { const [a, b] = ($('lPool').value || '/').split('/'); return findPool(a, b); };
  let LEDIT = 'a'; // which amount you typed last; the other one is worked out from it
  function addState() {
    const p = selPool(); if (!p) return null;
    let a = toRaw($('lA').value, T[p.A].dec), b = toRaw($('lB').value, T[p.B].dec);
    const first = p.total === 0n;
    if (!first) {
      if (LEDIT === 'b') a = p.rb ? b * p.ra / p.rb : 0n; // typed the second token: match the first to the pool ratio
      else b = p.ra ? a * p.rb / p.ra : 0n;
    }
    const minted = first ? firstShares(a, b) : (() => { const sA = a * p.total / p.ra, sB = b * p.total / p.rb; return sA < sB ? sA : sB; })();
    // first deposit: exactly what an EMPTY pool mints (sqrt(a*b) - 1000). If someone deposits first, far fewer
    // shares would be minted and the transaction cancels instead of filling at their price.
    return { p, a, b, first, minted, minShares: first ? minted : minted * (10000n - slipBps()) / 10000n };
  }
  function renderAdd() {
    $('lZTok').hidden = !zapOn();
    if (zapOn()) return renderZap();
    $('lBField').hidden = false;
    const p = selPool();
    $('lALbl').textContent = p ? `${p.A} amount` : 'Amount';
    $('lBLbl').textContent = p ? `${p.B} amount` : 'Amount';
    const s = addState();
    const go = $('lGo');
    if (!CONTRACT || !s) { go.textContent = CONTRACT ? 'Choose a pool' : 'Opening soon'; go.disabled = true; return; }
    $('lB').readOnly = false;
    const show = (raw, sym) => (raw ? rawStr(raw, T[sym].dec) : '');
    if (!s.first) { // fill the box you didn't type in
      if (LEDIT === 'b') { if (document.activeElement !== $('lA')) $('lA').value = $('lB').value ? show(s.a, s.p.A) : ''; }
      else if (document.activeElement !== $('lB')) $('lB').value = $('lA').value ? show(s.b, s.p.B) : '';
    }
    // first deposit: filled at the price read from the chain (AB-112: pool reserves in KOIN, never the KoinDX API)
    const pa = pxOf(s.p.A), pb = pxOf(s.p.B), ref = chainRatio(s.p.A, s.p.B);
    if (s.first && ref > 0) {
      const fix = (x, d) => x.toFixed(d).replace(/\.?0+$/, '');
      if (LEDIT === 'a' && document.activeElement !== $('lB') && $('lA').value) {
        const v = fix(parseFloat($('lA').value) * ref, T[s.p.B].dec);
        if (v !== $('lB').value) { $('lB').value = v; return renderAdd(); }
      } else if (LEDIT === 'b' && document.activeElement !== $('lA') && $('lB').value) {
        const v = fix(parseFloat($('lB').value) / ref, T[s.p.A].dec);
        if (v !== $('lA').value) { $('lA').value = v; return renderAdd(); }
      }
    }
    const usdA = s.a && pa ? fromRaw(s.a, T[s.p.A].dec) * pa : 0, usdB = s.b && pb ? fromRaw(s.b, T[s.p.B].dec) * pb : 0;
    $('lBNote').textContent = s.first
      ? (ref > 0 ? `First deposit sets the price: filled at the price in the pools on chain (1 ${s.p.A} = ${fmt(ref, 8)} ${s.p.B})` : 'First deposit sets the price (no price on chain to compare with)')
      : 'Matched to the pool ratio';
    if (usdA || usdB) $('lABal').textContent += `  ·  about ${usd(usdA)} + ${usd(usdB)}`;
    $('lABal').textContent = W.address ? `Balance: ${fmt(fromRaw(W.bal[s.p.A] || 0n, T[s.p.A].dec), 6)}` : '';
    $('lBBal').textContent = W.address ? `Balance: ${fmt(fromRaw(W.bal[s.p.B] || 0n, T[s.p.B].dec), 6)}` : '';
    const share = s.minted && s.p.total ? Number(s.minted) / Number(s.p.total + s.minted) * 100 : (s.first ? 100 : 0);
    $('lInfo').innerHTML = s.a && s.b ? `<span>Your share of the pool</span><b>${fmt(share, 2)}%</b><span>LP fee share on</span><b>${+(s.p.fee / 100 * (1 - (s.p.os ?? 1000) / 10000)).toFixed(4)}% of every trade (pool fee minus the ${(s.p.os ?? 1000) / 100}% owner share), shared by LPs</b>` : '';
    let label = 'Add liquidity', ok = true;
    if (!s.a || !s.b) { label = 'Enter amounts'; ok = false; }
    else if (s.first && !s.minShares) { label = 'First deposit too small'; ok = false; }
    else if (W.address && ((W.bal[s.p.A] || 0n) < s.a || (W.bal[s.p.B] || 0n) < s.b)) { label = 'Not enough balance'; ok = false; }
    else if (!W.address) label = 'Connect wallet';
    go.textContent = label; go.disabled = !ok || W.busy;
  }
  // Launched pairs (a token that is not a site token): while the pool is empty or holds only dust, liquidity goes in
  // through the Launch a pair page, which applies the minimum and the required lock (js/launch.js). Not only the
  // first deposit: a dust first deposit made outside the site must not open the pool to unlocked liquidity (AB-071).
  // The owner and A Few Pools' own wallets (js/launch-rules.js OWN_WALLETS) may still fund any pool here. A pool the owner
  // made for itself (ownerOpened) is no launch: open to all.
  function launchGuard(p, first) {
    if (window.AFPLaunch && window.AFPLaunch.ownWallet && window.AFPLaunch.ownWallet(W.address)) return;
    if (ownerOpened(p)) return; // A Few Pools' own pool: anyone may add, the first deposit too, with no minimum and no lock (Carl, 2026-12-31)
    if (W.address !== OWNER && isLaunchPair(p) && (first || isDust(p))) throw new Error('This is a launch pool: its first liquidity is added on the Launch a pair page (launch.html), which applies the minimum and the lock rules. Nothing was sent.');
    if (W.address !== OWNER && notLocked(p)) throw new Error('This launch pool is not locked: its liquidity was added without the lock the launch rules require (' + lockState(p).reason + ') Its launcher could take that liquidity out at any time, so the site does not add to it or trade through it. Nothing was sent.');
  }
  // Only A Few Pools' own wallets get past launchGuard with a launch pool that is not open yet. Anyone can make its first
  // deposit straight on the contract, at any price, and that pool may then be its own only market price: so always say it.
  function unopenedWarn(p) {
    if (!p || !(p.total > 0n) || !guardedLaunch(p)) return '';
    const at = fromRaw(p.rb, T[p.B].dec) / fromRaw(p.ra, T[p.A].dec);
    return `This pool is not open yet, but it already holds ${fmt(fromRaw(p.ra, T[p.A].dec), 8)} ${p.A} and ${fmt(fromRaw(p.rb, T[p.B].dec), 8)} ${p.B} (1 ${p.A} = ${fmt(at, 8)} ${p.B}). If you did not make that first deposit yourself, someone else chose this price, and at a wrong price traders buy the cheap side out of your deposit. Go on only if you know the price is right.`;
  }
  // A pool A Few Pools opened has no minimum, so it can be tiny and still be its token's only price here. Compare it with a
  // price that has at least SETTINGS.refDepthKoin (js/launch-rules.js) KOIN behind it; without one, say so. (full: the far-off text too, for the
  // one-token deposit; the two-token form has its own.) Call loadChainKoin first.
  function ownPoolWarn(p, full) {
    if (!ownerOpened(p) || !(p.total > 0n)) return '';
    const at = fromRaw(p.rb, T[p.B].dec) / fromRaw(p.ra, T[p.A].dec), ref = chainRatio(p.A, p.B), here = `1 ${p.A} = ${fmt(at, 8)} ${p.B}`;
    if (!(ref > 0) || !(Math.min(CHAIN_DEPTH[p.A] || 0, CHAIN_DEPTH[p.B] || 0) >= window.AFPLaunch.SETTINGS.refDepthKoin)) return `No large enough pool could be read from the chain to compare this pool's price with (${here}). Check the price yourself before you send: at a wrong price traders buy the cheap side out of your deposit.`;
    const gap = priceGapPct(at, ref);
    return full && gap > 10 ? `This pool's price (${here}) is ${fmt(gap, 0)}% away from the market price on chain (${fmt(ref, 8)} ${p.B}). Traders would buy the cheap side from your deposit until the price matches.` : '';
  }
  // AB-146(3): set a token's allowance to the pool back to 0 at the end of a deposit (same transaction)
  const unapprove = sym => op(token(sym), 'approve', { owner: W.address, spender: CONTRACT, value: '0' });
  async function doAdd() {
    if (zapOn()) return doZap();
    if (!(await ensureConnected())) return;
    await upgradeCheck('pool'); // AB-099
    const who = W.address;
    const s = addState();
    if (s.first) {
      if (!s.minShares) throw new Error('First deposit too small: sqrt(amount A x amount B) must be above 1,000.');
      const now = (await pool.functions.get_pool({ token_a: T[s.p.A].id, token_b: T[s.p.B].id })).result || {};
      if (BigInt(now.total_shares || 0) > 0n) { await refresh(); throw new Error('Someone has deposited into this pool since the page loaded, so it is no longer empty. The page has been refreshed: check the price and try again.'); }
    }
    launchGuard(s.p, s.first);
    // an empty pool can be opened by the owner with no deposit; then anyone's first deposit sets the price, and a
    // dust first deposit at a silly price is possible. Warn when the price you would add at is far from the market.
    // AB-112: the reference is read from the chain right now, in KOIN (pool reserves: ours, and KoinDX's through
    // KoinPrice), never the KoinDX API, and it works with or without a dollar price for KOIN
    try { await loadChainKoin(); } catch (e) { /* keeps the last chain read */ }
    const ref = chainRatio(s.p.A, s.p.B);
    const at = s.first ? fromRaw(s.b, T[s.p.B].dec) / fromRaw(s.a, T[s.p.A].dec) : fromRaw(s.p.rb, T[s.p.B].dec) / fromRaw(s.p.ra, T[s.p.A].dec);
    const gap = ref > 0 ? priceGapPct(at, ref) : 0;
    const noRef = s.first && !(ref > 0) ? `No price for ${s.p.A} against ${s.p.B} could be read from the chain to compare with: check the starting price (1 ${s.p.A} = ${fmt(at, 8)} ${s.p.B}) yourself before you send.` : '';
    const warn = noRef || (gap > 10 ? `This ${s.first ? 'starting' : 'pool'} price (1 ${s.p.A} = ${fmt(at, 8)} ${s.p.B}) is ${fmt(gap, 0)}% away from the market price on chain (${fmt(ref, 8)} ${s.p.B}). ` +
      (s.first ? 'Traders would buy the cheap side from your deposit until the price matches. Use the market price unless you are sure.'
        : 'Traders would buy the cheap side from your deposit until the price matches. If the pool is tiny, a small swap first can bring its price back to the market, then add.') : '');
    const early = unopenedWarn(s.p) || ownPoolWarn(s.p);
    const ok = await review({
      warn,
      title: `Add liquidity to ${s.p.A}/${s.p.B}`, intro: s.first ? 'This is the first deposit: it sets the starting price. 1,000 tiny shares are locked forever (standard protection).' : 'Amounts follow the pool\'s current ratio.',
      rows: [[s.p.A, fmt(fromRaw(s.a, T[s.p.A].dec), 8)], [s.p.B, fmt(fromRaw(s.b, T[s.p.B].dec), 8)], ['Minimum shares', s.minShares.toString()]],
      ...(early ? { warn: [early, warn].filter(Boolean).join(' ') } : {}),
    });
    if (!ok) return;
    if (W.address !== who) throw new Error('You switched wallets while the review box was open. Nothing was sent.');
    const ops = [
      await op(token(s.p.A), 'approve', { owner: W.address, spender: CONTRACT, value: s.a.toString() }),
      await op(token(s.p.B), 'approve', { owner: W.address, spender: CONTRACT, value: s.b.toString() }),
      await op(pool, 'add_liquidity', { from: W.address, token_a: T[s.p.A].id, token_b: T[s.p.B].id, amount_a: s.a.toString(), amount_b: s.b.toString(), min_shares: s.minShares.toString() }),
      // AB-146(3): the pool takes only the ratio amounts; no allowance to the (upgradeable) pool is left behind
      await unapprove(s.p.A), await unapprove(s.p.B),
    ];
    await send(ops, `Add liquidity ${s.p.A}/${s.p.B}`);
  }
  // ---------- one-token deposit ("zap") ----------
  // Swap the right part of one token for the other in the same pool, then add both: one transaction.
  // The swap moves the price a little, so the split is solved for the pool's state after the swap.
  const zapOn = () => $('lZap').checked;
  function zapState() {
    const p = selPool(); if (!p || !p.total || !p.ra || !p.rb) return null;
    const inSym = $('lZTok').value === p.B ? p.B : p.A, outSym = inSym === p.A ? p.B : p.A;
    const X = toRaw($('lA').value, T[inSym].dec);
    if (!X) return { p, inSym, outSym, X: 0n };
    const rin = inSym === p.A ? p.ra : p.rb, rout = inSym === p.A ? p.rb : p.ra;
    const f = p.fee / 10000, r = Number(rin), x = Number(X);
    // classic single-sided split for x*y=k with fee f
    let sw = (Math.sqrt(r * (r * (2 - f) ** 2 + 4 * (1 - f) * x)) - r * (2 - f)) / (2 * (1 - f));
    let sIn = BigInt(Math.max(1, Math.floor(sw)));
    if (sIn >= X) sIn = X / 2n;
    const q = quote(p, inSym, sIn);
    const k = 10000n - slipBps();
    const minOut = q.out * k / 10000n;
    // pool after the swap: input side gains the swap minus the owner share of the fee, output side loses q.out
    const ownerFee = q.fee * BigInt(p.os ?? 1000) / 10000n;
    const rin2 = rin + sIn - ownerFee, rout2 = rout - q.out;
    const keep = X - sIn;
    const sh1 = keep * p.total / rin2, sh2 = minOut * p.total / rout2;
    const shares = sh1 < sh2 ? sh1 : sh2;
    return { p, inSym, outSym, X, sIn, out: q.out, minOut, keep, shares, minShares: shares * k / 10000n };
  }
  async function doZap() {
    if (!(await ensureConnected())) return;
    await upgradeCheck('pool'); // AB-099
    const who = W.address;
    await loadPools();
    const z = zapState();
    if (!z || !z.X || !z.minOut || !z.minShares) throw new Error('Amount too small for a one-token deposit.');
    launchGuard(z.p, false);
    try { await loadChainKoin(); } catch (e) { /* keeps the last chain read */ }
    const ok = await review({
      warn: unopenedWarn(z.p) || ownPoolWarn(z.p, true),
      title: `Add ${z.inSym} to ${z.p.A}/${z.p.B}`,
      intro: `One transaction: swap part of your ${z.inSym} for ${z.outSym} in this pool, then add both. The pool's ${z.p.fee / 100}% fee applies to the swapped part. Anything the pool can't match stays in your wallet.`,
      rows: [['You deposit', `${fmt(fromRaw(z.X, T[z.inSym].dec), 8)} ${z.inSym}`], ['Swapped first', `${fmt(fromRaw(z.sIn, T[z.inSym].dec), 8)} ${z.inSym} → at least ${fmt(fromRaw(z.minOut, T[z.outSym].dec), 8)} ${z.outSym}`], ['Minimum shares', z.minShares.toString()]],
    });
    if (!ok) return;
    if (W.address !== who) throw new Error('You switched wallets while the review box was open. Nothing was sent.');
    const ops = [
      await op(token(z.inSym), 'approve', { owner: W.address, spender: CONTRACT, value: z.X.toString() }),
      await op(pool, 'swap', { from: W.address, token_in: T[z.inSym].id, token_out: T[z.outSym].id, amount_in: z.sIn.toString(), min_out: z.minOut.toString() }),
      await op(token(z.outSym), 'approve', { owner: W.address, spender: CONTRACT, value: z.minOut.toString() }),
      await op(pool, 'add_liquidity', { from: W.address, token_a: T[z.inSym].id, token_b: T[z.outSym].id, amount_a: z.keep.toString(), amount_b: z.minOut.toString(), min_shares: z.minShares.toString() }),
      await unapprove(z.inSym), await unapprove(z.outSym), // AB-146(3): nothing left approved
    ];
    await send(ops, `Add ${z.inSym} to ${z.p.A}/${z.p.B}`);
  }
  function renderZap() {
    const p = selPool();
    $('lBField').hidden = true;
    const opts = p ? [p.A, p.B] : [];
    const cur = opts.includes($('lZTok').value) ? $('lZTok').value : opts[0];
    $('lZTok').innerHTML = opts.map(x => `<option ${x === cur ? 'selected' : ''}>${x}</option>`).join('');
    const z = zapState(), go = $('lGo');
    if (!CONTRACT || !p) { go.textContent = 'Choose a pool'; go.disabled = true; return; }
    if (!p.total) { $('lInfo').innerHTML = ''; go.textContent = 'Empty pool: the first deposit needs both tokens'; go.disabled = true; return; }
    $('lALbl').textContent = 'You deposit';
    $('lABal').textContent = W.address ? `Balance: ${fmt(fromRaw(W.bal[z.inSym] || 0n, T[z.inSym].dec), 6)}` : '';
    const share = z.shares && p.total ? Number(z.shares) / Number(p.total + z.shares) * 100 : 0;
    $('lInfo').innerHTML = z.X && z.out ? `<span>Half goes in as</span><b>${fmt(fromRaw(z.keep, T[z.inSym].dec), 6)} ${z.inSym}</b>
      <span>The other half becomes</span><b>${fmt(fromRaw(z.out, T[z.outSym].dec), 6)} ${z.outSym}</b>
      <span>Your share of the pool</span><b>${fmt(share, share < 0.1 ? 4 : 2)}%</b><span>Fee on the swapped half</span><b>${p.fee / 100}%</b>` : `<span>How it works</span><b style="white-space:normal;text-align:right">About half is swapped for ${z.outSym} in this pool, then both go in together. One transaction.</b>`;
    let label = `Add with ${z.inSym} only`, ok = true;
    if (!z.X) { label = 'Enter an amount'; ok = false; }
    else if (!z.minShares) { label = 'Amount too small'; ok = false; }
    else if (W.address && (W.bal[z.inSym] || 0n) < z.X) { label = `Not enough ${z.inSym}`; ok = false; }
    else if (!W.address) label = 'Connect wallet';
    go.textContent = label; go.disabled = !ok || W.busy;
  }

  function remState() {
    const p = selPool(); if (!p) return null;
    const pct = BigInt($('rPct').value);
    const shares = p.mine * pct / 100n;
    const outA = p.total ? shares * p.ra / p.total : 0n, outB = p.total ? shares * p.rb / p.total : 0n;
    const k = 10000n - slipBps();
    const s = { p, shares, outA, outB, minA: outA * k / 10000n, minB: outB * k / 10000n, to: '' };
    // one-token withdrawal ("zap out"): take the share out, then swap the guaranteed minimum of the other token for
    // the chosen one in this same pool, priced on the pool as it is after the withdrawal
    const to = $('rTo').value;
    if ((to === p.A || to === p.B) && shares && p.total) {
      const other = to === p.A ? p.B : p.A, sIn = other === p.A ? s.minA : s.minB;
      const after = { ...p, ra: p.ra - outA, rb: p.rb - outB };
      const q = quote(after, other, sIn);
      Object.assign(s, { to, other, sIn, swapOut: q.out, swapMin: q.out * k / 10000n, toMin: (to === p.A ? s.minA : s.minB) + q.out * k / 10000n });
    }
    return s;
  }
  function renderRem() {
    $('rPctLbl').textContent = $('rPct').value + '%';
    // the "You receive" choice is rebuilt for the chosen pool BEFORE anything is worked out from it
    const p0 = selPool(), rTo = $('rTo');
    if (p0 && rTo.dataset.pair !== p0.A + '/' + p0.B) { rTo.innerHTML = `<option value="">Both tokens</option><option value="${esc(p0.A)}">Only ${esc(p0.A)}</option><option value="${esc(p0.B)}">Only ${esc(p0.B)}</option>`; rTo.dataset.pair = p0.A + '/' + p0.B; }
    const s = remState(), go = $('rGo');
    if (!CONTRACT || !s) { go.disabled = true; $('rInfo').innerHTML = ''; return; }
    $('rToHint').hidden = !s.to;
    $('rInfo').innerHTML = `<span>Your shares</span><b>${s.p.mine.toString()}</b>` + (s.to
      ? `<span>You get about</span><b>${fmt(fromRaw((s.to === s.p.A ? s.outA : s.outB) + s.swapOut, T[s.to].dec), 8)} ${esc(s.to)}</b><span>At least</span><b>${fmt(fromRaw(s.toMin, T[s.to].dec), 8)} ${esc(s.to)}</b><span>Swap fee on the ${esc(s.other)} part</span><b>${s.p.fee / 100}%</b>`
      : `<span>You get about</span><b>${fmt(fromRaw(s.outA, T[s.p.A].dec), 8)} ${esc(s.p.A)} + ${fmt(fromRaw(s.outB, T[s.p.B].dec), 8)} ${esc(s.p.B)}</b>`);
    go.disabled = !s.shares || W.busy || (!!s.to && !s.swapMin);
    go.textContent = !W.address ? 'Connect wallet' : !s.p.mine ? 'You have no shares here' : s.to ? (s.swapMin ? `Remove and receive only ${s.to}` : s.shares === s.p.total ? 'The pool would be empty: choose Both tokens' : 'Amount too small to swap') : 'Remove liquidity';
    // AB-031 emergency exit: pick the frozen token of this pool (kept as a claimable balance, never called)
    const hold = $('rHold'), cur = hold.value, want = [s.p.A, s.p.B];
    // no token is preselected: the owner of the shares must choose the frozen one
    if (hold.dataset.pair !== want.join('/')) { hold.innerHTML = '<option value="">Choose…</option>' + want.map(x => `<option value="${esc(x)}">${esc(x)}</option>`).join(''); hold.dataset.pair = want.join('/'); }
    else if (want.includes(cur)) hold.value = cur;
    $('rExit').disabled = !s.shares || W.busy || !want.includes(hold.value);
    // v4: move the chosen part of the shares to another wallet
    $('rMoveBox').hidden = !V4;
    const mv = moveTarget();
    $('rMove').disabled = !s.shares || W.busy || !mv.ok;
    $('rMove').textContent = !W.address ? 'Connect wallet' : !s.p.mine ? 'You have no shares here' : mv.msg || `Move ${$('rPct').value}% of your shares`;
  }
  // the address typed in "Wallet to move them to": a real Koinos address, not this wallet, not the pool contract
  function moveTarget() {
    const to = ($('rMoveTo').value || '').trim();
    if (!to) return { ok: false, msg: 'Paste the other wallet\'s address' };
    let good = isAddr(to);
    try { if (good) good = utils.isChecksumAddress(to); } catch (e) { good = false; } // no checksum check, no move
    if (!good) return { ok: false, msg: 'That is not a Koinos address' };
    if (to === W.address) return { ok: false, msg: 'That is this wallet' };
    if (to === CONTRACT) return { ok: false, msg: 'That is the pool contract, not a wallet' };
    return { ok: true, to };
  }
  async function doMoveShares() {
    if (!(await ensureConnected())) return;
    if (!V4) throw new Error('Moving shares needs the next version of the pool contract. It is not live yet.');
    const s = remState(); if (!s || !s.shares) throw new Error('You have no shares in this pool.');
    const mv = moveTarget(); if (!mv.ok) throw new Error(mv.msg + '.');
    if (!(await review({ title: `Move shares of ${s.p.A}/${s.p.B}`, intro: `Moves ${$('rPct').value}% of your shares in this pool to another wallet. Nothing is withdrawn: the tokens stay in the pool, and the other wallet can remove them later.`, rows: [['Shares', s.shares.toString()], ['Worth about', `${fmt(fromRaw(s.outA, T[s.p.A].dec), 8)} ${s.p.A} + ${fmt(fromRaw(s.outB, T[s.p.B].dec), 8)} ${s.p.B}`], ['To wallet', mv.to]], warn: 'Check every character of the address. Shares sent to a wrong address can\'t be brought back.' }))) return;
    await send([await op(pool, 'transfer_shares', { from: W.address, to: mv.to, token_a: T[s.p.A].id, token_b: T[s.p.B].id, shares: s.shares.toString() })], `Move shares ${s.p.A}/${s.p.B}`);
    $('rMoveTo').value = '';
  }
  // AB-031: withdraw one token now, keep the frozen one recorded for this wallet (claim_balance later)
  async function doExit() {
    if (!(await ensureConnected())) return;
    const s = remState(); if (!s || !s.shares) throw new Error('You have no shares in this pool.');
    const hold = $('rHold').value; if (hold !== s.p.A && hold !== s.p.B) throw new Error('Pick the token that can\'t be moved.');
    const paid = hold === s.p.A ? s.p.B : s.p.A, paidMin = hold === s.p.A ? s.minB : s.minA, keptMin = hold === s.p.A ? s.minA : s.minB;
    if (!(await review({ title: `Emergency exit from ${s.p.A}/${s.p.B}`, intro: `Use this only if ${hold} can't be moved right now. You get ${paid} now; your ${hold} stays recorded as yours in the contract, to claim later once it can move again.`, rows: [['Shares', s.shares.toString()], ['You get now, at least', `${fmt(fromRaw(paidMin, T[paid].dec), 8)} ${paid}`], ['Recorded for you, at least', `${fmt(fromRaw(keptMin, T[hold].dec), 8)} ${hold}`]], warn: 'If both tokens can move, use the normal "Remove liquidity" button instead.' }))) return;
    await send([await op(pool, 'exit_liquidity', { from: W.address, token_a: T[s.p.A].id, token_b: T[s.p.B].id, shares: s.shares.toString(), min_a: s.minA.toString(), min_b: s.minB.toString(), hold_token: T[hold].id })], `Emergency exit ${s.p.A}/${s.p.B}`);
  }
  // amounts recorded for this wallet by an emergency exit, per pool token (empty while the contract is older than v3)
  let CLAIM_SKIP_UNTIL = 0; // the contract has no get_claimable (older than v3): ask again in 10 minutes, not every refresh
  async function loadClaimables() {
    if (!W.address || !pool || Date.now() < CLAIM_SKIP_UNTIL) return;
    const addr = W.address, syms = [...new Set(POOLS.flatMap(p => [p.A, p.B]))].filter(x => T[x]);
    const rows = await Promise.all(syms.map(async x => { try { return [x, big((await pool.functions.get_claimable({ token: T[x].id, account: addr })).result?.value)]; } catch (e) { return [x, null]; } }));
    if (W.address !== addr) return;
    if (rows.length && rows.every(([, v]) => v == null)) CLAIM_SKIP_UNTIL = Date.now() + 600000;
    W.claim = Object.fromEntries(rows.filter(([, v]) => v != null && v > 0n)); W.claimFor = addr;
  }
  function renderClaim() {
    const c = W.address && W.claimFor === W.address ? Object.entries(W.claim || {}) : []; // never another account's list
    $('rClaimBox').hidden = !c.length;
    $('rClaimBody').innerHTML = c.map(([x, v]) => `<tr><td>${esc(fmt(fromRaw(v, T[x].dec), 8))} ${esc(x)}</td><td><button class="btn small" data-claimbal="${esc(x)}" ${W.busy ? 'disabled' : ''}>Claim</button></td></tr>`).join('');
  }
  async function doClaimBalance(x) {
    if (!(await ensureConnected())) return;
    const v = W.claimFor === W.address ? (W.claim || {})[x] : 0n; if (!T[x] || !v) throw new Error('Nothing recorded for you in that token.');
    if (!(await review({ title: `Claim your recorded ${x}`, intro: `Sends the ${x} recorded for you by an emergency exit to this wallet. If ${x} still can't be moved, the claim fails and the amount stays recorded.`, rows: [['Amount', `${fmt(fromRaw(v, T[x].dec), 8)} ${x}`], ['To', short(W.address)]] }))) return;
    await send([await op(pool, 'claim_balance', { token: T[x].id, account: W.address, to: W.address })], `Claim recorded ${x}`);
  }
  async function doRemove() {
    if (!(await ensureConnected())) return;
    const s = remState();
    if (s && s.to) return doZapOut();
    if (!(await review({ title: `Remove liquidity from ${s.p.A}/${s.p.B}`, rows: [['Shares', s.shares.toString()], ['At least', `${fmt(fromRaw(s.minA, T[s.p.A].dec), 8)} ${s.p.A}`], ['and', `${fmt(fromRaw(s.minB, T[s.p.B].dec), 8)} ${s.p.B}`]] }))) return;
    await send([await op(pool, 'remove_liquidity', { from: W.address, token_a: T[s.p.A].id, token_b: T[s.p.B].id, shares: s.shares.toString(), min_a: s.minA.toString(), min_b: s.minB.toString() })], `Remove liquidity ${s.p.A}/${s.p.B}`);
  }

  // A refused withdrawal in plain words. kind: 'token' = a token of the pool can't be paid out, 'price' = moved past the
  // slippage limit, 'unknown' = the chain refused it without saying why, null = any other error (shown as it is: a wallet
  // "no", missing mana, a failed check before sending).
  const HELP = {
    token: 'One of this pool\'s tokens can\'t be paid out right now, so the withdrawal was refused. Nothing left the pool and you still have your shares. This exit pays you the other token now and keeps the blocked one recorded as yours. Not sure which one is blocked? Try one: if it is refused, nothing leaves the pool and you can choose the other.',
    unknown: 'The withdrawal was refused. Nothing left the pool and you still have your shares. If the price just moved, try the normal withdrawal again. If it is refused again, one of the pool\'s tokens may not be payable: this exit then pays you the other one.',
    price: 'The pool\'s price moved past your slippage limit, so the withdrawal was refused. Nothing left the pool and you still have your shares. Try again.',
    one: 'Taking everything out as one token was refused. Nothing left the pool and you still have your shares. Choose "Both tokens" under "You receive" and try again.',
    shares: 'You have fewer shares in this pool than this withdrawal asks for, so it was refused. Reload the page to see your shares, then try again.',
    exit: 'The emergency exit was refused, so nothing left the pool. The token you tried to take out may be the blocked one: choose the other token in the list, then try again.',
    toast: 'The withdrawal was refused. Nothing left the pool. Read the note at the emergency exit.',
  };
  // the chain ran the transaction and refused it (its answer then carries the contract's own words)
  const chainRefused = m => /\breverted\b|token transfer failed/i.test(m);
  function refusedKind(e) {
    const m = String((e && e.message) || e || '');
    // failed inside its block because the mana ran out: that error already says so
    if (e && e.revertedInBlock && /\b(mana|rc|resource)/i.test(m.split('Reason:')[1] || '')) return null;
    if (/below minimum amounts|below min_out|past your slippage limit/i.test(m)) return 'price';
    if (/not enough shares/i.test(m)) return 'shares';
    if (/not authorized by account|insufficient (rc|mana|resources)/i.test(m)) return null; // the account's side, not a token's
    if (/did not move exactly|token transfer failed|could not read the token balance/i.test(m)) return 'token';
    return (e && e.revertedInBlock) || chainRefused(m) ? 'unknown' : null;
  }
  // a withdrawal that the chain refuses must never leave someone stuck: the emergency exit is opened right there
  async function removeOrShowExit() {
    const why = $('rExitWhy'), one = !!$('rTo').value; // one = "Only X": it also swaps, so both tokens come first, then the exit
    why.hidden = true;
    try { await doRemove(); } catch (e) {
      const kind = refusedKind(e); if (!kind) throw e;
      console.error(e);
      if (kind === 'price' || kind === 'shares') throw new Error(HELP[kind]);
      if (one) throw new Error(HELP.one);
      why.textContent = HELP[kind]; why.hidden = false; $('rExitBox').open = true;
      why.scrollIntoView({ block: 'center' });
      throw new Error(HELP.toast);
    }
  }
  async function exitOrExplain() {
    try { await doExit(); $('rExitWhy').hidden = true; } catch (e) {
      const kind = refusedKind(e); if (!kind) throw e;
      console.error(e); throw new Error(kind === 'price' || kind === 'shares' ? HELP[kind] : HELP.exit);
    }
  }

  async function doZapOut() {
    await loadPools(); // price the swap on fresh reserves, like the one-token deposit
    const s = remState();
    if (!s || !s.to) throw new Error('Choose which token to receive.');
    if (!s.shares || !s.sIn || !s.swapMin) throw new Error('Amount too small for a one-token withdrawal.');
    const p = s.p, other = s.other, to = s.to;
    if (!(await review({
      title: `Remove from ${p.A}/${p.B} as ${to} only`,
      intro: `One transaction: your share of the pool comes out, then the ${other} part is swapped for ${to} in this same pool. The pool's ${p.fee / 100}% fee applies to the swapped part. If the price moves past your slippage setting, nothing happens.`,
      rows: [['Shares', s.shares.toString()], ['Out of the pool, at least', `${fmt(fromRaw(s.minA, T[p.A].dec), 8)} ${p.A} + ${fmt(fromRaw(s.minB, T[p.B].dec), 8)} ${p.B}`], ['Swapped', `${fmt(fromRaw(s.sIn, T[other].dec), 8)} ${other} → at least ${fmt(fromRaw(s.swapMin, T[to].dec), 8)} ${to}`], ['You end with at least', `${fmt(fromRaw(s.toMin, T[to].dec), 8)} ${to}`]],
    }))) return;
    await send([
      await op(pool, 'remove_liquidity', { from: W.address, token_a: T[p.A].id, token_b: T[p.B].id, shares: s.shares.toString(), min_a: s.minA.toString(), min_b: s.minB.toString() }),
      await op(token(other), 'approve', { owner: W.address, spender: CONTRACT, value: s.sIn.toString() }),
      await op(pool, 'swap', { from: W.address, token_in: T[other].id, token_out: T[to].id, amount_in: s.sIn.toString(), min_out: s.swapMin.toString() }),
    ], `Remove ${p.A}/${p.B} as ${to}`);
  }

  // ---------- owner ----------
  // a new pair needs two tokens with no buy tax and no sell tax (js/launch-rules.js). Refused when one is known: the
  // official list's note, or what a launch token reports itself. -> true when this page can't tell for this token
  async function taxUnknown(t) {
    const L = window.AFPLaunch, off = ((window.OFFICIAL_TOKENS || {}).koinos || []).find(o => o.id === t.id);
    const no = bps => { if (Number(bps || 0) > 0) throw new Error(`${t.sym} takes a tax on trades (up to ${Number(bps) / 100}%). A new pool needs two tokens with no buy tax and no sell tax.`); };
    if (off) no(off.taxBps);
    const ok = L.OWNER_VERIFIED.find(v => v.id === t.id); if (ok) no(ok.taxBps);
    const info = await L.readLaunchInfo(provider, Contract, t.id).catch(() => { throw new Error(`Could not read ${t.sym}'s settings from the chain, so its tax is not known. Try again in a moment.`); }), st = info.settings;
    if (st) no(Math.max(Number(st.buy_tax_bps || 0), Number(st.sell_tax_bps || 0)));
    return !off && !st && !configTokens().some(k => k.id === t.id) && !(ok && L.codeHex(ok.code) === L.codeHex(info.hash)); // a checked token counts only while it runs the checked code
  }
  async function doCreate() {
    const pick = async (sel, inp, which) => {
      if ($(sel).value !== '__other') return T[$(sel).value];
      const id = $(inp).value.trim();
      if (!isAddr(id)) throw new Error(`Paste the ${which} token's contract address (it starts with 1).`);
      return lookupToken(id);
    };
    const A = await pick('cA', 'cAx', 'first'), B = await pick('cB', 'cBx', 'second'), fee = +$('cFee').value;
    if (A.id === B.id) throw new Error('Pick two different tokens.');
    for (const t of [A, B]) if (blocked(t)) { const [n, real] = /^VHP/i.test(t.sym) ? ['VHP', VHP_ID] : ['KOINDX', KOINDX_ID]; throw new Error(`This ${t.sym} is not the real ${n} (${t.id}). The real ${n} is ${real}.`); }
    for (const t of [A, B]) { const why = copycat(t); if (why) throw new Error(`${t.sym} (${t.id}): ${why}`); }
    const taxAsk = []; for (const t of [A, B]) if (await taxUnknown(t)) taxAsk.push(t.sym);
    const ex = (await pool.functions.get_pool({ token_a: A.id, token_b: B.id })).result;
    if (ex && ex.exists) throw new Error(`A ${A.sym}/${B.sym} pool already exists (${(+ex.fee_bps) / 100}%).`);
    const isNew = t => !window.POOLS_CONFIG.tokens.some(k => k.id === t.id);
    const rows = [['Pool', `${A.sym} / ${B.sym}`], ['Fee', `${fee / 100}% (owner gets 10% of it; you can change both later in "Pool fees")`]];
    for (const t of [A, B]) rows.push([t.sym, `${t.name && t.name !== t.sym ? esc(t.name) + ' · ' : ''}${t.dec} decimals · ${t.id}`]);
    const unknown = [A, B].filter(isNew);
    const warn = (taxAsk.length ? `This page can't tell whether ${taxAsk.join(' or ')} takes a tax on trades: make sure it has no buy tax and no sell tax before you send. ` : '') + 'The fee can be changed later, up to 3%.' + (unknown.length ? ` Check ${unknown.map(t => t.sym).join(' and ')} on koinosscan.com first: a token's own code runs on every swap and deposit, and anyone can make a token with any name.` : '');
    const amtA = toRaw($('cAmtA').value, A.dec), amtB = toRaw($('cAmtB').value, B.dec);
    if (!amtA && !amtB) { // create only: the pool stays empty until someone (anyone) makes the first deposit
      if (!(await review({ title: `Create an empty ${A.sym}/${B.sym} pool at ${fee / 100}%`, intro: 'Only the pool is created: no tokens leave your wallet. It stays empty until someone adds liquidity on the Pools page, and that first deposit sets the starting price (the page compares it with the price on chain for them).', rows, warn: warn + ' Someone could make a tiny first deposit at a wrong price. That costs nobody money, but the next provider would need a small swap to fix the price before adding.' }))) return;
      await send([await op(pool, 'create_pool', { token_a: A.id, token_b: B.id, fee_bps: fee })], `Create empty pool ${A.sym}/${B.sym} ${fee / 100}%`);
      afterCreate(A, B);
      await loadMarket(); await refresh();
      return;
    }
    if (!amtA || !amtB) throw new Error('Enter the first deposit for both tokens, or leave both empty to create an empty pool.');
    await upgradeCheck('pool'); // AB-099
    const minShares = firstShares(amtA, amtB);
    if (!minShares) throw new Error('First deposit too small: sqrt(amount A x amount B) must be above 1,000.');
    rows.push(['First deposit', `${fmt(fromRaw(amtA, A.dec), 8)} ${A.sym} + ${fmt(fromRaw(amtB, B.dec), 8)} ${B.sym}`], ['Starting price', `1 ${A.sym} = ${fmt(fromRaw(amtB, B.dec) / fromRaw(amtA, A.dec), 8)} ${B.sym}`], ['Shares minted (exact)', minShares.toString()]);
    // AB-143: compare the starting price with the chain (our KOIN pools' reserves), as the deposit form does
    NEW_TOKENS = [A, B];
    try { await loadChainKoin(); } catch (e) { /* keeps the last chain read */ }
    const at = fromRaw(amtB, B.dec) / fromRaw(amtA, A.dec), ref = chainRatio(A.sym, B.sym), gap = ref > 0 ? priceGapPct(at, ref) : 0;
    const priceWarn = !(ref > 0) ? `No price for ${A.sym} against ${B.sym} could be read from the chain to compare with: check the starting price (1 ${A.sym} = ${fmt(at, 8)} ${B.sym}) yourself before you send. `
      : gap > 10 ? `This starting price (1 ${A.sym} = ${fmt(at, 8)} ${B.sym}) is ${fmt(gap, 0)}% away from the market price on chain (${fmt(ref, 8)} ${B.sym}). Traders would buy the cheap side from your deposit until the price matches. Use the market price unless you are sure. ` : '';
    if (!(await review({ title: `Create ${A.sym}/${B.sym} at ${fee / 100}% and add the first liquidity`, intro: 'One transaction: the pool is created and your deposit sets its price, so nobody can deposit first.', rows, warn: priceWarn + warn }))) return;
    for (const t of [A, B]) if (!plainAbis[t.id]) plainAbis[t.id] = JSON.parse(JSON.stringify(TOKEN_ABI)); // so the wallet can show the approves
    await send([
      await op(pool, 'create_pool', { token_a: A.id, token_b: B.id, fee_bps: fee }),
      await op(new Contract({ id: A.id, abi: TOKEN_ABI, provider }), 'approve', { owner: W.address, spender: CONTRACT, value: amtA.toString() }),
      await op(new Contract({ id: B.id, abi: TOKEN_ABI, provider }), 'approve', { owner: W.address, spender: CONTRACT, value: amtB.toString() }),
      await op(pool, 'add_liquidity', { from: W.address, token_a: A.id, token_b: B.id, amount_a: amtA.toString(), amount_b: amtB.toString(), min_shares: minShares.toString() }),
    ], `Create pool ${A.sym}/${B.sym} ${fee / 100}% with the first deposit`);
    afterCreate(A, B);
    await loadMarket(); await refresh();
  }
  function afterCreate(A, B) {
    $('cAmtA').value = ''; $('cAmtB').value = ''; cLabel();
    const ta = addToken(A), tb = addToken(B);
    if (!CFG.pairs.some(([x, y]) => (x === ta.sym && y === tb.sym) || (x === tb.sym && y === ta.sym))) CFG.pairs.push([ta.sym, tb.sym]);
    $('cAx').value = ''; $('cBx').value = '';
  }
  // the create button says what it will do: both deposit boxes empty = create an empty pool
  function cLabel() {
    const empty = !$('cAmtA').value.trim() && !$('cAmtB').value.trim();
    $('cGo').textContent = empty ? 'Create an empty pool (no deposit)' : 'Create pool and add the first liquidity';
  }
  // every pool's owner fees in one transaction, to the owner's own wallet
  async function doClaimAll() {
    const rows = POOLS.filter(p => p.ofA || p.ofB);
    if (!rows.length) throw new Error('No fees waiting.');
    if (!(await review({ title: `Claim owner fees from ${rows.length} pools`, intro: 'One transaction. If one pool\'s token refuses to move, the whole claim is refused: then use that pool\'s own Claim buttons.', rows: [...rows.map(p => [`${p.A}/${p.B}`, `${fmt(fromRaw(p.ofA, T[p.A].dec), 8)} ${p.A} · ${fmt(fromRaw(p.ofB, T[p.B].dec), 8)} ${p.B}`]), ['To', short(W.address)]] }))) return;
    const ops = [];
    for (const p of rows) ops.push(await op(pool, 'claim_owner_fees', { token_a: T[p.A].id, token_b: T[p.B].id, to: W.address }));
    await send(ops, `Claim fees from ${rows.length} pools`);
  }
  // hold (v5, AB-050): one of the pair whose fees stay owed in the pool, so a frozen token can't block the other's claim
  async function doClaim(key, hold) {
    const [a, b] = key.split('/'); const p = findPool(a, b);
    if (hold && hold !== p.A && hold !== p.B) throw new Error('That token is not in this pool.');
    if (hold && !V5) throw new Error('Claiming one token alone needs pool contract v5.');
    const paid = hold ? (hold === p.A ? p.B : p.A) : null;
    const rows = hold ? [[paid, fmt(fromRaw(paid === p.A ? p.ofA : p.ofB, T[paid].dec), 8)], [hold, 'stays owed in the pool (claim it later)']] : [[a, fmt(fromRaw(p.ofA, T[p.A].dec), 8)], [b, fmt(fromRaw(p.ofB, T[p.B].dec), 8)]];
    if (!(await review({ title: hold ? `Claim ${paid} owner fees from ${a}/${b}` : `Claim owner fees from ${a}/${b}`, rows: [...rows, ['To', short(W.address)]] }))) return;
    await send([await op(pool, 'claim_owner_fees', { token_a: T[p.A].id, token_b: T[p.B].id, to: W.address, ...(hold ? { hold_token: T[hold].id } : {}) })], hold ? `Claim ${paid} fees ${a}/${b}` : `Claim fees ${a}/${b}`);
  }

  // ---------- wallet / transactions ----------
  // KOIN the connected wallet lets go of in an operation (an approve the pool then pulls, or a transfer), so send() can
  // keep the mana limit below the KOIN left behind: KOIN held as mana for the transaction can't move during it.
  const KOIN_OUT = new WeakMap();
  async function op(contract, fn, args) {
    const { operation } = await contract.functions[fn](args, { onlyOperation: true });
    try {
      if ((fn === 'approve' || fn === 'transfer') && W.address && (args.owner || args.from) === W.address && contract.getId() === T.KOIN.id) KOIN_OUT.set(operation, BigInt(args.value || 0));
    } catch (e) {}
    return operation;
  }

  // Kondor can share several accounts (same seed or not). Keep all of them so you can switch here without
  // disconnecting. "Accounts" asks Kondor again, to add or change which accounts this page can see.
  const loadAccts = () => { try { return JSON.parse(localStorage.getItem('kc-accounts') || '[]').filter(a => a && a.address); } catch (e) { return []; } };
  const saveAccts = list => { try { localStorage.setItem('kc-accounts', JSON.stringify(list)); } catch (e) {} };
  const acctLabel = (a, i) => `${a.name || 'Account ' + (i + 1)} · ${short(a.address)}`;
  function renderPick(cur) {
    const list = loadAccts(), sel = $('wPick');
    const many = !!cur && list.length > 1;
    sel.hidden = !many; $('wAddr').hidden = many;
    if (many) {
      const html = list.map((a, i) => `<option value="${esc(a.address)}">${acctLabel(a, i).replace(/[<>&"]/g, '')}</option>`).join('');
      if (sel.dataset.h !== html) { sel.innerHTML = html; sel.dataset.h = html; }
      sel.value = cur;
    }
  }
  async function connect() {
    if (!window.kondor) throw new Error('The Kondor connector did not load. Refresh and try again.');
    if (!(window.TermsGate && await window.TermsGate.connect())) return; // agree to the Terms on every connect
    let accounts = await withTimeout(kondor.getAccounts(), 120000, 'Kondor did not respond. Install or unlock Kondor, then try again.');
    if (!accounts || !accounts.length) throw new Error('No Kondor accounts were shared with this page.');
    // add to the accounts already shared (Kondor may share one account per request)
    const list = loadAccts();
    if (W.address && !list.some(x => x.address === W.address)) list.push({ address: W.address, name: '' });
    const before = list.length;
    for (const a of accounts) if (!list.some(x => x.address === a.address)) list.push({ address: a.address, name: a.name || '' });
    // Kondor keeps sharing the same account once a site is allowed. If nothing new came back, let the user
    // paste another address from their Kondor wallet; Kondor still asks them to approve every signature.
    if (W.address && list.length === before) {
      const typed = (window.prompt(`Kondor shared only ${accounts.map(a => short(a.address)).join(', ')} again.\n\nTo add another account from your Kondor wallet, paste its address here:`) || '').trim();
      if (!typed) return;
      if (!/^1[1-9A-HJ-NP-Za-km-z]{25,34}$/.test(typed)) throw new Error('That is not a Koinos address.');
      if (!list.some(x => x.address === typed)) list.push({ address: typed, name: '' });
      accounts = [{ address: typed }];
    }
    for (const x of list) if (x.via === 'pocket' && accounts.some(a => a.address === x.address)) delete x.via;
    saveAccts(list);
    // switch to the account Kondor just shared (the newest one), so "Accounts" also works as "switch"
    await useAccount(accounts[accounts.length - 1].address);
    toast(list.length > 1 ? `${list.length} accounts shared. Pick one from the list at the top.` : 'Wallet connected: ' + short(W.address), 'ok');
  }
  // ---- WalletConnect: Koinos WalletConnect wallets (e.g. Portal) by QR code. The library (1.4 MB) loads only when picked.
  let WC = null;
  const WC_LIB = 'vendor/walletconnect-koinos-0.1.4.min.js';
  async function wcClient() {
    if (!CFG.walletConnectProjectId) throw new Error('WalletConnect is not set up on this site yet.');
    if (!window.WalletConnectKoinos) await new Promise((res, rej) => { const sc = document.createElement('script'); sc.src = WC_LIB; sc.onload = res; sc.onerror = () => rej(new Error('WalletConnect did not load. Check your connection and try again.')); document.head.appendChild(sc); });
    if (!WC) {
      const base = location.origin + location.pathname.replace(/[^/]*$/, '');
      WC = new window.WalletConnectKoinos.WebWalletConnectKoinos({
        projectId: CFG.walletConnectProjectId,
        metadata: { name: 'A Few Pools', description: 'Swap and provide liquidity on Koinos', url: base, icons: [base + 'img/logo-512.png'] },
        modalOptions: { explorerRecommendedWalletIds: 'NONE', enableExplorer: false },
      }, { autoDisconnect: false });
    }
    return WC;
  }
  async function connectWC() {
    if (!(window.TermsGate && await window.TermsGate.connect())) return;
    const wc = await wcClient(), { ChainIds, Methods } = window.WalletConnectKoinos;
    toast('Scan the QR code with a Koinos WalletConnect wallet (for example Portal). For KOIN Vault, use the KOIN Vault option.', 'info', 10000);
    const accts = await wc.connect([ChainIds.Mainnet], [Methods.SignAndSendTransaction, Methods.SignTransaction]);
    const addrs = (accts || []).map(a => String(a && a.address || a).split(':').pop()).filter(a => /^1[1-9A-HJ-NP-Za-km-z]{25,34}$/.test(a));
    if (!addrs.length) throw new Error('The phone wallet did not share an account.');
    const list = loadAccts();
    for (const a of addrs) if (!list.some(x => x.address === a)) list.push({ address: a, name: '', via: 'wc' });
    for (const x of list) if (addrs.includes(x.address)) x.via = 'wc';
    saveAccts(list);
    await useAccount(addrs[0]);
    toast('Phone wallet connected: ' + short(W.address), 'ok');
  }
  const viaWC = addr => loadAccts().some(x => x.address === addr && x.via === 'wc');
  async function wcSigner(addr) {
    const wc = await wcClient();
    // after a page reload the session may need to be opened again
    if (!(wc.getAccounts() || []).some(a => String(a).split(':').pop() === addr)) {
      const { ChainIds, Methods } = window.WalletConnectKoinos;
      toast('Reconnect your phone wallet to sign.', 'info', 8000);
      await wc.connect([ChainIds.Mainnet], [Methods.SignAndSendTransaction, Methods.SignTransaction]);
    }
    return wc.getSigner(addr, provider, window.WalletConnectKoinos.ChainIds.Mainnet);
  }
  // ---- Pocket Signer: a free web signer in its own tab (https://pocket-signer.pages.dev/), for phones or when Kondor
  // is not working. The key is opened there and never comes here: this page gets only the address the person shares,
  // and transactions they checked and signed there. js/pocket.js hands over the pinned Koinos Tools client
  // (vendor/pocket-link-*.js), which only accepts messages from Pocket Signer's origin AND its own tab, posts only to
  // that origin, and refuses a signed answer that is not the same transaction with exactly one more signature.
  // Only the address and the choice "pocket" are remembered (kc-accounts, as for the other wallets).
  const viaPS = addr => loadAccts().some(x => x.address === addr && x.via === 'pocket');
  function connectPS() {
    const P = window.AFPPocket;
    if (!P) throw new Error('Pocket Signer did not load. Refresh and try again.');
    // opened straight from the click: browsers block a tab opened any other way (after the Terms box, say)
    if (!P.openPocket()) throw new Error('Your browser blocked the Pocket Signer tab. Allow pop-ups for this site and tap again.');
    return (async () => {
      if (!(window.TermsGate && await window.TermsGate.connect())) { toast('Not connected: agree to the Terms to use Pocket Signer here. You can close the Pocket Signer tab.', 'info', 10000); return; }
      toast('In the Pocket Signer tab: open your key there, then tap "Share my address" and come back here.', 'info', 12000);
      const accts = await P.pocketAccounts();
      const addr = String(accts && accts[0] || '');
      if (!/^1[1-9A-HJ-NP-Za-km-z]{25,34}$/.test(addr)) throw new Error('Pocket Signer shared no address.');
      const list = loadAccts();
      if (!list.some(x => x.address === addr)) list.push({ address: addr, name: '', via: 'pocket' });
      for (const x of list) if (x.address === addr) x.via = 'pocket';
      saveAccts(list);
      await useAccount(addr);
      toast('Pocket Signer connected: ' + short(addr), 'ok');
    })();
  }
  // Pocket Signer was disconnected there (or its key wiped): this page stops using that account for signing.
  document.addEventListener('koinos-tools:pocket-disconnected', () => {
    if (!W.address || !viaPS(W.address)) return;
    W.address = null; W.bal = {}; try { localStorage.removeItem('kc-wallet'); } catch (e) {}
    renderAll(); toast('Pocket Signer was disconnected. Connect again to sign.', 'info', 10000);
  });
  // ---- KOIN Vault: its own pairing API (not WalletConnect). Spec: github.com/therexdev/koin-vault docs/website-integration.md
  // The site never sees a key or passkey: it asks KOIN Vault's server for a session, shows its link/QR, and each
  // transaction is a request the user reviews and approves in KOIN Vault, which builds, signs and submits it.
  const KV = 'https://koinvault.app', KV_MAX_OPS = 6, KV_KEY = 'afp-kv';
  let KVS = null, kvTimer = null, kvGen = 0;
  const viaKV = addr => loadAccts().some(x => x.address === addr && x.via === 'kv');
  // KOIN Vault's dApp API reads status and request-status only as GET with sessionId and secret in the query
  // (its docs, checked 2026-12-10; audit AB-081 asked for a POST body). Until it takes them another way, the
  // query is the only option: the call sends no cookies or referrer, is never cached, goes only to KOIN Vault
  // over https, and the secret is per session (sessionStorage, cleared on Disconnect).
  async function kvApi(path, { body, query } = {}) {
    const url = new URL('/api/dapp/' + path, KV);
    if (query) url.search = new URLSearchParams(query).toString();
    const r = await fetch(url, { method: body === undefined ? 'GET' : 'POST', headers: body === undefined ? {} : { 'Content-Type': 'application/json' },
      body: body === undefined ? undefined : JSON.stringify(body), credentials: 'omit', cache: 'no-store', referrerPolicy: 'no-referrer' });
    let d = {}; try { d = await r.json(); } catch (e) {}
    if (!r.ok || d.ok !== true) { const e = new Error(d.error ? 'KOIN Vault: ' + String(d.error).slice(0, 200) : `KOIN Vault returned ${r.status}`); e.status = r.status; throw e; }
    return d;
  }
  const kvCreds = () => ({ sessionId: KVS.sessionId, secret: KVS.secret });
  const kvSave = () => { try { if (KVS) sessionStorage.setItem(KV_KEY, JSON.stringify(KVS)); else sessionStorage.removeItem(KV_KEY); } catch (e) {} };
  function kvForget(msg) {
    kvGen++; clearTimeout(kvTimer); KVS = null; kvSave();
    if (W.address && viaKV(W.address)) { W.address = null; W.bal = {}; try { localStorage.removeItem('kc-wallet'); } catch (e) {} renderAll(); }
    if (msg) toast(msg, 'info', 8000);
  }
  // keep checking the session while connected, so a disconnect in KOIN Vault also clears this page
  function kvWatch() {
    clearTimeout(kvTimer); const gen = kvGen; let wait = 3000;
    const tick = async () => {
      if (gen !== kvGen || !KVS) return;
      if (document.visibilityState === 'visible') {
        try {
          const st = await kvApi('status', { query: kvCreds() }); if (gen !== kvGen) return;
          if (!st.connected || (KVS.address && st.address !== KVS.address)) return kvForget('KOIN Vault disconnected. Connect again to continue.');
          wait = 3000;
        } catch (e) {
          if (gen !== kvGen) return;
          if (e.status === 404 || e.status === 410) return kvForget('Your KOIN Vault session ended (they last 30 minutes). Connect again to continue.');
          wait = Math.min(wait * 2, 30000); // network trouble: keep the session, retry later
        }
      }
      kvTimer = setTimeout(tick, wait);
    };
    kvTimer = setTimeout(tick, wait);
  }
  let QR_READY = null;
  const loadQr = () => QR_READY || (QR_READY = new Promise((res, rej) => { if (window.qrcode) return res(); const sc = document.createElement('script'); sc.src = 'vendor/qrcode-generator-1.4.4.js'; sc.onload = res; sc.onerror = () => rej(new Error('The QR code did not load. Use the Open KOIN Vault link instead.')); document.head.appendChild(sc); }));
  function kvDialog() {
    let d = $('kvBox');
    if (!d) {
      d = document.createElement('div'); d.id = 'kvBox'; d.className = 'kvBox'; d.hidden = true;
      d.innerHTML = `<div class="kvBack"></div><div class="kvCard" role="dialog" aria-modal="true" aria-labelledby="kvTitle">
        <h3 id="kvTitle"></h3><p class="kvText"></p><div class="kvQr" aria-hidden="true"></div>
        <a class="btn primary wide kvOpen" target="_blank" rel="noopener noreferrer" referrerpolicy="no-referrer">Open KOIN Vault</a>
        <p class="kvNote"></p><button type="button" class="btn wide kvCancel">Cancel</button></div>`;
      document.body.appendChild(d);
    }
    return d;
  }
  function kvShow({ title, text, link, qr, note, onCancel }) {
    const d = kvDialog();
    d.querySelector('#kvTitle').textContent = title; d.querySelector('.kvText').textContent = text;
    d.querySelector('.kvNote').textContent = note || '';
    const a = d.querySelector('.kvOpen'); a.href = link || KV + '/';
    const q = d.querySelector('.kvQr'); q.innerHTML = ''; q.hidden = !qr;
    if (qr) loadQr().then(() => { const g = window.qrcode(0, 'M'); g.addData(qr); g.make(); q.innerHTML = g.createSvgTag({ cellSize: 5, margin: 2, scalable: true }); }).catch(e => { q.textContent = e.message; });
    d.querySelector('.kvCancel').onclick = () => { d.hidden = true; if (onCancel) onCancel(); };
    d.hidden = false; a.focus();
  }
  const kvHide = () => { const d = $('kvBox'); if (d) d.hidden = true; };
  async function connectKV() {
    if (!(window.TermsGate && await window.TermsGate.connect())) return;
    const base = location.origin + location.pathname.replace(/[^/]*$/, '');
    if (!/^https:/.test(base)) throw new Error('KOIN Vault only connects to HTTPS websites. Open afewpools.com.');
    const s = await kvApi('create', { body: { name: 'A Few Pools', icon: base + 'img/icon-192.png' } });
    const link = new URL(s.uri);
    if (link.origin !== KV || link.pathname !== '/') throw new Error('KOIN Vault returned an unexpected link. Nothing was connected.');
    kvGen++; clearTimeout(kvTimer); const gen = kvGen;
    KVS = { sessionId: s.sessionId, secret: s.secret, expiresAt: s.expiresAt, address: null };
    let cancelled = false;
    kvShow({ title: 'Connect KOIN Vault', text: 'On this phone: tap Open KOIN Vault. On a computer: scan the code with Connect in KOIN Vault. Then approve A Few Pools with your passkey.',
      link: s.uri, qr: s.uri, note: 'This link works once and expires in a few minutes. Never share it.', onCancel: () => { cancelled = true; } });
    const until = Math.min(Number(s.expiresAt) || Infinity, Date.now() + 5 * 60e3);
    let addr = null;
    while (!cancelled && gen === kvGen && Date.now() < until) {
      await new Promise(r => setTimeout(r, 2000));
      if (document.visibilityState !== 'visible') continue;
      try { const st = await kvApi('status', { query: kvCreds() }); if (st.connected && /^1[1-9A-HJ-NP-Za-km-z]{25,34}$/.test(st.address || '')) { addr = st.address; break; } }
      catch (e) { if (e.status === 404 || e.status === 410) break; }
    }
    kvHide();
    if (!addr) { if (gen === kvGen) { kvApi('disconnect', { body: kvCreds() }).catch(() => {}); KVS = null; kvSave(); } if (!cancelled) throw new Error('KOIN Vault was not approved in time. Try Connect again.'); return; }
    KVS.address = addr; kvSave();
    const list = loadAccts();
    if (!list.some(x => x.address === addr)) list.push({ address: addr, name: '', via: 'kv' });
    for (const x of list) if (x.address === addr) x.via = 'kv';
    saveAccts(list);
    await useAccount(addr); kvWatch();
    toast('KOIN Vault connected: ' + short(addr), 'ok');
  }
  // sends the operations to KOIN Vault as one request; resolves with the transaction id once it reports submission
  async function kvSend(ops, label) {
    if (!KVS || KVS.address !== W.address) {
      toast('Your KOIN Vault session has ended. Connect again to sign.', 'info', 8000);
      await connectKV();
      if (!KVS || KVS.address !== W.address) throw new Error('KOIN Vault is connected to a different account than the one selected. Nothing was sent.');
    }
    if (ops.length > KV_MAX_OPS) throw new Error(`This trade needs ${ops.length} steps in one transaction; KOIN Vault allows ${KV_MAX_OPS}. Try a smaller amount (it then uses fewer routes).`);
    const req = await kvApi('request', { body: { ...kvCreds(), operations: JSON.parse(JSON.stringify(ops)), mana: 'auto' } });
    let cancelled = false;
    kvShow({ title: 'Approve in KOIN Vault', text: `${label}: open KOIN Vault, check the details there and approve with your passkey. KOIN Vault shows exactly what will be sent.`,
      link: KV + '/', note: `Mana: paid by ${req.funding && req.funding.payer === 'sponsor' ? 'KOIN Vault\'s sponsor' : 'your wallet'} (at most ${(req.funding && req.funding.maxMana) || '?'}). Keep this page open.`,
      onCancel: () => { cancelled = true; } });
    try {
      const until = Number(req.expiresAt) || Date.now() + 10 * 60e3;
      while (Date.now() < until + 5000) {
        await new Promise(r => setTimeout(r, 2000));
        let st;
        try { st = await kvApi('request-status', { query: { ...kvCreds(), requestId: req.requestId } }); }
        catch (e) { if (e.status === 404 || e.status === 410) throw new Error('The KOIN Vault request expired or the session ended. Check your activity before trying again.'); continue; }
        if (st.status === 'approved' && st.txid) return st.txid;
        if (st.status === 'rejected') throw new Error('You rejected the transaction in KOIN Vault. Nothing was sent.');
        if (st.status === 'failed') throw new Error('KOIN Vault could not send it: ' + String(st.error || 'unknown error').slice(0, 200));
        if (cancelled && st.status === 'pending') throw new Error('Stopped waiting. If you approve it in KOIN Vault later, it can still go through: check your activity.');
      }
      throw new Error('KOIN Vault did not answer in time. If you approved it, it may still go through: check your activity before trying again.');
    } finally { kvHide(); }
  }
  async function useAccount(addr) {
    if (W.busy) throw new Error('Wait for the current transaction to finish before switching accounts.');
    W.address = addr; W.bal = {}; W.mana = 0;
    try { localStorage.setItem('kc-wallet', addr); } catch (e) {}
    renderAll(); await refresh();
  }
  async function ensureConnected() { if (!W.address) await connect(); return !!W.address; }
  // opts.rcMax: a higher mana limit (raw, at most 30 KOIN) a caller knows its transaction needs (swap, rebalance, dust).
  // The mana limit (rc_limit) of a transaction, raw: twice a rough estimate from its operation count (mainnet: about
  // 1-1.2 KOIN per operation, more for KoinCity tokens like RLE), at least 8 KOIN, at most 30, raised to a caller's own
  // rcMax, and never more than the wallet's mana. Only the mana really used is consumed (it recharges). A flat 5 KOIN
  // cap blocked split swaps that the wallet had the mana for (2026-12-05): no send may be held up by a site-side cap.
  const rcCap = (rc, nOps, rcMax) => Math.min(rc, 30e8, Math.max(8e8, Math.ceil((1.5 + 1.2 * nOps) * 2e8), Math.min(+rcMax || 0, 30e8)));
  // The limit actually used: rcCap, but never more than the mana left after the KOIN this transaction moves out of the
  // wallet (a KOIN Max keeps MANA_KEEP for this), and never less than the old rule (min(mana, the caller's rcMax or
  // 5 KOIN)), so no send gets a smaller limit than before. (KOIN received mid-route and approved again counts as
  // moved too: that only ever lowers the limit, never below the old rule.)
  const manaLimit = (rc, ops, rcMax) => {
    const out = Number(ops.reduce((s, o) => s + (KOIN_OUT.get(o) || 0n), 0n));
    return Math.max(Math.min(rcCap(rc, ops.length, rcMax), rc - out), Math.min(rc, rcMax > 5e8 ? Math.min(rcMax, 30e8) : 5e8));
  };
  // AB-099: the entry points that put money in (pool add_liquidity, Baskets request_sponsor), for the last-moment check
  const epOf = (abi, m) => Number(((abi && abi.methods && abi.methods[m]) || {}).entry_point);
  async function upgradeCheckOps(ops) {
    for (const o of ops) {
      const c = (o && o.call_contract) || {};
      if (c.contract_id === CONTRACT && Number(c.entry_point) === epOf(window.POOL_ABI, 'add_liquidity')) await upgradeCheck('pool');
      else if (CFG.baskets && c.contract_id === CFG.baskets && Number(c.entry_point) === epOf(window.BASKETS_ABI, 'request_sponsor')) await upgradeCheck('baskets');
    }
  }
  // AB-116: KOIN Vault sends when the person approves it there, up to 10 minutes after this page's last look at the code.
  // So while an announced upload window is open, or opens in that time, nothing is handed over that calls the contract.
  // Leaving (withdraw, claim, unlock) and stopping an upgrade (cancel, pause) are let through here on purpose: nobody may
  // be locked in for a whole window, though such a request could then reach the new code. The code pin still runs after this.
  // Known limit: a contract without an upgrade delay (pool v4 and v5 until the owner switches it on, Baskets v2, the old
  // Votes) can be announced and uploaded while a request waits, and no check on this page can see that coming.
  const KV_WAIT_MS = 15 * 60e3;
  async function vaultWindowCheck(ops) {
    const free = [[CONTRACT, window.POOL_ABI, ['remove_liquidity', 'exit_liquidity', 'claim_balance', 'cancel_upgrade', 'set_paused', 'set_token_paused']],
      [CFG.baskets, window.BASKETS_ABI, ['withdraw_sponsor', 'cancel_upgrade']], [CFG.votes, window.VOTES_ABI, ['cancel_upgrade']], [CFG.shareLock, window.SHARELOCK_ABI, ['unlock']]];
    const isFree = c => free.some(([id, abi, names]) => id && c.contract_id === id && names.some(m => epOf(abi, m) === Number(c.entry_point)));
    const known = { [CONTRACT]: ['pool', window.POOL_ABI], [CFG.baskets]: ['Baskets', window.BASKETS_ABI], [CFG.votes]: ['Roadmap votes', window.VOTES_ABI] };
    for (const id of window.AFPCodePin.called(ops.filter(o => !(o && o.call_contract && isFree(o.call_contract))))) {
      if (!known[id]) continue; // the Share lock's code can never change (the pool it calls is in the list too)
      const [name, abi] = known[id];
      // every node by itself, each judged by its own clock: one that hides the window is contradicted by the others
      const seen = await window.AFPCodePin.everyNode(provider, async p => {
        const now = Number(((await p.getHeadInfo()) || {}).head_block_time);
        if (!(now > 0)) throw new Error('no head block time');
        return { now, u: (await new Contract({ id, abi, provider: p }).functions.get_upgrade()).result || {} };
      });
      if (!seen.length) throw new Error(`Could not check the ${name} contract for an announced upgrade. Nothing was sent. Try again in a minute.`);
      const open = seen.find(({ now, u }) => { const at = Number(u.announced_at || 0); return at > 0 && !u.cancelled && now + KV_WAIT_MS >= Number(u.allowed_from || at) && now <= Number(u.allowed_until || 0); });
      if (open) throw new Error(`New code may be uploaded to the ${name} contract until ${upgWhen(open.u.allowed_until)}, and KOIN Vault could send this after that happens. Nothing was sent. Use another wallet, or wait until the upgrade is done.${id === CONTRACT ? ' You can still withdraw liquidity as both tokens.' : ''}`);
    }
  }
  async function send(ops, label, opts = {}) {
    if (W.busy) throw new Error('Another transaction is still in progress.');
    await upgradeCheckOps(ops); // AB-099: read the chain again right before signing (the review screen may have sat open)
    if (!(window.TermsGate && await window.TermsGate.beforeSend())) throw new Error('You need to agree to the Terms of Use before sending a transaction.');
    W.busy = true; renderAll();
    let rcNow = null; // KOIN of mana read just before signing (for the plain mana messages)
    try {
      let id;
      // AB-116: every own contract the transaction calls must still run checked code, read right before it is sent
      if (!window.AFPCodePin) throw new Error('The code check did not load. Refresh the page. Nothing was sent.');
      const pin = () => window.AFPCodePin.check(provider, ops);
      if (viaKV(W.address)) {
        await vaultWindowCheck(ops); // its approval can take minutes: no upload window may be open or about to open
        await pin(); // KOIN Vault signs and sends in one step, so the last check is just before handing it over
        id = await kvSend(ops, label); // KOIN Vault checks mana and builds, signs and submits the transaction itself
      } else {
        const rc = Number(await provider.getAccountRc(W.address)); rcNow = rc / 1e8;
        if (rc < 5e7) throw new Error(window.AFPManaMsg ? AFPManaMsg.low({ mana: rcNow, need: opts.manaNeed }) : 'Not enough mana to send a transaction.');
        const tx = await Transaction.prepareTransaction({ header: { rc_limit: String(manaLimit(rc, ops, opts.rcMax)), payer: W.address }, operations: ops }, provider, W.address);
        const wcMode = viaWC(W.address), psMode = viaPS(W.address);
        toast(wcMode ? 'Check your phone wallet to review and sign.' : psMode ? 'Switch to the Pocket Signer tab, check the transaction and sign it there.' : 'Check the Kondor popup to review and sign.', 'info', 8000);
        let res;
        if (psMode) {
          // Pocket Signer only signs (one request: the mana limit is already set above, no dry run); the client checks
          // the answer is this transaction with one more signature, and this page sends it to the node itself
          if (!window.AFPPocket) throw new Error('Pocket Signer did not load. Refresh and try again. Nothing was signed.');
          const signed = await window.AFPPocket.pocketSigner(W.address).signTransaction(JSON.parse(JSON.stringify(tx)));
          await pin();
          res = await provider.sendTransaction(signed, true);
          res = { ...res, transaction: { ...(res && res.transaction), id: signed.id } };
        } else {
          const signer = wcMode ? await wcSigner(W.address) : kondor.getSigner(W.address);
          // the wallet only signs; what it signed is checked against what was built before it is sent (AB-073)
          res = await AFPSignedCheck.signCheckSend({ signer, provider, tx, rcAvailable: rc, abis: plainAbis }); // (runs the code pin after the check)
        }
        id = res.transaction.id;
        if (res.receipt && res.receipt.reverted) throw new Error('The transaction reverted (the price moved past your minimum). Nothing was traded.');
      }
      logAct({ t: Date.now(), label, id, status: 'sent' });
      // the block's own receipt decides: a block can hold a transaction and still have reverted it
      const got = await window.AFPSignedCheck.landed(provider, id), confirmed = got.state === 'kept';
      if (got.state === 'reverted') { logAct({ id, status: 'reverted' }); throw window.AFPSignedCheck.revertedError(got.logs); }
      if (confirmed) { logAct({ id, status: 'confirmed' }); toast(label + ': confirmed', 'ok'); }
      else { logAct({ id, status: 'sent (not yet confirmed)' }); toast(label + ': sent, but not confirmed yet. Check "Your activity" and your balances before you try again.', 'info', 15000); }
      $('lA').value = ''; $('lB').value = ''; if (window.AFP && AFP.afterSend) AFP.afterSend();
      await refresh();
      return { id, confirmed };
    } catch (e) {
      if (e && e.revertedInBlock) throw e; // it was sent: never reworded into "nothing was sent"
      const msg = String(e && e.message || e);
      if (/reject|denied|cancel/i.test(msg) && !chainRefused(msg)) throw new Error('You rejected the transaction in your wallet. Nothing was sent.'); // a token can say "denied" too
      // node mana errors (busy for ~5 minutes after a send, too little mana, KOIN locked as mana) in plain words.
      // KOIN Vault may pay the mana from its sponsor, so no wallet mana number is quoted there.
      const plain = window.AFPManaMsg && AFPManaMsg.explain(e, { mana: rcNow != null ? rcNow : viaKV(W.address) ? null : W.mana, need: opts.manaNeed, keep: MANA_KEEP });
      if (plain) throw new Error(plain);
      throw e;
    } finally { W.busy = false; renderAll(); }
  }
  function getActs() { try { return JSON.parse(localStorage.getItem('kp-activity') || '[]'); } catch (e) { return []; } }
  function logAct(e) {
    const list = getActs(); const i = list.findIndex(x => x.id === e.id);
    if (i >= 0) list[i] = Object.assign(list[i], e); else list.unshift(e);
    try { localStorage.setItem('kp-activity', JSON.stringify(list.slice(0, 200))); } catch (err) {}
    renderActs();
  }
  function renderActs() {
    const l = getActs();
    // js/activity-list.js: filter by type, sort, short/full/hidden view (display only)
    if (window.AFPActivity) return AFPActivity.render(l, CFG.explorer);
    $('aBody').innerHTML = l.length ? l.map(a => `<tr><td>${esc(new Date(a.t).toLocaleString())}</td><td>${esc(a.label)}</td><td>${esc(a.status)}</td><td><a href="${esc(CFG.explorer + a.id)}" target="_blank" rel="noopener">${esc(String(a.id).slice(6, 14))}…</a></td></tr>`).join('') : '<tr><td colspan="4" class="empty">Nothing yet.</td></tr>';
  }
  function toast(msg, kind = 'info', ms = 6000) {
    const d = document.createElement('div'); d.className = 'toast ' + kind; d.textContent = msg;
    $('toasts').appendChild(d); setTimeout(() => d.remove(), ms);
  }
  function review({ title, intro, rows, warn, confirm = viaKV(W.address) ? 'Continue to KOIN Vault' : viaWC(W.address) ? 'Continue to your phone wallet' : viaPS(W.address) ? 'Continue to Pocket Signer' : 'Confirm in Kondor' }) {
    return new Promise(resolve => {
      const m = $('modal');
      m.querySelector('.mTitle').textContent = title;
      m.querySelector('.mIntro').textContent = intro || '';
      m.querySelector('.mRows').innerHTML = rows.map(([l, v, c]) => `<span>${esc(l)}</span><b class="${c || ''}">${esc(v)}</b>`).join('');
      const w = m.querySelector('.mWarn'); w.hidden = !warn; w.textContent = warn || '';
      const ok = m.querySelector('.mOk'), no = m.querySelector('.mNo'); ok.textContent = confirm;
      const done = v => { m.hidden = true; ok.onclick = no.onclick = null; resolve(v); };
      ok.onclick = () => done(true); no.onclick = () => done(false);
      m.hidden = false; ok.focus();
    });
  }
  const guarded = fn => async (...a) => { try { await fn(...a); } catch (e) { console.error(e); toast(String(e && e.message || e), 'err', 10000); } };

  // ---------- public stats (daily snapshots on the stats branch) ----------
  // ---------- pool stats: every live pool, from the contract now plus the daily snapshots on the stats branch ----------
  let SNAPS = [], SNAPS_AT = 0;
  async function loadSnaps() {
    if (Date.now() - SNAPS_AT < 30 * 60e3 && SNAPS.length) return;
    try {
      const t = await (await fetch('https://data.afewpools.com/stats/pools.jsonl?m=' + Math.floor(Date.now() / 60e3))).text();
      SNAPS = t.trim().split('\n').filter(Boolean).map(l => JSON.parse(l)); SNAPS_AT = Date.now();
    } catch (e) { /* keep what we had */ }
  }
  async function renderStats() { await loadSnaps(); paintStats(); }
  function paintStats() {
    if (!CONTRACT || !$('stBody')) return;
    // value of one share in "pool units": sqrt(ra*rb)/shares. Only fees left in the pool make it grow.
    const val = (ra, rb, sh) => { const n = Number(sh); return n ? Math.sqrt(Number(ra) * Number(rb)) / n : 0; };
    const same = (q, p) => (q.a === T[p.A].id && q.b === T[p.B].id) || (q.a === T[p.B].id && q.b === T[p.A].id);
    const pct = x => (x * 100).toFixed(x < 0.001 ? 4 : 3) + '%';
    const rows = POOLS.map(p => {
      const hist = SNAPS.map(x => ({ at: x.at, q: x.pools.find(q => same(q, p)) })).filter(x => x.q);
      const now = val(p.ra, p.rb, p.total), first = hist[0];
      const g0 = first && val(first.q.ra, first.q.rb, first.q.shares) ? now / val(first.q.ra, first.q.rb, first.q.shares) - 1 : null;
      const old = hist.filter(x => Date.now() - new Date(x.at).getTime() >= 6.5 * 864e5).pop();
      const g7 = old && val(old.q.ra, old.q.rb, old.q.shares) ? now / val(old.q.ra, old.q.rb, old.q.shares) - 1 : null;
      const liq = poolVal(p), kept = g0 != null && liq ? Math.max(0, g0) * liq / (1 + Math.max(0, g0)) : null;
      return `<tr><td>${esc(p.A)} / ${esc(p.B)}</td><td><span class="feeTag">${p.fee / 100}%</span></td><td>${liq ? money(liq) : '—'}</td>
        <td>${g0 == null ? 'first snapshot pending' : `${pct(Math.max(0, g0))}${kept ? ` <span class="mute">(≈ ${money(kept)})</span>` : ''}`}</td>
        <td>${g7 == null ? (first ? 'after 7 days' : '—') : pct(Math.max(0, g7))}</td><td>${first ? esc(first.at.slice(0, 10)) : 'today'}</td></tr>`;
    });
    $('stBody').innerHTML = rows.join('') || '<tr><td colspan="6" class="empty">No pools yet.</td></tr>';
  }

  function renderAll() { renderWallet(); renderPools(); fillSelects(); renderAdd(); renderRem(); renderClaim(); renderFees(); try { paintStats(); } catch (e) { console.warn('stats', e); } if (window.AFP) for (const f of window.AFP.onRefresh) { try { f(); } catch (e) { console.warn(e); } } }
  async function refresh() {
    // independent: one slow or failed read (price, owner, pools, balances) must not stop the others
    const [px, , , ] = await Promise.allSettled([koinUsd(), loadOwner(), loadPools(), loadBalances(), loadClaimables(), loadUpgrades()]).then(r => { r.forEach(x => x.status === 'rejected' && console.warn(x.reason)); return r; });
    if (px.status === 'fulfilled' && px.value) KOIN_USD = px.value;
    $('sKoin').textContent = KOIN_USD ? '$' + KOIN_USD.toFixed(4) : '—';
    $('sKoin').title = !KOIN_USD_SRC ? (KOIN_USD ? '' : UNIT_NOTE) : `From ${KOIN_USD_SRC.used === 1 ? KOIN_USD_SRC.label : `the middle price of ${KOIN_USD_SRC.used} KOIN pools, weighted by the money in each`} (about $${Math.round(KOIN_USD_SRC.depthUsd).toLocaleString('en-US')}; pools holding under $${window.KoinPrice.MIN_POOL_USD} are left out)${KOIN_USD_SRC.thin ? '. Little money behind this price right now: treat it as rough.' : ''}`;
    renderAll();
    // the chain KOIN prices (first-deposit fill, Launch worth) come after the first paint, so a slow node never holds
    // the page; a deposit review reads them again itself before it opens
    const again = () => { renderAdd(); renderPools(); if (window.AFP) for (const f of window.AFP.onRefresh) { try { f(); } catch (e) { console.warn(e); } } };
    // a long lock list never holds back the prices: launch pools stay "Not locked" until it is read, then the page redraws
    const was = LOCKS_AT;
    loadLocks().then(() => { if (LOCKS_AT !== was) again(); }).catch(e => console.warn('locks', e));
    try { await loadChainKoin(); again(); } catch (e) { console.warn('chain prices', e); }
  }

  document.addEventListener('DOMContentLoaded', () => {
    $('notDeployed').hidden = !!CONTRACT;
    $('fContract').textContent = CONTRACT || 'not deployed yet';
    $('wConnect').onclick = guarded(connect);
    $('wConnectWC').onclick = guarded(connectWC);
    $('wConnectWC').hidden = !CFG.walletConnectProjectId;
    $('wConnectKV').onclick = guarded(connectKV);
    $('wConnectPS').onclick = guarded(connectPS);
    $('wDisconnect').onclick = () => { if (KVS) { kvApi('disconnect', { body: kvCreds() }).catch(() => {}); kvForget(); } if (WC) WC.disconnect().catch(() => {}); W.address = null; W.bal = {}; try { localStorage.removeItem('kc-wallet'); localStorage.removeItem('kc-accounts'); } catch (e) {} renderAll(); };
    $('wSwitch').onclick = guarded(() => (viaKV(W.address) ? connectKV() : viaWC(W.address) ? connectWC() : viaPS(W.address) ? connectPS() : connect()));
    // a KOIN Vault session survives a page refresh in this tab only; check it is still live before using it
    try { const k = JSON.parse(sessionStorage.getItem(KV_KEY) || 'null'); if (k && k.sessionId && k.address) { KVS = k; kvApi('status', { query: kvCreds() }).then(st => { if (st.connected && st.address === k.address) kvWatch(); else kvForget(); }, e => { if (e.status === 404 || e.status === 410) kvForget(); else kvWatch(); }); } } catch (e) {}
    $('wPick').onchange = e => guarded(useAccount)(e.target.value);
    $('slip').onchange = () => { renderAdd(); renderRem(); if (window.AFP && AFP.onSlip) AFP.onSlip(); };
    // KOIN | USD switched (top bar or phone More sheet): everything that shows a value is drawn again
    addEventListener('afp:unit', () => { try { renderAll(); } catch (e) { console.warn('unit', e); } });
    document.querySelectorAll('.tabs button').forEach(b => b.onclick = () => {
      document.querySelectorAll('.tabs button').forEach(x => x.classList.toggle('on', x === b));
      $('lAdd').hidden = b.dataset.t !== 'add'; $('lRem').hidden = b.dataset.t !== 'remove';
    });
    document.querySelectorAll('#list th[data-sort] button').forEach(b => b.onclick = () => {
      const k = b.parentElement.dataset.sort;
      SORT = { key: k, dir: SORT.key === k ? -SORT.dir : -1 }; renderPools();
    });
    if ($('pSort')) $('pSort').onchange = () => { SORT = { key: $('pSort').value, dir: -1 }; renderPools(); };
    if ($('pFind')) $('pFind').addEventListener('input', renderPools);
    if ($('pListNote')) $('pListNote').onclick = e => { const b = e.target.closest('[data-list]'); if (!b) return; const k = b.dataset.list; if (k === 'top') { LIST.all = false; LIST.small = false; } else LIST[k] = true; renderPools(); };
    $('lPool').onchange = () => { $('rExitWhy').hidden = true; LEDIT = 'a'; $('lA').value = ''; $('lB').value = ''; renderAdd(); renderRem(); };
    $('lA').oninput = () => { LEDIT = 'a'; renderAdd(); }; $('lB').oninput = () => { LEDIT = 'b'; renderAdd(); };
    $('lAMax').onclick = () => { const p = selPool(); if (p) { const sym = zapOn() ? ($('lZTok').value || p.A) : p.A; let x = W.bal[sym] || 0n; if (sym === 'KOIN') { const m = toRaw(String(Math.max(0, (Number(W.mana) || 0) - MANA_KEEP).toFixed(8))); if (m < x) x = m; } $('lA').value = rawStr(x, T[sym].dec); renderAdd(); } };
    const setZap = on => { $('lZap').checked = on; $('lOne').classList.toggle('on', on); $('lTwo').classList.toggle('on', !on); LEDIT = 'a'; $('lA').value = ''; $('lB').value = ''; renderAdd(); };
    $('lOne').onclick = () => setZap(true);
    $('lTwo').onclick = () => setZap(false);
    $('lZTok').onchange = () => { $('lA').value = ''; renderAdd(); };
    $('lGo').onclick = guarded(doAdd);
    $('rPct').oninput = renderRem; $('rTo').onchange = renderRem; $('rGo').onclick = guarded(removeOrShowExit);
    $('rExit').onclick = guarded(exitOrExplain); $('rMove').onclick = guarded(doMoveShares); $('rMoveTo').oninput = renderRem; $('rHold').onchange = renderRem;
    $('rClaimBody').onclick = e => { const b = e.target.closest('[data-claimbal]'); if (b) guarded(doClaimBalance)(b.dataset.claimbal); };
    $('cGo').onclick = guarded(doCreate);
    // create form: show the market price and fill the second amount at it (the owner can still change it)
    // AB-143: the price comes from the chain (our KOIN pools' reserves), never from the KoinDX API, as the deposit form does
    const cPrice = () => { const a = $('cA').value, b = $('cB').value; return T[a] && T[b] ? chainRatio(a, b) : 0; };
    let cAuto = ''; // the second amount this form filled in itself: never left behind for another token
    const cFill = () => {
      const px = cPrice(), box = $('cAmtB'), x = parseFloat($('cAmtA').value);
      $('cPx').textContent = px ? fmt(px, 8) : '? (no price on chain: check it yourself)';
      if (document.activeElement === box) return;
      if (px && x > 0) box.value = cAuto = (x * px).toFixed(8).replace(/\.?0+$/, '');
      else if (cAuto && box.value === cAuto) { box.value = cAuto = ''; cLabel(); }
    };
    for (const id of ['cA', 'cB']) $(id).addEventListener('change', cFill);
    $('cAmtA').addEventListener('input', cFill);
    for (const id of ['cAmtA', 'cAmtB']) $(id).addEventListener('input', cLabel);
    cLabel();
    $('fsGo').onclick = guarded(doFeeSettings);
    $('fsAccept').onclick = guarded(doFeeAccept);
    $('fsCancel').onclick = guarded(() => doFeeCancel(false));
    $('fsOff').onclick = guarded(() => doFeeCancel(true));
    $('slkOff').onclick = guarded(doLockOff);
    $('slkName').onclick = guarded(doLockName);
    $('slkAccept').onclick = guarded(doLockAccept);
    $('pfGo').onclick = guarded(doPoolFees);
    $('pfPool').onchange = () => { const [a, b] = $('pfPool').value.split('/'); const p = findPool(a, b); if (p) { $('pfFee').value = p.fee / 100; $('pfOwner').value = (p.os ?? 1000) / 100; } };
    $('pzGo').onclick = guarded(doPause);
    $('upDelayOn').onclick = guarded(doDelayOn);
    $('tpGo').onclick = guarded(doTokenPause);
    $('tpTok').onchange = () => renderV5();
    $('gdGo').onclick = guarded(() => doGuardian(false));
    $('gdOff').onclick = guarded(() => doGuardian(true));
    $('lmGo').onclick = guarded(doLimits);
    $('gdPauseAll').onclick = guarded(() => doGuardPause(false));
    $('gdPauseTok').onclick = guarded(() => doGuardPause(true));
    $('feeAll').onclick = guarded(doClaimAll);
    $('upAnnounce').onclick = guarded(doAnnounce);
    $('upCancel').onclick = guarded(doCancelUp);
    $('hoPropose').onclick = guarded(() => doPropose(false));
    $('hoCancel').onclick = guarded(() => doPropose(true));
    $('hoAccept').onclick = guarded(doAcceptOwner);
    $('upSend').onclick = () => { $('upFile').value = ''; $('upFile').click(); };
    $('upFile').onchange = e => { const f = e.target.files && e.target.files[0]; if (f) guarded(doSendPrepared)(f); };
    // the one-time Baskets setup is done once js/pools-config.js names the live contract: hide its button
    $('bkSetup').hidden = !!CFG.baskets;
    $('bkUp').hidden = !CFG.baskets;
    $('bkAnnounce').onclick = guarded(doBkAnnounce);
    $('bkCancel').onclick = guarded(doBkCancel);
    $('bkUpSend').onclick = () => { $('bkUpFile').value = ''; $('bkUpFile').click(); };
    $('bkUpFile').onchange = e => { const f = e.target.files && e.target.files[0]; if (f) guarded(fo => { mustBeCleared(BASKETS_WASM_SHA256, 'Baskets'); return doSendPrepared(fo, BASKETS_TARGET()); })(f); };
    paintBk();
    $('vtUp').hidden = !CFG.votes;
    $('vtAnnounce').onclick = guarded(doVtAnnounce);
    $('vtCancel').onclick = guarded(doVtCancel);
    $('vtUpSend').onclick = () => { $('vtUpFile').value = ''; $('vtUpFile').click(); };
    $('vtUpFile').onchange = e => { const f = e.target.files && e.target.files[0]; if (f) guarded(fo => { mustBeCleared(VOTES_WASM_SHA256, 'Roadmap votes'); return doSendPrepared(fo, VOTES_TARGET()); })(f); };
    paintVt();
    $('vtSetup').hidden = !!CFG.votes;
    $('bkSend').onclick = () => { $('bkFile').value = ''; $('bkFile').click(); };
    $('bkFile').onchange = e => { const f = e.target.files && e.target.files[0]; if (f) guarded(fo => { mustBeCleared(BASKETS_WASM_SHA256, 'Baskets'); return doSendBaskets(fo); })(f); };
    $('vtOpen').hidden = !CFG.votes;
    $('vtOpenBtn').onclick = guarded(doVtOpen);
    $('vtSend').onclick = () => { $('vtFile').value = ''; $('vtFile').click(); };
    $('vtFile').onchange = e => { const f = e.target.files && e.target.files[0]; if (f) guarded(fo => { mustBeCleared(VOTES_WASM_SHA256, 'Roadmap votes'); return doSendVotes(fo); })(f); };
    $('slSetup').hidden = !!lockContract(); // the retired one does not count: its replacement still has to be set up
    if ($('esSetup')) $('esSetup').hidden = !escrowSetupOn();
    $('esSend').onclick = () => { $('esFile').value = ''; $('esFile').click(); };
    $('esFile').onchange = e => { const f = e.target.files && e.target.files[0]; if (f) guarded(doSendEscrow)(f); };
    if ($('obSetup')) $('obSetup').hidden = !!CFG.offers;
    $('obSend').onclick = () => { $('obFile').value = ''; $('obFile').click(); };
    $('obFile').onchange = e => { const f = e.target.files && e.target.files[0]; if (f) guarded(fo => { mustBeCleared(OFFERS_WASM_SHA256, 'offer board'); return doSendOffers(fo); })(f); };
    // AB-221: buttons of a build that is not cleared for upload are off (their handlers refuse it as well)
    for (const [ids, sha] of [[['bkAnnounce', 'bkUpSend', 'bkSend'], BASKETS_WASM_SHA256], [['vtAnnounce', 'vtUpSend', 'vtSend'], VOTES_WASM_SHA256], [['obSend'], OFFERS_WASM_SHA256]]) {
      if (!cleared(sha)) for (const id of ids) if ($(id)) { $(id).disabled = true; $(id).title = 'This build is not cleared for upload'; }
    }
    if ($('swSetup')) {
      $('swSetup').hidden = !swaplockOn();
      $('swSend').onclick = () => { $('swFile').value = ''; $('swFile').click(); };
      $('swFile').onchange = e => { const f = e.target.files && e.target.files[0]; if (f) guarded(doSendSwaplock)(f); };
    }
    $('slSend').onclick = () => { $('slFile').value = ''; $('slFile').click(); };
    $('slFile').onchange = e => { const f = e.target.files && e.target.files[0]; if (f) guarded(doSendSharelock)(f); };
    $('feeBody').onclick = e => { const b = e.target.closest('[data-claim]'); if (b) guarded(doClaim)(b.dataset.claim, b.dataset.hold || null); };
    let saved = null; try { saved = localStorage.getItem('kc-wallet'); } catch (e) {}
    if (saved) W.address = saved;
    $('cA').addEventListener('change', () => { $('cAxRow').hidden = $('cA').value !== '__other'; });
    $('cB').addEventListener('change', () => { $('cBxRow').hidden = $('cB').value !== '__other'; });
    const discover = () => discoverPools().then(added => { if (added) return loadMarket().then(refresh); }).catch(e => console.warn('discover', e)).then(() => { if (!FOUND) { FOUND = true; renderPools(); } });
    loadCache(); FOUND = POOLS.length > window.POOLS_CONFIG.pairs.length; loadKdxCache(); renderActs(); renderAll(); loadMarket().then(renderAdd); const first = refresh(); first.then(renderStats).catch(e => console.warn('stats', e)); first.catch(() => {}).then(discover); // the pool search never waits for the statistics file
    // a failed read (a slow or busy node) tries again after 30 seconds instead of waiting 5 minutes with no number
    let volRetry = null;
    const vol = () => loadVolume().catch(e => { console.warn('volume', e); if (!volRetry) volRetry = setTimeout(() => { volRetry = null; vol(); }, 30e3); });
    setTimeout(vol, 1500); setInterval(vol, 5 * 60e3);
    setInterval(renderStats, 30 * 60e3);
    setInterval(discover, 600000);
    setInterval(refresh, 20000);
  });

  window.KP = { quote, toRaw, fromRaw, get pools() { return POOLS; } };
  // for js/pools-insights.js (positions and charts)
  window.AFP = { upgradeCheck, T, CONTRACT, siteIds, guardedLaunch, notLocked, lockState, lockWarn, MANA_KEEP, provider, fmt, fromRaw, toRaw, rawStr, usd, short, esc, pxOf, chainKoin: sym => CHAIN_KOIN[sym] || 0, chainKoinDepth: sym => CHAIN_DEPTH[sym] || 0, pb, b64, onRefresh: [], get pools() { return POOLS; }, get wallet() { return W.address; },
    get W() { return W; }, get KOIN_USD_SRC() { return KOIN_USD_SRC; }, get KDX_RAW() { return KDX_RAW; }, get KDX_DONE() { return KDX_DONE; }, pool, periphery, PERIPHERY, op, send,
    // values in the visitor's unit (KOIN or USD, js/koin-value.js): val(sym, whole tokens) -> number, money(number) -> text
    inKoin, koinOf, money, val: (sym, x) => (T[sym] ? x * (inKoin() ? koinOf(sym) : usdPx(sym)) : 0), review, ensureConnected, guarded, slipBps, lookupToken, loadPools, toast, big,
    addAbi: (id, abi) => { if (!plainAbis[id]) plainAbis[id] = JSON.parse(JSON.stringify(abi || TOKEN_ABI)); } }; // abi: another contract's calls (KoinCity page)
})();
