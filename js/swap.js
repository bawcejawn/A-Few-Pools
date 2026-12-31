// Swap any Koinos token at the best price across the venues this page supports (A Few Pools and KoinDX).
// - Pick token A, then token B from the tokens it can actually reach (direct pairs first).
// - Routes of up to 3 hops are compared on live reserves; a large trade can be split across up to 3 routes
//   when that gives more in total. Everything is one transaction, each route with its own minimum.
(() => {
  const $ = id => document.getElementById(id);
  const A = () => window.AFP;
  const KOIN = ((window.POOLS_CONFIG_OVERRIDE || window.POOLS_CONFIG || {}).tokens || []).find(t => t.sym === 'KOIN')?.id || '19GYjDBVXU7keLbYvMLazsGQn3GTWHjHkK', VHP = '12Y5vW6gk8GceH53YfRkRre2Rrcsgw7Naq';
  const normId = id => (id === 'koin' ? KOIN : id === 'vhp' ? VHP : id);
  const pathId = id => (id === KOIN ? 'koin' : id === VHP ? 'vhp' : id);
  const esc = s => String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const MIN_POOL_USD = 5;        // ignore dust pools when routing
  // the same for KoinDX pools read from the chain while KoinDX's server is down (js/koindx-pools.js): their size is known
  // in KOIN, and in dollars only when KOIN has a trustworthy dollar price ($5 is about 500 KOIN at $0.01)
  const MIN_POOL_KOIN = 500;
  const SPLIT_GAIN = 0.002;      // split only when it beats the best single route by 0.2%+
  // Aggregator fee: 0.1%, only when no part of the swap goes through an A Few Pools pool (pool trading fees, ours and
  // KoinDX's, apply on every hop either way; they are in the quote). Paid in the token you sell when it is KOIN, VHP,
  // UP, vETH, vUSDT or vUSDC, otherwise out of what you get (see FEE_TOKENS). Sent to the operator's bot wallet (used
  // for VHP buys and liquidity). Shown before signing; see the Terms.
  const FEE_BPS = 10n, FEE_TO = (window.POOLS_CONFIG && window.POOLS_CONFIG.feeTo) || '17sSArs9dkLDbDjt9Vj3vjKz3Uw3o7pvQJ';
  // Carl 2026-12-04: the fee is paid in the token you sell only when it is one of these six (the bot keeps or uses
  // them). Selling any other token, the fee comes out of what you get instead, after your swap: KOIN, or another of
  // these six. A swap between two other tokens pays no fee. So no small piles of other tokens reach the bot.
  const FEE_TOKENS = new Set([KOIN, VHP, '17t977jJZ7DYKPQsjqtStbpvmde1DditXW' /* UP */, '1Tf1QKv3gVYLjq34yURSHw5ErTYbFjqTG' /* vETH */,
    '12VoHz41a4HtfiyhTWbg9RXqGMRbYk6pXh' /* vUSDT */, '1N8iYrYEJdCVK1rhbqv3qZUzHcpoeKmFnj' /* vUSDC */]);
  const touchesOwn = r => r.parts.some(p => p.route.hops.some(h => h.pool.venue === 'own'));

  // ---------- tokens ----------
  const TOK = new Map(); // id -> {id, sym, name, dec, logo, listed}
  const KDX_LIST = new Set(); // addresses on KoinDX's own token list (the dust sweep sells only these and official tokens)
  // (always the same object per token: sureDec writes the decimals it read on chain to the one it started with, so a token
  // list that lands during that read can't leave the list's decimals in place)
  const addTok = t => { const id = normId(t.id); if (!TOK.has(id)) TOK.set(id, { listed: false }); return Object.assign(TOK.get(id), t, { id }); };
  // tokens pasted by address, remembered in this browser: only well-formed entries (a real address, sane decimals)
  const custom = () => { let l = []; try { l = JSON.parse(localStorage.getItem('afp-custom-tokens') || '[]'); } catch (e) {} return (Array.isArray(l) ? l : []).filter(t => t && typeof t.id === 'string' && /^1[1-9A-HJ-NP-Za-km-z]{25,34}$/.test(t.id) && Number.isInteger(+t.dec) && +t.dec >= 0 && +t.dec <= 18).map(t => ({ id: t.id, sym: String(t.sym || 'TOKEN').replace(/[^\w.-]/g, '').slice(0, 12) || 'TOKEN', name: String(t.name || '').slice(0, 40), dec: +t.dec, unread: true })); };
  // copycat / known-scam block (js/token-safety.js blockReason): the reason a token must never be traded, or null.
  // Trusted names = official tokens and KoinDX's token list. Never blocked by name: those, plus the site's own pool
  // tokens (listed: the owner created those pools). Pastes and tokens only seen in someone's KoinDX pool are checked.
  const isOff = id => !!(window.OFFICIAL_TOKENS && typeof window.OFFICIAL_TOKENS.isOfficial === 'function' && window.OFFICIAL_TOKENS.isOfficial('koinos', id));
  // the trusted names, rebuilt only when KoinDX's list grows (it is read in the route search and the picker)
  let TRUSTED = null, TRUSTED_N = -1;
  const trusted = () => {
    if (!TRUSTED || TRUSTED_N !== KDX_LIST.size) { TRUSTED_N = KDX_LIST.size; TRUSTED = [...((window.OFFICIAL_TOKENS || {}).koinos || []).map(t => ({ sym: t.sym, id: normId(t.id) })), ...[...KDX_LIST].map(id => TOK.get(id)).filter(Boolean)]; }
    return TRUSTED;
  };
  // the name check reads the symbol the chain gave (raw) and the one the page shows (sym): the shown one has lost its
  // odd characters, so a look-alike is only visible in raw, and a harmless-looking raw may be shown as a trusted name
  const nameWhy = (t, id, listed) => {
    const S = window.AFPSafety, x = { id, official: isOff(id), listed: listed || isOff(id) };
    return (t.raw ? S.blockReason({ ...x, sym: t.raw }, trusted()) : null) || S.blockReason({ ...x, sym: t.sym }, trusted());
  };
  function blockedWhy(id) {
    const S = window.AFPSafety, t = TOK.get(id) || { id, sym: '', listed: false };
    // a listed token can only be blocked by the address list: no need for the name comparison
    if (S && S.blockReason && (t.listed || isOff(id))) return S.blockReason({ sym: t.sym, id, official: isOff(id), listed: true }, []);
    // no safety script means no block check: then nothing may be traded that is not on a list
    if (!S || !S.blockReason) return t.listed || isOff(id) ? null : 'Blocked: the token safety check did not load. Reload the page.';
    return nameWhy(t, id, !!t.listed);
  }
  // the same check for a token looked up by address that is not in the list yet (a paste)
  const blockFor = t => { const S = window.AFPSafety, id = normId(t.id); if (TOK.has(id)) { if (t.raw) TOK.get(id).raw = t.raw; return blockedWhy(id); } if (!S || !S.blockReason) return isOff(id) ? null : 'Blocked: the token safety check did not load. Reload the page.'; return nameWhy(t, id, false); };
  // KoinDX's token list is requested as soon as this script loads, alongside KoinDX's pool list (not after it)
  // (6 seconds at most: the swap box waits for it. Without it no token counts as on KoinDX's list: the official tokens
  // still do, and any other token needs its code check, checkCodes below)
  // A list that comes later is still used: it also names the tokens a copycat is compared with.
  let STARTED = false, listLate = false;
  const LISTREQ = (async () => (await (await fetch('https://tokens.koindx.com/mainnet.json')).json()).tokens || [])();
  let TOKLIST = Promise.race([LISTREQ, new Promise((_, no) => setTimeout(() => { listLate = true; no(new Error('no answer in time')); }, 6000))]);
  LISTREQ.then(l => { if (!listLate) return; TOKLIST = Promise.resolve(l); if (STARTED) return loadTokens().then(poolsChanged); }).catch(() => {});
  TOKLIST.catch(() => {});
  // KoinDX's token list is third-party data: it may ADD tokens, never change the decimals or symbol of the site's own
  // tokens (js/pools-config.js) or the official list (js/official-tokens.js), because decimals turn the typed amount
  // into the signed amount (audit round 3, AB-044). Its other entries need whole-number decimals 0-18, and the swap
  // still reads a token's decimals from its own contract before it is used to pay or receive (sureDec below).
  async function loadTokens() {
    const own = new Set();
    // the site's own tokens count as listed; a launched token found in one of our pools does NOT (AB-075): it gets the
    // "not on KoinDX's list" label and the look-alike check unless KoinDX's list itself names it below
    const site = A().siteIds ? A().siteIds() : null; // (a page without the Pools engine: every token it knows is its own)
    for (const t of Object.values(A().T)) { const mine = !site || site.has(t.id); addTok({ id: t.id, sym: t.sym, name: t.name || t.sym, dec: t.dec, listed: mine, decOk: true }); if (t.raw) TOK.get(normId(t.id)).raw = t.raw; if (mine) own.add(normId(t.id)); }
    const official = new Map(((globalThis.OFFICIAL_TOKENS || {}).koinos || []).map(t => [normId(t.id), t]));
    try {
      for (const t of await TOKLIST) {
        if (!t || typeof t.address !== 'string') continue;
        const id = normId(t.address), off = official.get(id), dec = Number(t.decimals);
        if (own.has(id) || (TOK.get(id) && TOK.get(id).decOk && !off)) { const cur = TOK.get(id); cur.listed = true; if (!cur.logo && t.logoURI) cur.logo = t.logoURI; KDX_LIST.add(id); continue; }
        if (off) { addTok({ id, sym: off.sym, name: off.name || off.sym, dec: off.dec, logo: t.logoURI, listed: true, decOk: true }); KDX_LIST.add(id); continue; }
        if (String(t.decimals).trim() === '' || !Number.isInteger(dec) || dec < 0 || dec > 18) { console.warn('token list: bad decimals for', id); continue; }
        const x = addTok({ id, sym: t.symbol, name: t.name, dec, logo: t.logoURI, listed: true });
        KDX_LIST.add(x.id);
      }
    } catch (e) { console.warn('token list', e); }
    for (const t of custom()) if (!TOK.has(t.id)) addTok({ ...t, listed: false });
  }

  // a token's decimals as its own contract reports them, read once before it is used to pay or receive. The site's
  // own and official tokens keep their fixed values; any other token (from KoinDX's lists or a pool) is read on chain
  // and its decimals replaced by the chain's (AB-044). A token whose contract gives no sane decimals can't be swapped.
  async function sureDec(id) {
    const t = TOK.get(id);
    if (!t) return;
    // decimals already known (a token of our own pools): the copycat check still applies, before anything is planned
    if (t.decOk) { const why = blockedWhy(id); if (why) throw new Error(`${t.sym} (${id}): ${why}`); return; }
    if (t.decFail && Date.now() - t.decFail < 60e3) throw new Error(`${t.sym} (${id}): its decimals could not be read from its contract. Try again in a minute.`);
    if (isOff(id)) { const off = ((window.OFFICIAL_TOKENS || {}).koinos || []).find(x => normId(x.id) === id); if (off) { t.dec = off.dec; t.decOk = true; return; } }
    let c; try { c = await A().lookupToken(id); } catch (e) { t.decFail = Date.now(); throw e; }
    // a paste remembered from an earlier visit has only its cleaned name: check the chain's own before it is used
    if (c && c.raw) t.raw = c.raw;
    { const why = blockedWhy(id); if (why) throw new Error(`${t.sym} (${id}): ${why}`); }
    const d = Number(c && c.dec);
    if (!Number.isInteger(d) || d < 0 || d > 18) throw new Error(`${t.sym} (${id}) reports ${c && c.dec} decimals on chain, which no real token uses. Nothing was sent.`);
    if (d !== t.dec) console.warn('decimals from chain differ from the list for', id, t.dec, '->', d);
    t.dec = d; t.decOk = true;
  }

  // ---------- pools (edges) ----------
  // {venue, id, t: [id0, id1], r: [BigInt, BigInt], fee (bps), usd}
  let POOLS = [];
  function buildPools() {
    const out = [];
    for (const p of A().KDX_RAW || []) {
      const t0 = normId(p.token0.id), t1 = normId(p.token1.id);
      const d0 = +p.token0.decimals || (TOK.get(t0) || {}).dec || 8, d1 = +p.token1.decimals || (TOK.get(t1) || {}).dec || 8;
      if (!TOK.has(t0)) addTok({ id: t0, sym: p.token0.symbol, name: p.token0.name || p.token0.symbol, dec: d0 });
      if (!TOK.has(t1)) addTok({ id: t1, sym: p.token1.symbol, name: p.token1.name || p.token1.symbol, dec: d1 });
      const r0 = BigInt(Math.floor((+p.reserve0 || 0) * 10 ** d0)), r1 = BigInt(Math.floor((+p.reserve1 || 0) * 10 ** d1));
      if (r0 > 0n && r1 > 0n) out.push({ venue: 'koindx', id: p.id, t: [t0, t1], r: [r0, r1], fee: 25, usd: +p.reserveUSD || 0, koin: +p.koin || 0, live: false });
    }
    const T = A().T;
    for (const p of A().pools) {
      if (!p.ra || !p.rb || !T[p.A] || !T[p.B]) continue;
      if (A().guardedLaunch && A().guardedLaunch(p)) continue; // AB-117: a launch pool not properly launched (dust or not locked)
      const usd = A().pxOf ? (A().fromRaw(p.ra, T[p.A].dec) * A().pxOf(p.A) + A().fromRaw(p.rb, T[p.B].dec) * A().pxOf(p.B)) : 1e6;
      out.push({ venue: 'own', id: `own:${p.A}/${p.B}`, t: [T[p.A].id, T[p.B].id], r: [p.ra, p.rb], fee: p.fee, usd: usd || 1e6, live: true });
    }
    POOLS = out.filter(p => p.usd >= MIN_POOL_USD || p.koin >= MIN_POOL_KOIN || p.venue === 'own');
  }
  const adj = () => { const m = new Map(); for (const p of POOLS) for (const [a, b] of [[p.t[0], p.t[1]], [p.t[1], p.t[0]]]) { if (!m.has(a)) m.set(a, new Map()); const n = m.get(a); if (!n.has(b)) n.set(b, []); n.get(b).push(p); } return m; };

  // live KoinDX reserves (token0 order), cached 12 s. The cache holds the request itself, so a pool that several
  // routes (or the fee quote) need at the same moment is read from the chain once, not once per route.
  const liveCache = new Map();
  // The pair's two tokens, read from the pair contract itself (get_tokens, 0x7d5b5ed7) once per page load (AB-072):
  // KoinDX's API names the pair and its token order; the chain must agree before its reserves price a swap.
  const PAIR_TOKENS = new Map();
  function pairTokens(id) {
    if (!PAIR_TOKENS.has(id)) {
      const q = (async () => {
        const x = A().pb(A().b64((await A().provider.call('chain.read_contract', { contract_id: id, entry_point: 0x7d5b5ed7, args: '' })).result));
        if (!x[1] || !x[2] || typeof x[1] === 'bigint' || typeof x[2] === 'bigint') throw new Error('the pair did not name its tokens');
        return [normId(utils.encodeBase58(x[1])), normId(utils.encodeBase58(x[2]))];
      })();
      PAIR_TOKENS.set(id, q);
      q.catch(() => { if (PAIR_TOKENS.get(id) === q) PAIR_TOKENS.delete(id); });
    }
    return PAIR_TOKENS.get(id);
  }
  function live(p) {
    if (p.venue !== 'koindx') return Promise.resolve(p);
    const c = liveCache.get(p.id); if (c && Date.now() - c.at < 12000) return c.q;
    const q = (async () => {
      const [d, tk] = await Promise.all([
        A().provider.call('chain.read_contract', { contract_id: p.id, entry_point: 0x6d0c5abf, args: '' }).then(r => A().pb(A().b64(r.result))),
        pairTokens(p.id),
      ]);
      // a pair whose tokens on chain (get_tokens, 0x7d5b5ed7, read by pairTokens) are not the ones the API listed, or
      // in another order, is never used
      if (tk[0] !== p.t[0] || tk[1] !== p.t[1]) { console.warn('KoinDX pair tokens differ from the API', p.id); return { ...p, r: [0n, 0n], live: true, bad: true }; }
      return { ...p, r: [d[2] || 0n, d[3] || 0n], live: true };
    })();
    liveCache.set(p.id, { at: Date.now(), q });
    q.catch(() => { if (liveCache.get(p.id) && liveCache.get(p.id).q === q) liveCache.delete(p.id); }); // a failed read is retried next time
    return q;
  }

  // ---------- route maths ----------
  const hopOut = (pool, from, x, st) => {
    const i = pool.t[0] === from ? 0 : 1, r = (st && st.get(pool.id)) || pool.r;
    return LoopCore.hopOut({ rin: r[i], rout: r[1 - i], venue: pool.venue, feeBps: pool.fee }, x);
  };
  // route = {hops: [{pool, from, to}]}
  function routeOut(route, x, st) {
    let v = x;
    for (const h of route.hops) { v = hopOut(h.pool, h.from, v, st); if (v <= 0n) return 0n; }
    return v;
  }
  function applyRoute(route, x, st) {
    let v = x;
    for (const h of route.hops) {
      const r = [...(st.get(h.pool.id) || h.pool.r)], i = h.pool.t[0] === h.from ? 0 : 1;
      const out = hopOut(h.pool, h.from, v, st);
      r[i] += v; r[1 - i] -= out; st.set(h.pool.id, r); v = out;
    }
    return v;
  }
  // tokens never used as a middle hop (config `routeAvoid`; the page test uses it for the local chain's KOIN, which has no approve)
  const AVOID = new Set(((window.POOLS_CONFIG_OVERRIDE || window.POOLS_CONFIG || {}).routeAvoid) || []);
  // a middle token must be on a list or, in the swap box only (code), run code we have checked (CODE_OK, filled by
  // checkCodes); never a blocked one. Rebalance and the dust sweep keep listed middles only (their reviews show no
  // per-token safety card, and the sweep could not sell a leftover of an unlisted middle token).
  const middleOk = (id, code = false) => !!(TOK.get(id) && (TOK.get(id).listed || (code && CODE_OK.has(id)))) && !blockedWhy(id);
  // ---------- unlisted tokens with known code (js/token-safety.js KNOWN_CODE) ----------
  // Read-only: the chain's record of a token's code. Ids whose code matched (CODE_OK) and ids already read (CODE_SEEN).
  const CODE_OK = new Set(), CODE_SEEN = new Set();
  async function codeMatches(id) {
    const S = window.AFPSafety, P = A().provider;
    if (!S || !S.knownCode || !P || typeof P.invokeGetContractMetadata !== 'function') return false;
    const r = await P.invokeGetContractMetadata(id);
    return !!(r && r.value && S.knownCode(r.value.hash));
  }
  // checks the unlisted tokens that sit in usable pools, a few at a time, then re-quotes if a new middle step opened up
  let codeRun = null;
  function checkCodes() {
    if (codeRun) return codeRun;
    codeRun = (async () => {
      const todo = [...new Set(POOLS.flatMap(p => p.t))].filter(id => TOK.has(id) && !TOK.get(id).listed && !CODE_SEEN.has(id) && !blockedWhy(id)).slice(0, 80);
      let added = false;
      for (let i = 0; i < todo.length; i += 4) {
        await Promise.all(todo.slice(i, i + 4).map(async id => {
          try { if (await codeMatches(id)) { CODE_OK.add(id); added = true; } CODE_SEEN.add(id); } catch (e) { /* not read: stays out, tried again next time */ }
        }));
      }
      if (added) requote();
      if (added && $('sSafety')) renderSafety();
    })().finally(() => { codeRun = null; });
    return codeRun;
  }
  // re-quote the way the user is typing: "You get" (EDIT 'out') solves for the pay amount, else a normal quote
  function requote() {
    if ($('sIn') && ($('sIn').value || ($('sOut') && $('sOut').value))) { if (EDIT === 'out') { clearTimeout(timer); timer = setTimeout(solveIn, 250); } else schedule(); }
  }
  // more pools or tokens came in after the swap box started: check the new tokens' code and quote again
  async function poolsChanged() {
    if (!STARTED) return; // the start below does all of this itself
    buildPools(); requote();
    if ($('sSafety')) renderSafety();
    if (codeRun) await codeRun.catch(() => {});
    await checkCodes();
  }
  function paths(from, to, maxHops = 3, anyMiddle = false, code = false) {
    const g = adj(), out = [];
    const walk = (at, seen, hops) => {
      if (out.length > 400) return;
      for (const [nb, pools] of (g.get(at) || new Map())) {
        if (seen.has(nb)) continue;
        for (const pool of pools) {
          const h = [...hops, { pool, from: at, to: nb }];
          if (nb === to) out.push({ hops: h });
          // a middle token's code runs inside the user's signed transaction: never route THROUGH an unlisted token
          // (one the user picked as "pay" or "get" is shown with its full address and a warning instead)
          else if (h.length < maxHops && !AVOID.has(nb) && (anyMiddle || middleOk(nb, code))) walk(nb, new Set([...seen, nb]), h);
        }
      }
    };
    walk(from, new Set([from]), []);
    return out;
  }
  // for the routing tests only: never exposed on the live site (AB-039); the tests set window.AFP_TEST
  if (window.AFP_TEST === true) window.AFPSwapTest = { start: () => { STARTED = true; }, poolsChanged: () => poolsChanged(), swapMana: r => swapMana(r), swapRcMax: r => swapRcMax(r), paths, addTok, checkCodes: () => checkCodes(), codeOk: id => CODE_OK.has(id), setPools: p => { POOLS = p; }, best: (...a) => best(...a), quoteWithFee: (...a) => quoteWithFee(...a), safetyHtml: ids => safetyHtml(ids), maxUnderImpact: (...a) => maxUnderImpact(...a), impactLine: (...a) => impactLine(...a), infoHtml: (...a) => infoHtml(...a), poolFeePct: r => poolFeePct(r), planLegs: (...a) => planLegs(...a), segments: (...a) => segments(...a), loadTokens: () => loadTokens(), sureDec: id => sureDec(id), tokInfo: id => TOK.get(id) }; // for the routing tests only
  // rough: price on the last known reserves only (no chain reads). Used to show an estimate at once while the live
  // quote loads; a rough quote is never used to build a transaction.
  // base (optional): pool id -> reserves after earlier legs of the same rebalance (planLegs), so each leg is priced
  // on the pools as the earlier legs leave them. Without it, the pools as read (the normal swap).
  async function best(from, to, amt, { rough = false, base = null, code = false } = {}) {
    if (!amt || from === to) return null;
    buildPools();
    let cands = paths(from, to, 3, false, code).map(r => ({ ...r, est: routeOut(r, amt, base) })).filter(r => r.est > 0n).sort((a, b) => (b.est > a.est ? 1 : -1)).slice(0, 8);
    if (!cands.length) return null;
    // re-price the candidates on live reserves: every pool they use is read at the same time, each pool once
    if (!rough) {
      const uniq = new Map(); for (const r of cands) for (const h of r.hops) uniq.set(h.pool.id, h.pool);
      const fresh = new Map(await Promise.all([...uniq.values()].map(async p => [p.id, await live(p)])));
      for (const r of cands) for (const h of r.hops) h.pool = fresh.get(h.pool.id);
    }
    for (const r of cands) r.out = routeOut(r, amt, base);
    cands = cands.filter(r => r.out > 0n).sort((a, b) => (b.out > a.out ? 1 : -1));
    if (!cands.length) return null;
    const single = cands[0];
    // split: hand out the amount in 10 slices, each to whichever route pays most for it right now
    const top = cands.slice(0, 3), st = new Map(base || []), alloc = top.map(() => 0n);
    const N = 10n, slice = amt / N;
    for (let k = 0n; k < N; k++) {
      const x = k === N - 1n ? amt - slice * (N - 1n) : slice;
      let bi = 0, bo = -1n;
      top.forEach((r, i) => { const o = routeOut(r, x, st); if (o > bo) { bo = o; bi = i; } });
      applyRoute(top[bi], x, st); alloc[bi] += x;
    }
    const parts = top.map((r, i) => ({ route: r, amt: alloc[i] })).filter(p => p.amt > 0n);
    // price the parts one after another on one pool state: two routes can share a pool, and the second then gets
    // the price the first one left (pricing each alone overstated the total and could fail the minimum)
    const seqSt = new Map(base || []);
    parts.forEach(p => { p.out = applyRoute(p.route, p.amt, seqSt); });
    const splitOut = parts.reduce((s, p) => s + p.out, 0n);
    const useSplit = parts.length > 1 && Number(splitOut) > Number(single.out) * (1 + SPLIT_GAIN);
    const chosen = useSplit ? parts : [{ route: single, amt, out: single.out }];
    const total = chosen.reduce((s, p) => s + p.out, 0n);
    // spot (no size) for price impact, from the best route
    const spot = single.hops.reduce((m, h) => { const i = h.pool.t[0] === h.from ? 0 : 1, rr = (base && base.get(h.pool.id)) || h.pool.r; return m * Number(rr[1 - i]) / Number(rr[i]) * (1 - h.pool.fee / 10000); }, 1);
    const ownAlone = cands.filter(r => r.hops.every(h => h.pool.venue === 'own'))[0];
    return { from, to, amt, parts: chosen, out: total, single: single.out, split: useSplit, spot, ownAlone: ownAlone ? ownAlone.out : 0n, route1: single };
  }

  // Largest amount the best single route takes with at most `pct`% price impact (pool fees included, as in the
  // quote), from the reserves already read for this quote: no extra chain reads. Display only (idea #9).
  function maxUnderImpact(route, spot, pct) {
    if (!route || !route.hops || !route.hops.length || !(spot > 0)) return 0n;
    const h0 = route.hops[0], rin = h0.pool.r[h0.pool.t[0] === h0.from ? 0 : 1];
    const ok = x => { const o = routeOut(route, x); return o > 0n && 1 - Number(o) / (Number(x) * spot) <= pct / 100; };
    // start at a millionth of the reserve: far smaller amounts lose their price to whole-unit rounding
    let lo = rin / 1000000n, hi = rin; // impact at a whole reserve is ~50%, far past any pct we ask for
    if (lo < 1n || !ok(lo)) return 0n;
    for (let i = 0; i < 60 && hi - lo > 1n; i++) { const mid = (lo + hi) / 2n; if (ok(mid)) lo = mid; else hi = mid; }
    return lo;
  }

  // Quote including the fee: if the best way avoids our pools, 0.1% of what you pay is the fee and the rest is
  // routed. The fee is a plain transfer of the token you pay with to the operator's bot wallet, inside your swap
  // transaction (a transfer can't make the swap fail). KOIN stays KOIN; the bot converts any other token to KOIN.
  // Selling a token that is not in FEE_TOKENS: the whole amount is routed and 0.1% of what it gives is the fee (fee.after),
  // sent after the swaps; `out` is what you keep (`gross` minus the fee) and the swap minimums cover the fee too.
  async function quoteWithFee(from, to, amt, opt = {}) {
    const full = await best(from, to, amt, opt);
    if (!full || !full.out || touchesOwn(full)) return full && Object.assign(full, { fee: null });
    if (!FEE_TOKENS.has(normId(from))) {
      const feeOut = FEE_TOKENS.has(normId(to)) ? full.out * FEE_BPS / 10000n : 0n;
      if (feeOut <= 0n) return Object.assign(full, { fee: null }); // between two other tokens, or 0.1% rounds to nothing
      let koin = normId(to) === KOIN ? feeOut : null;
      if (koin == null) { try { const k = await best(to, KOIN, feeOut, opt); koin = k && k.out ? k.out : null; } catch (e) {} }
      return Object.assign(full, { gross: full.out, out: full.out - feeOut, fee: { token: normId(to), feeIn: feeOut, after: true, koin }, amt });
    }
    const feeIn = amt * FEE_BPS / 10000n;
    if (feeIn <= 0n) return Object.assign(full, { fee: null }); // a dust amount: 0.1% rounds to nothing
    const net = await best(from, to, amt - feeIn, opt);
    if (!net || !net.out) return Object.assign(full, { fee: null });
    if (touchesOwn(net)) return Object.assign(net, { fee: null, amt });
    let koin = from === KOIN ? feeIn : null;
    if (koin == null) { try { const k = await best(from, KOIN, feeIn, opt); koin = k && k.out ? k.out : null; } catch (e) {} }
    return Object.assign(net, { fee: { token: from, feeIn, koin }, amt });
  }

  // ---------- UI state ----------
  let FROM = KOIN, TO = null, ROUTE = null, seq = 0, timer = null, BAL = {};
  const tok = id => TOK.get(id) || { id, sym: id.slice(0, 6) + '…', dec: 8, name: id };
  const fmtAmt = (raw, id) => A().fmt(A().fromRaw(raw, tok(id).dec), 8);
  const logo = t => t.logo ? `<img src="${esc(t.logo)}" alt="" loading="lazy">` : `<img alt="" src="data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 22 22'%3E%3Ccircle cx='11' cy='11' r='11' fill='%23262b3a'/%3E%3C/svg%3E">`;
  function btn(el, id) { const t = id ? tok(id) : null; el.innerHTML = t ? `${logo(t)}${esc(t.sym)}` : 'Select'; }
  const venue = v => (v === 'own' ? 'A Few Pools' : 'KoinDX');
  const routeLabel = r => r.hops.map((h, i) => `${i ? '' : esc(tok(h.from).sym) + ' → '}${esc(tok(h.to).sym)} <span class="mute">(${venue(h.pool.venue)} ${h.pool.fee / 100}%)</span>`).join(' → ');

  // fresh: read the chain now instead of the cached value (the dust sweep sells whole balances, so it must not use an old one)
  async function balance(id, { fresh = false } = {}) {
    const W = A().W; if (!W.address) return null;
    const t = Object.values(A().T).find(x => x.id === id);
    if (!fresh && t && W.bal[t.sym] != null) return W.bal[t.sym];
    if (!fresh && BAL[id] != null) return BAL[id];
    try { const c = new Contract({ id, abi: TOKEN_ABI, provider: A().provider }); BAL[id] = A().big((await c.functions.balanceOf({ owner: W.address })).result?.value); return BAL[id]; } catch (e) { return null; }
  }
  function reachable(from) {
    const g = adj(), direct = new Set((g.get(from) || new Map()).keys()), more = new Set();
    for (const a of direct) for (const b of (g.get(a) || new Map()).keys()) { if (b !== from && !direct.has(b)) more.add(b); for (const c of (g.get(b) || new Map()).keys()) if (c !== from && !direct.has(c)) more.add(c); }
    return { direct, more };
  }

  function schedule() { EDIT = 'in'; clearTimeout(timer); timer = setTimeout(quote, 250); }
  // typed "You get": find the pay amount whose quote (fees and price impact included) reaches it, then quote that.
  // The swap itself stays exact-input with a minimum out.
  let EDIT = 'in', oseq = 0;
  async function solveIn() {
    const me = ++oseq;
    if (!TO) return;
    try { await Promise.all([sureDec(FROM), sureDec(TO)]); } catch (e) { console.warn('decimals', e); }
    if (me !== oseq) return;
    const want = A().toRaw($('sOut').value, tok(TO).dec);
    if (!want) { $('sIn').value = ''; EDIT = 'in'; ROUTE = null; return render(); }
    $('sGo').textContent = 'Working out how much to pay…'; $('sGo').disabled = true;
    try {
      const outOf = async x => { const r = await quoteWithFee(FROM, TO, x, { code: true }); return r && r.out ? r.out : 0n; };
      const probe = 10n ** BigInt(tok(FROM).dec);
      const o1 = await outOf(probe); if (me !== oseq) return;
      if (!o1) { ROUTE = { from: FROM, to: TO, amt: 0n, out: 0n, parts: [] }; return render(); }
      // grow until it's enough (a pool can only give so much), then narrow down
      let lo = 0n, hi = want * probe / o1 + 1n, n = 0;
      while ((await outOf(hi)) < want && n++ < 40) { lo = hi; hi *= 2n; if (me !== oseq) return; }
      if (n > 40 || (await outOf(hi)) < want) { $('sGo').textContent = 'The pools can\'t give that much'; return; }
      for (let i = 0; i < 60 && hi - lo > 1n; i++) { const mid = (lo + hi) / 2n; if ((await outOf(mid)) >= want) hi = mid; else lo = mid; if (me !== oseq) return; }
      $('sIn').value = A().rawStr(hi, tok(FROM).dec);
      await quote();
    } catch (e) { console.warn('solve', e); }
  }
  async function quote() {
    try { await Promise.all([sureDec(FROM), sureDec(TO)]); } catch (e) { console.warn('decimals', e); } // doSwap checks again and stops
    const amt = A().toRaw($('sIn').value, tok(FROM).dec);
    const me = ++seq;
    ROUTE = null; render();
    if (!TO || !amt) return;
    // an estimate from the last known reserves straight away (no waiting on the chain), then the live price
    try {
      const e = await quoteWithFee(FROM, TO, amt, { rough: true, code: true });
      if (me === seq && !ROUTE && e && e.out) { ROUTE = Object.assign(e, { rough: true }); render(); }
    } catch (e) { /* the live quote below decides */ }
    let r = null; try { r = await quoteWithFee(FROM, TO, amt, { code: true }); } catch (e) { console.warn('route', e); }
    if (me !== seq) return;
    ROUTE = r || { from: FROM, to: TO, amt, out: 0n, parts: [] };
    render();
  }
  async function render() {
    btn($('sFromBtn'), FROM); btn($('sToBtn'), TO);
    const amt = A().toRaw($('sIn').value, tok(FROM).dec);
    const b = await balance(FROM);
    $('sFromBal').textContent = b != null ? `Balance: ${fmtAmt(b, FROM)} ${tok(FROM).sym}` : '';
    const r = ROUTE && ROUTE.from === FROM && ROUTE.to === TO && ROUTE.amt === amt ? ROUTE : null;
    const shownOut = r && r.out ? r.out : 0n;
    if (!(EDIT === 'out' && document.activeElement === $('sOut'))) $('sOut').value = shownOut ? A().rawStr(shownOut, tok(TO).dec) : (EDIT === 'out' ? $('sOut').value : '');
    const go = $('sGo'); let label = 'Swap', ok = true;
    if (!TO) { label = 'Select a token to receive'; ok = false; }
    else if (!amt) { label = 'Enter an amount'; ok = false; }
    else if (!r) { label = 'Finding the best price…'; ok = false; }
    else if (r.rough) { label = 'Checking the live price…'; ok = false; }
    else if (!r.out) { label = 'No route for this pair'; ok = false; }
    else if (b != null && b < amt) { label = `Not enough ${tok(FROM).sym}`; ok = false; }
    else if (!A().wallet) label = 'Connect wallet to swap';
    go.textContent = label; go.disabled = !ok || A().W.busy;
    if (r && r.out) {
      const exec = A().fromRaw(shownOut, tok(TO).dec) / A().fromRaw(amt, tok(FROM).dec);
      const spot = r.spot * 10 ** (tok(FROM).dec - tok(TO).dec);
      const impact = Math.max(0, (1 - exec / spot) * 100);
      const min = shownOut * (10000n - A().slipBps()) / 10000n;
      setInfo(infoHtml(r, impact, min));
      r.impact = impact;
    } else setInfo('');
    renderSafety();
  }

  // The lines under the amounts. Always in view: the minimum you get, the price impact and the fees. The full route,
  // the aggregator fee line and the 1% impact size are one tap away in "Route" (route and fee are also in the review).
  // Total pool trading fees of a quote in %, each route weighted by its share of the amount. Display only.
  function poolFeePct(r) {
    const tot = r.parts.reduce((s, p) => s + Number(p.amt), 0);
    if (!(tot > 0)) return 0;
    return r.parts.reduce((s, p) => s + Number(p.amt) / tot * (1 - p.route.hops.reduce((m, h) => m * (1 - h.pool.fee / 10000), 1)), 0) * 100;
  }
  function infoHtml(r, impact, min) {
    const n = r.parts.length, sym = id => esc(tok(id).sym);
    const gain = r.split && r.single ? A().fmt((Number(r.gross || r.out) / Number(r.single) - 1) * 100, 2) : '';
    const short = n > 1 ? `Split ${n} ways` : [r.parts[0].route.hops[0].from, ...r.parts[0].route.hops.map(h => h.to)].map(sym).join(' → ');
    const legs = r.parts.map(p => `<div>${n > 1 ? `${Math.round(Number(p.amt) / Number(r.amt) * 100)}% · ` : ''}${routeLabel(p.route)}</div>`).join('')
      + (gain ? `<div class="up">Splitting pays ${gain}% more than one route</div>` : '');
    const agg = r.fee
      ? `<b>0.1% · ${fmtAmt(r.fee.feeIn, r.fee.token)} ${sym(r.fee.token)}${r.fee.token !== KOIN && r.fee.koin ? ` <span class="mute">(≈ ${fmtAmt(r.fee.koin, KOIN)} KOIN)</span>` : ''}</b>`
      : touchesOwn(r) ? '<b class="up">Waived: route uses A Few Pools (pool fees above still apply)</b>' : '<b>None on this swap</b>';
    return `${r.rough ? '<span>Price</span><b class="mute">Estimate, checking live prices…</b>' : ''}<span>Minimum you get</span><b>${fmtAmt(min, r.to)} ${sym(r.to)}</b>
        <span>Price impact</span><b class="${impact > 5 ? 'down' : ''}">${A().fmt(impact, 2)}%</b>
        <span>Fees</span><b>${A().fmt(poolFeePct(r), 2)}% pool fees${r.fee ? ' + 0.1% aggregator fee' : ''}</b>
        <details id="sMore"${MORE ? ' open' : ''}><summary><span>Route</span><b>${short}</b></summary>
        <div class="sLegs">${legs}</div><div class="kv"><span>Aggregator fee</span>${agg}${impactLine(r)}</div></details>`;
  }
  // a re-quote rewrites these lines: keep the route open if the reader opened it
  let MORE = false;
  function setInfo(html) { const d = $('sMore'); if (d) MORE = !!d.open; $('sInfo').innerHTML = html; }

  // "Up to X with under 1% price impact" (idea #9 small version): helps size a big trade before sending it
  // The cap is for the best single route at the current amount, so it says "on this route" (a split at a bigger
  // size can do better). When the 0.1% aggregator fee applies, the shown "Price impact" counts it, so the route
  // gets 0.9% and the cap is turned back into what you type (route amount + fee). Pools under a millionth-unit
  // input reserve, or rounding on tiny middle hops, simply hide the line.
  function impactLine(r, from = FROM) {
    try {
      const pre = !!(r.fee && !r.fee.after); // a fee taken from what you get leaves the route the whole amount (no turning back)
      const pct = r.fee ? 1 - Number(FEE_BPS) / 100 : 1;
      const net = maxUnderImpact(r.route1, r.spot, pct);
      const cap = pre ? net * 10000n / (10000n - FEE_BPS) : net;
      return cap > 0n ? `<span>Under 1% price impact (this route)</span><b>up to ${fmtAmt(cap, from)} ${esc(tok(from).sym)}</b>` : '';
    } catch (e) { return ''; }
  }

  // safety card (js/token-safety.js) for a pay/get token that is not on the official list. Display only: it never
  // changes the route, amounts, fee or transaction. Our own pools with no known price (usd fallback 1e6) don't count as depth.
  function safetyHtml(ids) {
    const S = window.AFPSafety;
    if (!S) return '';
    return ids.filter(Boolean).filter((v, i, a) => a.indexOf(v) === i)
      .map(id => S.card({ sym: tok(id).sym, id, official: isOff(id), listed: !!tok(id).listed, blocked: blockedWhy(id), sameCode: CODE_OK.has(id) }, POOLS.filter(p => p.t.includes(id) && !(p.venue === 'own' && p.usd === 1e6))))
      .filter(Boolean)
      .map(c => `<div class="safety ${c.level === 'caution' ? 'caution' : 'danger'}"><b>${c.level === 'blocked' ? `${esc(c.sym)} is blocked` : `Check ${esc(c.sym)} before you trade`}</b><span class="addrS">${esc(c.id)}</span>
      <ul>${c.lines.map(l => `<li class="${l.bad ? 'down' : 'up'}">${esc(l.text)}</li>`).join('')}</ul></div>`).join('');
  }
  function renderSafety() {
    const box = $('sSafety'); if (!box) return;
    try { const h = safetyHtml([FROM, TO]); box.hidden = !h; box.innerHTML = h; }
    catch (e) { console.warn('safety card', e); box.hidden = true; }
  }

  // one swap per venue run along a route; each route gets its own minimum
  // how many approve + swap pairs a route needs: one per A Few Pools hop, one per run of KoinDX hops (as segments())
  const segN = route => route.hops.reduce((n, h, i) => n + (h.pool.venue === 'koindx' && i > 0 && route.hops[i - 1].pool.venue === 'koindx' ? 0 : 1), 0);
  // Mana a swap transaction uses, in KOIN: the same rough model as the rebalance page (mainnet receipts: 2 ops about
  // 2-3 KOIN, 6-8 ops 6-8 KOIN, a KoinCity token like RLE costs more). The site's default mana limit is 5 KOIN, which a
  // split swap (3 routes, 4 approve + swap pairs) passes: the node refuses it and Kondor's check never clears. So a
  // swap asks for twice the estimate (at least 8 KOIN, at most 30). Only the mana really used is consumed.
  const swapMana = r => 1.5 + 1.8 * r.parts.reduce((n, p) => n + segN(p.route), 0) + (r.fee ? 0.5 : 0);
  const swapRcMax = r => Math.min(30e8, Math.max(8e8, Math.ceil(swapMana(r) * 2 * 1e8)));
  // Each segment is sent only what the one before it is sure to bring (its minimum), so what the minimums give up along
  // the way comes off the end result. The room between the quote (out) and the route's minimum is therefore SHARED over
  // the segments: giving up the whole slippage limit at each one left a 3-step route certain to miss its own minimum
  // (2026-12-30, "below min_out" on pools that had not moved) and a 2-step route no room at all.
  function segments(route, amtIn, minFinal, base, out) {
    const segs = [];
    for (const h of route.hops) {
      const last = segs[segs.length - 1];
      if (h.pool.venue === 'koindx' && last && last.venue === 'koindx') { last.hops.push(h); last.path.push(h.to); }
      else segs.push({ venue: h.pool.venue, pool: h.pool, hops: [h], path: [h.from, h.to] });
    }
    const n = BigInt(segs.length), room = out > minFinal ? out - minFinal : 0n;
    const price = room => { let x = amtIn; segs.forEach((sg, i) => { sg.amountIn = x; sg.expected = routeOut({ hops: sg.hops }, x, base); sg.minOut = i === segs.length - 1 ? minFinal : sg.expected - (room > 0n ? sg.expected * room / (out * n) : 0n); x = sg.minOut; }); };
    price(room);
    // amounts of a few units: whole-unit rounding alone can miss the minimum, so give up nothing on the way
    if (segs[segs.length - 1].expected < minFinal) price(0n);
    return segs;
  }
  // The operations for one quoted swap (r from quoteWithFee): the 0.1% fee transfer when it applies, then for each route
  // an exact approve and a swap with its own minimum. base: the pool state this swap was priced on (a rebalance leg),
  // so the minimums between two venues match the quote. Shared by the swap box and the rebalance page.
  // The pool state a quoted swap leaves behind, segment by segment as the chain runs it: a segment after a venue
  // switch gets only the previous segment's minimum (the rest stays in the wallet), so that is what moves its pools.
  // A fee taken after the swap (fee.after): the routes must bring at least the "at least" you see PLUS the fee, so
  // the floor is raised by the fee and shared over the routes by their gross amounts.
  function plannedSegs(r, st, floor = 0n) {
    const k = 10000n - A().slipBps();
    const after = !!(r.fee && r.fee.after), tot = after ? r.gross : r.out;
    if (after) floor = (floor > 0n ? floor : r.out * k / 10000n) + r.fee.feeIn;
    return r.parts.map(p => {
      let minP = p.out * k / 10000n;
      if (floor > 0n && tot > 0n) { const f = (p.out * floor + tot - 1n) / tot; if (f > minP) minP = f < p.out ? f : p.out; }
      const segs = segments(p.route, p.amt, minP, st, p.out);
      for (const sg of segs) applyRoute({ hops: sg.hops }, sg.amountIn, st);
      return segs;
    });
  }
  // k (the slippage factor) is always the user's own setting, never a caller's value: no caller can drop the minimums.
  // floor (rebalance): the least this leg may return in total, the "at least" the user confirmed before a re-price;
  // each route's minimum is raised to its share of it (never above what the route is quoted to give).
  // every transaction builder goes through legOps: a blocked token anywhere in a route (pay, get, middle or the fee
  // token) stops the whole transaction before anything is signed
  function assertNotBlocked(r) {
    const ids = [...(r.fee ? [r.fee.token] : []), ...r.parts.flatMap(p => p.route.hops.flatMap(h => [h.from, h.to]))];
    for (const id of new Set(ids)) { const why = blockedWhy(id); if (why) throw new Error(`${tok(id).sym} (${id}): ${why}`); }
  }
  // a token pasted on an earlier visit: its real name is read from the chain before anything is built with it
  async function readNames(r) {
    const ids = new Set(r.parts.flatMap(p => p.route.hops.flatMap(h => [h.from, h.to])));
    for (const id of ids) { const t = TOK.get(id); if (t && t.unread && !t.raw && !t.listed) await sureDec(id); }
  }
  // Every middle step's code is pinned (audit round 3, AB-045): a token's creator can replace its code at any time, and
  // a middle token's code runs inside the user's signed transaction. The first code hash read for a middle token on
  // this page is its pin. recheckMiddles reads every middle again (listed and official ones too) when the transaction
  // is built, and checkMiddlesAfterReview reads them once more right after the user presses Confirm, just before the
  // wallet opens. Any change from the pin, an unreadable code record, or an unlisted middle that no longer runs the
  // known code stops the send. A change inside the same block as the swap can't be caught by any page check.
  const PIN = new Map();
  const middlesOf = r => new Set(r.parts.flatMap(p => p.route.hops.slice(0, -1).map(h => h.to)));
  async function readCode(id) {
    const S = window.AFPSafety, P = A().provider;
    if (!S || !S.codeHex || !P || typeof P.invokeGetContractMetadata !== 'function') throw new Error('no code reader');
    // a slow node must not stall the swap with no message: give up after 10 s (the send is then refused, nothing moves)
    const r = await Promise.race([P.invokeGetContractMetadata(id), new Promise(done => setTimeout(() => done(null), 10000))]);
    const h = S.codeHex(r && r.value && r.value.hash);
    if (!/^[0-9a-f]{64}$/.test(h)) throw new Error('no code record');
    return h;
  }
  async function pinMiddle(id) {
    const listed = (TOK.get(id) && TOK.get(id).listed) || isOff(id);
    let h = null; try { h = await readCode(id); } catch (e) {}
    if (!h || (!listed && !window.AFPSafety.knownCode(h))) {
      CODE_OK.delete(id);
      throw new Error(`${tok(id).sym} (${id}) is ${listed ? 'a middle step of this route and its code could not be read' : 'no longer running the token code we checked, or its code could not be read'}. Nothing was sent. Get a new quote.`);
    }
    if (PIN.has(id) && PIN.get(id) !== h) {
      CODE_OK.delete(id);
      throw new Error(`${tok(id).sym} (${id}) is a middle step of this route and its code has changed since this page first read it. Nothing was sent. Reload the page and get a new quote, and avoid this token if you don't know why it changed.`);
    }
    PIN.set(id, h);
  }
  // AB-229: every KoinDX pair on the route must run the one KoinDX pair code (js/code-pin.js): its code runs inside the
  // user's transaction too. (The router and the KOINDX token are checked by js/code-pin.js on every send.)
  async function checkPairs(r) {
    const ids = [...new Set(r.parts.flatMap(p => p.route.hops.filter(h => h.pool.venue === 'koindx').map(h => h.pool.id)))];
    if (!ids.length) return;
    const want = (window.AFPCodePin || {}).KOINDX_PAIR;
    if (!want) return; // js/code-pin.js did not load: without it nothing is ever sent (js/pools.js send)
    await Promise.all(ids.map(async id => {
      // every node is asked (js/code-pin.js everyNode): one node that lies is contradicted by the others
      const seen = await window.AFPCodePin.everyNode(A().provider, async p => { const r = await p.invokeGetContractMetadata(id), h = window.AFPSafety.codeHex(r && r.value && r.value.hash); return /^[0-9a-f]{64}$/.test(h) ? h : null; });
      const h = seen.find(x => x !== want) || seen[0];
      if (h !== want) throw new Error(`The KoinDX pool ${id} on this route ${h ? 'runs code this site has not checked' : 'could not be checked: its code could not be read'}. Nothing was sent. ${h ? 'Do not trade through it until A Few Pools has checked it.' : 'Try again in a minute.'}`);
    }));
    window.AFPCodePin.watchPairs(ids); // read again right before it is sent, after the wallet signed
  }
  async function recheckMiddles(r) { await checkPairs(r); for (const id of middlesOf(r)) await pinMiddle(id); }
  // right after Confirm, before send: the same check again, for every leg of the transaction
  async function checkMiddlesAfterReview(routes) { for (const r of routes) if (r) await recheckMiddles(r); }
  async function legOps(r, base, { fee = true, floor = 0n } = {}) {
    assertNotBlocked(r);
    await readNames(r);
    await recheckMiddles(r);
    const ops = [], leftovers = [];
    if (fee && r.fee && !r.fee.after) {
      // the fee: a plain transfer of 0.1% of what you pay, to the operator's bot wallet (a token from FEE_TOKENS, which
      // the bot keeps or uses as it is, so nothing about the fee can make this swap fail)
      A().addAbi(r.fee.token);
      const fc = new Contract({ id: r.fee.token, abi: TOKEN_ABI, provider: A().provider });
      ops.push(await A().op(fc, 'transfer', { from: A().wallet, to: FEE_TO, value: r.fee.feeIn.toString() }));
    }
    // each route's segments are priced on the pool state the earlier routes (and legs, via base) left
    const partSegs = plannedSegs(r, new Map(base || []), floor);
    for (const segs of partSegs) {
      for (const [si, sg] of segs.entries()) {
        const tin = sg.path[0];
        A().addAbi(tin);
        const tc = new Contract({ id: tin, abi: TOKEN_ABI, provider: A().provider });
        if (sg.venue === 'own') {
          ops.push(await A().op(tc, 'approve', { owner: A().wallet, spender: A().CONTRACT, value: sg.amountIn.toString() }));
          ops.push(await A().op(A().pool, 'swap', { from: A().wallet, token_in: tin, token_out: sg.path[1], amount_in: sg.amountIn.toString(), min_out: sg.minOut.toString() }));
        } else {
          ops.push(await A().op(tc, 'approve', { owner: A().wallet, spender: A().PERIPHERY, value: sg.amountIn.toString() }));
          ops.push(await A().op(A().periphery, 'swap_tokens_in', { from: A().wallet, receiver: A().wallet, amountIn: sg.amountIn.toString(), amountOutMin: sg.minOut.toString(), path: sg.path.map(pathId) }));
        }
        if (si < segs.length - 1 && sg.minOut < sg.expected) leftovers.push([sg.path[sg.path.length - 1], sg.expected - sg.minOut]);
      }
    }
    if (fee && r.fee && r.fee.after) {
      // the fee out of what you got: sent after the swaps, which bring at least this much more (their minimums count it)
      A().addAbi(r.fee.token);
      const fc = new Contract({ id: r.fee.token, abi: TOKEN_ABI, provider: A().provider });
      ops.push(await A().op(fc, 'transfer', { from: A().wallet, to: FEE_TO, value: r.fee.feeIn.toString() }));
    }
    return { ops, leftovers };
  }

  // Rebalance planning: one start token split into legs [{to, amt}], each priced AFTER the earlier legs' effect on the
  // pools they share (a naive plan quotes each leg alone and then fails its minimum when sent). A leg whose target is
  // the start token is kept, not swapped. Returns the legs with their quote and the pool state each was priced on.
  // A leg may name its own start token (leg.from): the dust sweep sells many tokens into one, on the same shared pool state.
  // A plan is a snapshot: right before building and sending its operations, call fresh() and plan again (as doSwap
  // re-quotes at send time), or the minimums reflect old prices.
  async function planLegs(from, legs, opt = {}) {
    const st = new Map(), out = [];
    for (const leg of legs) {
      if (typeof leg.amt !== 'bigint') throw new TypeError('planLegs: each leg amount must be a BigInt (raw units)');
      const src = leg.from || from;
      if (leg.to === src || !(leg.amt > 0n)) { out.push({ ...leg, keep: leg.to === src, r: null }); continue; }
      const before = new Map(st);
      const r = await quoteWithFee(src, leg.to, leg.amt, { ...opt, base: before });
      if (r && r.out) plannedSegs(r, st);
      out.push({ ...leg, r: r && r.out ? r : null, base: before });
    }
    return out;
  }
  // The rebalance page uses the same engine as the swap box (one routing and transaction builder, not two).
  // Read-only helpers plus the planner; sending still goes through AFP.review / AFP.send and the wallet.
  window.AFPSwapEngine = {
    poolsChanged: () => poolsChanged().catch(e => console.warn('swap', e)),
    planLegs: (from, legs, opt) => { buildPools(); return planLegs(from, legs, opt); },
    legOps: (r, base) => legOps(r, base),
    // all legs of one transaction: their 0.1% fees as ONE transfer per token paid with (a rebalance pays with one
    // token, so one transfer; a dust sweep one per token it sells), then each leg's approvals and swaps. Saves mana:
    // a transfer per leg would cost about 0.5 KOIN of mana each. feeIn is the rebalance's total (one token);
    // fees lists every token's total, in the order the transfers are sent. Fees taken out of what a leg gets
    // (fee.after) are sent after all the swaps, one transfer per token too.
    batchOps: async legs => {
      const ops = [], leftovers = [], fees = new Map();
      for (const l of legs) {
        if (!l.r) continue;
        if (l.r.fee) { const key = (l.r.fee.after ? '>' : '<') + l.r.fee.token; fees.set(key, (fees.get(key) || 0n) + l.r.fee.feeIn); }
        const x = await legOps(l.r, l.base, { fee: false, floor: l.floor || 0n });
        ops.push(...x.ops); leftovers.push(...x.leftovers);
      }
      const before = [], after = [];
      for (const [key, amt] of fees) {
        if (!(amt > 0n)) continue;
        const feeTok = key.slice(1);
        A().addAbi(feeTok);
        const fc = new Contract({ id: feeTok, abi: TOKEN_ABI, provider: A().provider });
        (key[0] === '>' ? after : before).push(await A().op(fc, 'transfer', { from: A().wallet, to: FEE_TO, value: amt.toString() }));
      }
      ops.unshift(...before); ops.push(...after);
      const list = [...fees].map(([key, amt]) => ({ token: key.slice(1), amt, after: key[0] === '>' }));
      const feeIn = list.length === 1 ? list[0].amt : 0n; // one token's total only: amounts in different tokens don't add up
      return { ops, leftovers, feeIn, fees: [...list.filter(f => !f.after), ...list.filter(f => f.after)].map(({ token, amt }) => ({ token, amt })) };
    },
    // the dust sweep's allow-list: a token on the official list or on KoinDX's own token list (not a pasted address,
    // not a token that only appears in someone's pool)
    // a token's decimals from its own contract, before a typed amount becomes raw units (AB-044; Rebalance uses it)
    sureDec: id => sureDec(normId(id)),
    // the after-Confirm check on its own. Rebalance and the dust sweep don't need it: they build each transaction with
    // batchOps after their review and right before its send, and batchOps reads every middle again (AB-045)
    checkAfterReview: legs => checkMiddlesAfterReview((legs || []).map(l => l && l.r)),
    allowListed: id => (isOff(id) || KDX_LIST.has(id)) && !blockedWhy(id),
    // a token the user pasted by address (Rebalance target): looked up on chain, kept as NOT listed, so the router
    // never passes through it here (Rebalance keeps listed middles only) and the page shows its safety card; remembered like the swap box's pastes
    addCustom: async id => {
      id = String(id || '').trim();
      if (!/^1[1-9A-HJ-NP-Za-km-z]{25,34}$/.test(id)) throw new Error('That is not a Koinos token address.');
      if (TOK.has(id)) { // already known: an unlisted one is read from the chain (once), and a copycat is refused here too
        if (!TOK.get(id).listed) await sureDec(id);
        const why = blockedWhy(id); if (why) throw new Error(`${tok(id).sym} was not added. ${why}`);
        return tok(id);
      }
      const t = await A().lookupToken(id);
      if (!Number.isInteger(+t.dec) || +t.dec < 0 || +t.dec > 18) throw new Error(`${t.sym} reports ${t.dec} decimals, which no real token uses. It was not added.`);
      { const why = blockFor(t); if (why) throw new Error(`${t.sym} was not added. ${why}`); }
      addTok({ id: t.id, sym: t.sym, raw: t.raw, name: t.name, dec: t.dec, listed: false, decOk: true }); // read on chain just now
      try { const c = custom().filter(x => x.id !== t.id); c.push({ id: t.id, sym: t.sym, name: t.name, dec: t.dec }); localStorage.setItem('afp-custom-tokens', JSON.stringify(c.slice(-30))); } catch (e) {}
      buildPools();
      return tok(t.id);
    },
    // why a sale has no route, in plain words (display only: it never changes a route or a transaction).
    // 'none': no pool trades it; 'tiny': its only pools hold under $5, which routing skips; 'unlisted': it only connects
    // through a token on no list, which we never route through; 'far': its pools don't reach the target in 3 hops;
    // 'small': routes exist but the amount is so small it gets nothing back after pool fees.
    whyNoRoute: (from, to, amt) => {
      buildPools();
      const kdx = (A().KDX_RAW || []).filter(p => [normId(p.token0.id), normId(p.token1.id)].includes(from));
      const own = (A().pools || []).filter(p => { const T = A().T; return [T[p.A] && T[p.A].id, T[p.B] && T[p.B].id].includes(from); });
      if (!kdx.length && !own.length) return { code: 'none', text: 'No pool trades this token, on KoinDX or A Few Pools.' };
      if (!POOLS.some(p => p.t.includes(from)) && own.length && !kdx.length && A().guardedLaunch && own.every(p => A().guardedLaunch(p))) return { code: 'unlocked', text: 'Its only pool is a launch pool that is not properly launched (too little liquidity, or not locked as the launch rules require), so the site does not trade through it.' };
      if (!POOLS.some(p => p.t.includes(from))) return { code: 'tiny', text: `Its pools hold less than $${MIN_POOL_USD} in total, too little to trade, so they are skipped.` };
      const ps = paths(from, to);
      if (!ps.length) return paths(from, to, 3, true).length
        ? { code: 'unlisted', text: 'It only connects through a token that is on no token list (or is blocked as a copy or scam). For your safety we never route through one.' }
        : { code: 'far', text: `Its pools don't connect to ${tok(to).sym} within 3 steps.` };
      if (!ps.some(r => routeOut(r, amt) > 0n)) return { code: 'small', text: 'The amount is so small that it would get nothing back after pool fees.' };
      return { code: 'other', text: 'No pool could price it just now. Try again in a minute.' };
    },
    isCustom: id => custom().some(x => x.id === id),
    safetyHtml: ids => safetyHtml(ids),
    segCount: r => (r ? r.parts.reduce((n, p) => n + segN(p.route), 0) : 0),
    balance: (id, o) => balance(id, o),
    fresh: () => { liveCache.clear(); },
    tok: id => tok(id), tokens: () => (buildPools(), [...TOK.values()]), reachable: id => (buildPools(), reachable(id)),
    routeText: route => routeLabel(route).replace(/<[^>]+>/g, ''),
  };

  async function doSwap() {
    if (!(await A().ensureConnected())) return;
    await A().loadPools(); liveCache.clear();
    await sureDec(FROM); await sureDec(TO); // the typed amount becomes raw units with these decimals
    if (!tok(FROM).decOk || !(TO && tok(TO).decOk)) throw new Error('The tokens changed while their details were being read. Nothing was sent. Press Swap again.');
    const amt = A().toRaw($('sIn').value, tok(FROM).dec);
    const r = await quoteWithFee(FROM, TO, amt, { code: true });
    if (!r || !r.out) throw new Error('No route gives anything for this amount right now.');
    const k = 10000n - A().slipBps();
    const exec = A().fromRaw(r.out, tok(TO).dec) / A().fromRaw(amt, tok(FROM).dec), spot = r.spot * 10 ** (tok(FROM).dec - tok(TO).dec);
    const impact = Math.max(0, (1 - exec / spot) * 100);
    const unlisted = [FROM, TO, ...r.parts.flatMap(p => p.route.hops.map(h => h.to))].filter((v, i, a) => a.indexOf(v) === i).filter(id => !tok(id).listed);
    const warns = [];
    if (impact > 15) warns.push(`Price impact is ${A().fmt(impact, 1)}%: this trade is large for these pools and you'll get noticeably less than the market price.`);
    if (unlisted.length) warns.push(`${unlisted.map(id => `${tok(id).sym} (${id})`).join(', ')} ${unlisted.length > 1 ? 'are' : 'is'} not on KoinDX's token list. Anyone can create a token with any name, and a token's own code runs during the swap. Only continue if you're sure of the address.`);
    // AB-220: buying a launched token: say how much of its pool is locked when that is little
    for (const w of new Set(r.parts.flatMap(p => p.route.hops.filter(h => h.pool.venue === 'own').map(h => (A().lockWarn ? A().lockWarn(h.pool.t, h.to) : ''))))) if (w) warns.push(w);
    const mids = [...middlesOf(r)];
    if (mids.length) warns.push(`This route goes via ${mids.map(id => tok(id).sym).join(', ')}. A token's creator can replace its code at any time. The code of every middle token is checked again right after you press Confirm, but a change made while your wallet window is open, or in the same block as your swap, can't be caught.`);
    const rows = [['You pay', `${fmtAmt(amt, FROM)} ${tok(FROM).sym}`]];
    for (const p of r.parts) rows.push([r.parts.length > 1 ? `${Math.round(Number(p.amt) / Number(amt) * 100)}% via` : 'Route', routeLabel(p.route).replace(/<[^>]+>/g, '')]);
    const { ops, leftovers } = await legOps(r);
    rows.push(['You get about', `${fmtAmt(r.out, TO)} ${tok(TO).sym}`], ['At least', `${fmtAmt(r.out * k / 10000n, TO)} ${tok(TO).sym}`, 'up']);
    // short values in the table; the why goes in the intro text above it (long values made the table unreadable)
    rows.push(['Aggregator fee', r.fee ? `${fmtAmt(r.fee.feeIn, r.fee.token)} ${tok(r.fee.token).sym} (0.1%)${r.fee.token !== KOIN && r.fee.koin ? ` ≈ ${fmtAmt(r.fee.koin, KOIN)} KOIN` : ''}` : 'Waived', r.fee ? '' : 'up']);
    const feeWhy = r.fee ? ` The 0.1% aggregator fee is sent to A Few Pools because no part of this route uses an A Few Pools pool.${r.fee.after ? ` It is taken from the ${esc(tok(r.fee.token).sym)} you get, after the swap, and is already left out of "You get about".` : ''}`
      : ' The aggregator fee is waived because this route uses an A Few Pools pool. Each pool still charges its own trading fee (the % shown in the route), already counted in "You get about".';
    rows.push(['Mana used', `about ${A().fmt(swapMana(r), 1)} KOIN (it recharges)`]);
    for (const [id, x] of leftovers) rows.push(['May stay in your wallet', `up to ${fmtAmt(x, id)} ${tok(id).sym} (safety margin between swaps)`]);
    const ok = await A().review({
      title: `Swap ${tok(FROM).sym} → ${tok(TO).sym}`,
      intro: (r.parts.length > 1 ? `Split across ${r.parts.length} routes for a better total, all in one transaction. Each pool is approved for exactly what it takes; if a route would return less than its minimum, the whole transaction cancels.`
        : 'One transaction. Each pool is approved for exactly what it takes; if the result would be below the minimum, nothing is traded.') + feeWhy,
      rows, warn: warns.join(' ') || undefined,
    });
    if (!ok) return;
    await checkMiddlesAfterReview([r]);
    await A().send(ops, `Swap ${A().fmt(A().fromRaw(amt, tok(FROM).dec), 6)} ${tok(FROM).sym} → ${tok(TO).sym}`, { rcMax: swapRcMax(r), manaNeed: swapMana(r) });
  }

  // ---------- token picker ----------
  let pickMode = 'from';
  function openPicker(mode) {
    pickMode = mode; $('tpTitle').textContent = mode === 'from' ? 'You pay' : 'You get';
    $('tpSearch').value = ''; $('tokPick').hidden = false; listPicker(); setTimeout(() => $('tpSearch').focus(), 30);
  }
  const closePicker = () => { $('tokPick').hidden = true; };
  function row(t, extra = '') {
    const off = window.OFFICIAL_TOKENS && OFFICIAL_TOKENS.isOfficial('koinos', t.id);
    return `<button type="button" class="tpRow" data-id="${esc(t.id)}">${logo(t)}<span><b>${esc(t.sym)}</b>${off ? ' <span class="okTag" title="On the official A Few Pools token list (Tokens page)">✓ official</span>' : ''}<small>${esc(t.name || '')}${t.listed ? '' : ' · <span class="warn">not on KoinDX\'s list</span>'} · <span class="addrS">${esc(t.id.slice(0, 6))}…${esc(t.id.slice(-4))}</span></small></span><span class="bal">${extra}</span></button>`;
  }
  function listPicker() {
    buildPools();
    const q = $('tpSearch').value.trim().toLowerCase();
    const match = t => !q || t.sym.toLowerCase().includes(q) || (t.name || '').toLowerCase().includes(q) || t.id.toLowerCase() === q;
    // official tokens first, in the Tokens page's order (KOIN, VHP, vETH, vUSDT, vUSDC, UP), then the rest
    const offList = ((window.OFFICIAL_TOKENS || {}).koinos || []).map(t => t.id);
    const rank = t => { const i = offList.indexOf(t.id); return t.id === KOIN ? -1 : i < 0 ? 1e6 : i; };
    const order = (a, b) => (rank(a) - rank(b)) || (b.listed - a.listed) || a.sym.localeCompare(b.sym);
    let html = '';
    if (pickMode === 'from') {
      const list = [...TOK.values()].filter(t => t.id !== FROM && match(t) && !blockedWhy(t.id)).sort(order);
      html = list.map(t => row(t)).join('');
    } else {
      const { direct, more } = reachable(FROM);
      const d = [...direct].map(tok).filter(t => t.id !== FROM && match(t) && !blockedWhy(t.id)).sort(order);
      const m = [...more].map(tok).filter(t => match(t) && !blockedWhy(t.id)).sort(order);
      if (d.length) html += `<div class="tpGroup">Paired directly with ${esc(tok(FROM).sym)}</div>` + d.map(t => row(t)).join('');
      if (m.length) html += `<div class="tpGroup">Through other tokens</div>` + m.map(t => row(t)).join('');
      if (!d.length && !m.length && !/^1[1-9A-HJ-NP-Za-km-z]{25,34}$/.test(q)) html = `<p class="tpNote">No pool reaches ${esc(tok(FROM).sym)}${q ? ' with that name' : ''}.</p>`;
    }
    if (/^1[1-9A-HJ-NP-Za-km-z]{25,34}$/.test($('tpSearch').value.trim()) && !TOK.has($('tpSearch').value.trim())) html = `<button type="button" class="tpRow" data-paste="${esc($('tpSearch').value.trim())}"><span></span><span><b>Use this address</b><small>Look up the token on chain</small></span><span></span></button>` + html;
    $('tpList').innerHTML = html;
    $('tpNote').textContent = pickMode === 'to' ? 'Only tokens a pool can reach are shown. Prices come from KoinDX and A Few Pools.' : 'KoinDX\'s token list, plus any address you paste.';
  }
  async function pick(id) {
    if (pickMode === 'from') { const was = FROM; FROM = id; if (TO === id) TO = was; /* picking the receive token flips the pair */ const { direct, more } = reachable(FROM); if (TO && !direct.has(TO) && !more.has(TO)) TO = null; }
    else TO = id;
    closePicker(); schedule(); render();
  }

  // "Trade" on a pool row: put that pool's two tokens in the swap. Only tokens from the site's own pool config.
  window.AFPSwapSetPair = (symA, symB) => {
    const T = window.AFP && A().T, a = T && T[symA] && T[symA].id, b = T && T[symB] && T[symB].id;
    if (!a || !b || a === b) return;
    FROM = a; TO = b; ROUTE = null; $('sIn').value = ''; $('sOut').value = ''; EDIT = 'in'; render();
  };

  // ---------- start ----------
  document.addEventListener('DOMContentLoaded', () => {
    const ready = async () => {
      if (!window.AFP || !A().KDX_DONE) return setTimeout(ready, 150);
      await loadTokens(); STARTED = true; buildPools(); checkCodes(); // in the background: routing starts at once with listed middles only
      const vusdt = [...TOK.values()].find(t => t.sym === 'vUSDT');
      TO = TO || (vusdt ? vusdt.id : null);
      // pre-filled from the Best route page: ./?from=<token>&to=<token>&amount=<n>. A link may only pre-select tokens
      // on the official list (Tokens page); anything else is ignored, so a link can't steer a swap into a strange token.
      const official = id => !!(window.OFFICIAL_TOKENS && window.OFFICIAL_TOKENS.isOfficial('koinos', id));
      const q = new URLSearchParams(location.search);
      const qf = q.get('from') && normId(q.get('from')), qt = q.get('to') && normId(q.get('to'));
      if (qf && !official(qf)) console.warn('ignored ?from= (not an official token)');
      if (qt && !official(qt)) console.warn('ignored ?to= (not an official token)');
      if (qf && official(qf) && TOK.has(qf)) FROM = qf;
      if (qt && official(qt) && TOK.has(qt) && qt !== FROM) TO = qt;
      if (+q.get('amount') > 0) { $('sIn').value = q.get('amount'); schedule(); }
      if (qf || qt) setTimeout(() => $('sIn').closest('.panel, section, div').scrollIntoView({ behavior: 'smooth', block: 'center' }), 300);
      render();
    };
    ready();
    $('sFromBtn').onclick = () => openPicker('from');
    $('sToBtn').onclick = () => openPicker('to');
    $('tpClose').onclick = closePicker;
    $('tokPick').addEventListener('click', e => { if (e.target === $('tokPick')) closePicker(); });
    document.addEventListener('keydown', e => { if (e.key === 'Escape' && !$('tokPick').hidden) closePicker(); });
    $('tpSearch').addEventListener('input', listPicker);
    $('tpList').addEventListener('click', A2 => {
      const b = A2.target.closest('.tpRow'); if (!b) return;
      if (b.dataset.paste) {
        A().guarded(async () => {
          const t = await A().lookupToken(b.dataset.paste);
          { const why = blockFor(t); if (why) throw new Error(`${t.sym} was not added. ${why}`); }
          addTok({ id: t.id, sym: t.sym, raw: t.raw, name: t.name, dec: t.dec, listed: false, decOk: true }); // read on chain just now
          try { const c = custom().filter(x => x.id !== t.id); c.push({ id: t.id, sym: t.sym, name: t.name, dec: t.dec }); localStorage.setItem('afp-custom-tokens', JSON.stringify(c.slice(-30))); } catch (e) {}
          pick(t.id);
        })();
        return;
      }
      pick(b.dataset.id);
    });
    $('sIn').addEventListener('input', () => { schedule(); render(); });
    $('sOut').readOnly = false; $('sOut').setAttribute('inputmode', 'decimal'); $('sOut').setAttribute('autocomplete', 'off');
    $('sOut').addEventListener('input', () => { EDIT = 'out'; clearTimeout(timer); timer = setTimeout(solveIn, 400); });
    $('sFlip').onclick = () => { if (!TO) return; [FROM, TO] = [TO, FROM]; $('sIn').value = ''; schedule(); render(); };
    $('sMax').onclick = async () => { try { await sureDec(FROM); } catch (e) { console.warn('decimals', e); return; } const b = await balance(FROM); if (b == null) return; let x = b; if (FROM === KOIN) { const m = A().toRaw(Math.max(0, (Number(A().W.mana) || 0) - (A().MANA_KEEP || 5)).toFixed(8)); if (m < x) x = m; } $('sIn').value = A().rawStr(x, tok(FROM).dec); schedule(); render(); };
    $('sGo').onclick = () => A().guarded(doSwap)();
    const hook = () => { if (window.AFP) { A().afterSend = () => { $('sIn').value = ''; BAL = {}; render(); }; A().onSlip = render; A().onRefresh.push(() => { BAL = {}; render(); }); } else setTimeout(hook, 300); };
    hook();
  });
})();
