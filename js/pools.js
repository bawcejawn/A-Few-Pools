// Pools page: swap, add/remove liquidity, and (for the owner) create pools and claim fees.
// Security model: the page never sees your key. Each transaction is shown to you, then signed in Kondor.
// Every trade carries an on-chain minimum (min_out / min_shares / min_a+min_b), so it cancels rather than fill worse.
(() => {
  const $ = id => document.getElementById(id);
  const qs = new URLSearchParams(location.search);
  const CFG = Object.assign({}, window.POOLS_CONFIG, window.POOLS_CONFIG_OVERRIDE || {}); // override: used by the automated page test
  CFG.tokens = CFG.tokens.slice(); CFG.pairs = CFG.pairs.slice();
  if (qs.get('contract')) CFG.contract = qs.get('contract');
  if (qs.get('rpc')) CFG.rpc = qs.get('rpc');
  const CONTRACT = (CFG.contract || '').trim();

  // a second public node: when one is busy or limits requests, koilib moves to the next
  const provider = new Provider([...new Set([CFG.rpc, 'https://api.koinos.io', 'https://api.koinosblocks.com'])]);
  const T = {}; for (const t of CFG.tokens) T[t.sym] = t;
  const bySym = s => T[s], byId = id => CFG.tokens.find(t => t.id === id);
  const token = sym => new Contract({ id: T[sym].id, abi: TOKEN_ABI, provider });
  const pool = CONTRACT ? new Contract({ id: CONTRACT, abi: POOL_ABI, provider }) : null;
  const PERIPHERY = '17e1q6Fh5RgnuA8K7v4KvXXH4k9qHgsT5s'; // KoinDX router
  const periphery = new Contract({ id: PERIPHERY, abi: PERIPHERY_ABI, provider });
  const plainAbis = JSON.parse(JSON.stringify(Object.assign({ [CONTRACT || 'none']: POOL_ABI, '17e1q6Fh5RgnuA8K7v4KvXXH4k9qHgsT5s': PERIPHERY_ABI }, ...CFG.tokens.map(t => ({ [t.id]: TOKEN_ABI })))));

  const W = { address: null, bal: {}, mana: 0, busy: false };
  let POOLS = [], OWNER = null, KOIN_USD = 0;
  const SEEN = {}; // pools seen at least once, by sorted pair

  // ---------- helpers ----------
  const fmt = (x, d = 4) => (+x).toLocaleString(undefined, { maximumFractionDigits: d, minimumFractionDigits: Math.min(2, d) });
  const usd = x => x ? '$' + (+x).toLocaleString(undefined, { maximumFractionDigits: x < 10 ? 2 : 0, minimumFractionDigits: x < 10 ? 2 : 0 }) : '—';
  const toRaw = (x, dec = 8) => { const s = String(x).trim(); if (!/^\d*\.?\d*$/.test(s) || s === '' || s === '.') return 0n; const [i, f = ''] = s.split('.'); return BigInt(i || '0') * 10n ** BigInt(dec) + BigInt((f + '0'.repeat(dec)).slice(0, dec) || '0'); };
  const fromRaw = (x, dec = 8) => Number(x) / 10 ** dec;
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
  async function koinUsd() {
    try {
      const rd = async ep => pb(b64((await provider.call('chain.read_contract', { contract_id: CFG.koinUsdPool, entry_point: ep, args: '' })).result));
      const [r, t] = await Promise.all([rd(0x6d0c5abf), rd(0x7d5b5ed7)]);
      const t0 = utils.encodeBase58(t[1]);
      const k = t0 === T.KOIN.id ? r[2] : r[3], u = t0 === T.KOIN.id ? r[3] : r[2];
      return Number(u) / Number(k);
    } catch (e) { return 0; }
  }
  const RANK = { KOIN: 0, vETH: 1, UP: 2, vUSDT: 8, vUSDC: 9 };
  const rank = sym => (sym in RANK ? RANK[sym] : 5);
  let LOADED = false;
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
        let p = { A, B, ra: big(r.reserve_a), rb: big(r.reserve_b), fee: +r.fee_bps, total: big(r.total_shares), ofA: big(r.owner_fees_a), ofB: big(r.owner_fees_b), mine: 0n };
        // show pairs the same way round everywhere: KOIN first, stablecoins last (the contract itself
        // orders tokens by address; every call passes the tokens explicitly, so this is display only)
        if (rank(B) < rank(A)) { p = { ...p, A: B, B: A, ra: p.rb, rb: p.ra, ofA: p.ofB, ofB: p.ofA }; A = p.A; B = p.B; }
        if (W.address) p.mine = big((await pool.functions.get_shares({ token_a: T[A].id, token_b: T[B].id, account: W.address })).result?.value);
        return (SEEN[key] = p);
      } catch (e) { console.warn('get_pool', a, b, e); return SEEN[key] || null; }
    };
    POOLS = (await Promise.all(CFG.pairs.map(one))).filter(Boolean);
    LOADED = true;
    saveCache();
  }
  // Show the last pools seen on this browser straight away, then update them from the chain.
  const CACHE_KEY = 'kc-pools-cache:' + CONTRACT;
  function saveCache() {
    try {
      const extra = CFG.tokens.filter(t => !window.POOLS_CONFIG.tokens.some(k => k.id === t.id));
      localStorage.setItem(CACHE_KEY, JSON.stringify({ extra, pairs: CFG.pairs, pools: POOLS, owner: OWNER }, (k, v) => (typeof v === 'bigint' ? { $b: v.toString() } : v)));
    } catch (e) {}
  }
  function loadCache() {
    try {
      const c = JSON.parse(localStorage.getItem(CACHE_KEY) || 'null', (k, v) => (v && typeof v === 'object' && '$b' in v ? BigInt(v.$b) : v));
      if (!c) return;
      for (const t of c.extra || []) addToken(t);
      for (const pr of c.pairs || []) if (T[pr[0]] && T[pr[1]] && !CFG.pairs.some(([x, y]) => x === pr[0] && y === pr[1])) CFG.pairs.push(pr);
      POOLS = (c.pools || []).filter(p => T[p.A] && T[p.B]).map(p => ({ ...p, mine: 0n }));
      for (const p of POOLS) SEEN[[p.A, p.B].sort().join('/')] = p;
      if (c.owner) OWNER = c.owner;
    } catch (e) {}
  }
  let FEES = {};
  async function loadOwner() {
    try { OWNER = pool ? (await pool.functions.get_owner()).result?.value || null : null; } catch (e) { OWNER = null; }
    try { FEES = pool ? (await pool.functions.get_fee_settings()).result || {} : {}; } catch (e) { FEES = {}; }
  }
  async function loadBalances() {
    if (!W.address) return;
    const rows = await Promise.all(CFG.tokens.map(async t => [t.sym, big((await token(t.sym).functions.balanceOf({ owner: W.address })).result?.value)]));
    W.bal = Object.fromEntries(rows);
    W.mana = Number(await provider.getAccountRc(W.address)) / 1e8;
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
    return MARKET[sym] || 0;
  };
  const usdOf = (sym, raw) => fromRaw(raw, T[sym].dec) * pxOf(sym);
  const poolUsd = p => { const a = usdOf(p.A, p.ra), b = usdOf(p.B, p.rb); return a && b ? a + b : (a || b) * 2; };

  // KoinDX market prices (USD) per token, from each token's deepest KoinDX pair. Used to start a new pool at
  // the market price: starting off-price would let the first arbitrage trade take value from your deposit.
  let MARKET = {}, KDX = [];
  async function loadMarket() {
    try {
      const all = [];
      for (let pg = 1; pg < 12; pg++) { const j = await (await fetch(`https://api.koindx.com/v2/pairs?pageSize=100&page=${pg}`)).json(); if (!j.result || !j.result.length) break; all.push(...j.result); if (j.result.length < 100) break; }
      const best = {};
      for (const p of all) for (const [t, r] of [[p.token0.id, +p.reserve0], [p.token1.id, +p.reserve1]]) {
        const u = +p.reserveUSD; const id = t === 'koin' ? T.KOIN.id : t;
        if (r > 0 && u > ((best[id] || {}).liq || 0)) best[id] = { px: u / 2 / r, liq: u };
      }
      MARKET = Object.fromEntries(CFG.tokens.map(t => [t.sym, best[t.id] ? best[t.id].px : 0]));
      // KoinDX pairs between tokens this page knows, for the best-price router
      const symOf = id => { const t = byId(id === 'koin' ? T.KOIN.id : id); return t && t.sym; };
      KDX = all.map(p => ({ id: p.id, a: symOf(p.token0.id), b: symOf(p.token1.id) })).filter(p => p.a && p.b && p.a !== p.b);
    } catch (e) { MARKET = {}; }
  }

  // ---------- any token: pools created from the Owner panel are found on chain ----------
  // The pool contract announces every new pool (pool.pool_created_event). Only the owner can create pools,
  // so the owner wallet's history lists them all: no list to edit when a new pair is added.
  const BLOCKED = { '12Y5vW6gk8GceH53YfRkRre2Rrcsgw7Naq': 'VHP' }; // your rule: no VHP pools (and no KOINDX, by symbol)
  const blocked = t => BLOCKED[t.id] || /^(VHP|KOINDX)$/i.test(t.sym);
  const isAddr = a => /^1[1-9A-HJ-NP-Za-km-z]{25,34}$/.test(a || '');
  function addToken(t) {
    const have = byId(t.id); if (have) return have;
    const tk = { id: t.id, sym: T[t.sym] ? `${t.sym}·${t.id.slice(-4)}` : t.sym, dec: t.dec, name: t.name };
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
    return (TOKEN_CACHE[id] = { id, sym: String(sym).replace(/[^\w.-]/g, '').slice(0, 12) || 'TOKEN', dec: Number(dec), name: String(name || sym) });
  }
  function decodeCreated(data) {
    let d = String(data); while (d.length % 4) d += "=";
    const b = b64(d), f = {}; let i = 0;
    const varint = () => { let v = 0, sh = 0, x; do { x = b[i++]; v += (x & 0x7f) * 2 ** sh; sh += 7; } while (x & 0x80); return v; };
    while (i < b.length) { const tag = varint(), n = tag >> 3, w = tag & 7; if (w === 2) { const len = varint(); f[n] = b.slice(i, i + len); i += len; } else if (w === 0) f[n] = varint(); else break; }
    return { a: utils.encodeBase58(f[1]), b: utils.encodeBase58(f[2]), fee: f[3] };
  }
  async function discoverPools() {
    const who = OWNER || CFG.owner; if (!CONTRACT || !isAddr(who)) return false;
    const found = []; let seq = 0;
    for (let page = 0; page < 20; page++) {
      const r = await provider.call('account_history.get_account_history', { address: who, seq_num: String(seq), limit: 500, ascending: true, irreversible: false });
      const vals = (r && r.values) || [];
      for (const v of vals) for (const e of ((v.trx && v.trx.receipt && v.trx.receipt.events) || [])) {
        if (e.source === CONTRACT && e.name === 'pool.pool_created_event') { try { found.push(decodeCreated(e.data)); } catch (err) {} }
      }
      if (vals.length < 500) break;
      seq = Number(vals[vals.length - 1].seq_num || 0) + 1;
    }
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
  function renderPools() {
    const body = $('pBody');
    if (!CONTRACT) {
      body.innerHTML = CFG.pairs.slice(0, 5).map(([a, b]) => `<tr><td>${a} / ${b}</td><td><span class="feeTag">${a === 'KOIN' ? '3%' : '1%'}</span></td><td colspan="4" class="mute">planned</td></tr>`).join('');
      return;
    }
    if (!POOLS.length) { body.innerHTML = `<tr><td colspan="6" class="empty">${LOADED ? 'No pools yet.' : 'Loading pools…'}</td></tr>`; return; }
    body.innerHTML = POOLS.map(p => {
      const share = p.total ? Number(p.mine) / Number(p.total) * 100 : 0;
      const price = p.ra ? fromRaw(p.rb, T[p.B].dec) / fromRaw(p.ra, T[p.A].dec) : 0;
      return `<tr><td>${p.A} / ${p.B}</td><td><span class="feeTag">${p.fee / 100}%</span></td>
        <td>${fmt(fromRaw(p.ra, T[p.A].dec), 4)} ${p.A} · ${fmt(fromRaw(p.rb, T[p.B].dec), 4)} ${p.B}</td>
        <td>${price && price < 0.001 ? `1 ${p.B} = ${fmt(1 / price, 4)} ${p.A}` : `1 ${p.A} = ${fmt(price, price < 1 ? 8 : 4)} ${p.B}`}</td><td>${usd(poolUsd(p))}</td>
        <td>${p.mine ? fmt(share, 2) + '%' : '—'}</td></tr>`;
    }).join('');
    $('sPools').textContent = String(POOLS.length);
    $('sTvl').textContent = usd(POOLS.reduce((a, p) => a + poolUsd(p), 0));
  }
  function renderWallet() {
    const on = !!W.address;
    $('wConnect').hidden = on; $('wInfo').hidden = !on;
    if (on) {
      $('wAddr').textContent = short(W.address); $('wAddr').title = W.address;
      renderPick(W.address);
      $('wBal').innerHTML = CFG.tokens.map(t => `<div><b>${fmt(fromRaw(W.bal[t.sym] || 0n, t.dec), t.sym === 'vETH' ? 6 : 2)}</b><span>${t.sym}</span></div>`).join('');
    }
    $('ownerBox').hidden = !(on && OWNER && OWNER === W.address);
    document.body.classList.toggle('txbusy', !!W.busy);
  }
  function fillSelects() {
    const syms = CFG.tokens.map(t => t.sym);
    const opt = (list, v) => list.map(s => `<option ${s === v ? 'selected' : ''}>${s}</option>`).join('');
    const from = $('sFrom').value || 'KOIN';
    const reachable = syms.filter(s => s !== from); // the router finds a path (direct, or through another token)
    $('sFrom').innerHTML = opt(syms, from);
    const to = reachable.includes($('sTo').value) ? $('sTo').value : reachable[0];
    $('sTo').innerHTML = opt(reachable, to);
    const lp = $('lPool').value;
    const list = CONTRACT ? POOLS.map(p => `${p.A}/${p.B}`) : CFG.pairs.slice(0, 5).map(x => x.join('/'));
    $('lPool').innerHTML = list.map(k => `<option ${k === lp ? 'selected' : ''}>${k}</option>`).join('');
    const other = v => `<option value="__other" ${v === '__other' ? 'selected' : ''}>Other token…</option>`;
    const ca = $('cA').value || 'KOIN', cb = $('cB').value || 'vETH';
    $('cA').innerHTML = opt(syms, ca) + other(ca);
    $('cB').innerHTML = opt(syms, cb) + other(cb);
    $('cAxRow').hidden = $('cA').value !== '__other'; $('cBxRow').hidden = $('cB').value !== '__other';
  }
  function renderFeeSettings() {
    $('fsNow').textContent = FEES.collector ? `Now: bot ${short(FEES.collector)} claims into ${short(FEES.fee_to)}` : 'Now: off (only you can claim)';
  }
  async function doFeeSettings() {
    const a = $('fsAddr').value.trim();
    if (!/^1[1-9A-HJ-NP-Za-km-z]{25,34}$/.test(a)) throw new Error('That does not look like a Koinos address.');
    if (!(await review({ title: 'Let the bot auto-claim fees', intro: 'The bot will claim the owner fees and can only send them to this same address. You can change or turn this off any time.', rows: [['Collector', short(a)], ['Fees go to', short(a)]] }))) return;
    await send([await op(pool, 'set_fee_settings', { fee_to: a, collector: a })], 'Set auto-claim to ' + short(a));
  }
  function renderFees() {
    renderFeeSettings();
    const rows = POOLS.filter(p => p.ofA || p.ofB);
    $('feeBody').innerHTML = rows.length ? rows.map(p => `<tr><td>${p.A}/${p.B}</td><td>${fmt(fromRaw(p.ofA, T[p.A].dec), 6)} ${p.A} · ${fmt(fromRaw(p.ofB, T[p.B].dec), 6)} ${p.B}</td><td><button class="btn small" data-claim="${p.A}/${p.B}">Claim</button></td></tr>`).join('')
      : '<tr><td class="empty">No fees waiting yet.</td></tr>';
  }

  // ---------- swap ----------
  // ---------- best-price router: A Few Pools + KoinDX ----------
  // Every swap compares the direct pools and two-step routes through another token, on both A Few Pools and
  // KoinDX, and takes the one that gives the most. A route can mix venues; it is still one transaction, and the
  // final minimum makes the whole thing cancel if the result would be worse than you approved.
  const kdxCache = new Map();
  async function kdxReserves(id) {
    const c = kdxCache.get(id); if (c && Date.now() - c.at < 12000) return c.r;
    const d = pb(b64((await provider.call('chain.read_contract', { contract_id: id, entry_point: 0x6d0c5abf, args: '' })).result));
    const r = { r0: d[2] || 0n, r1: d[3] || 0n };
    kdxCache.set(id, { at: Date.now(), r });
    return r;
  }
  // every way to go from a to b in one hop: [{venue, id, fee, rin, rout}]
  async function edges(a, b) {
    const out = [];
    const p = findPool(a, b);
    if (p && p.ra && p.rb) { const inA = p.A === a; out.push({ venue: 'own', from: a, to: b, fee: p.fee, rin: inA ? p.ra : p.rb, rout: inA ? p.rb : p.ra, pool: p }); }
    for (const k of KDX) {
      if (!((k.a === a && k.b === b) || (k.a === b && k.b === a))) continue;
      try { const r = await kdxReserves(k.id); const fwd = k.a === a; if (r.r0 && r.r1) out.push({ venue: 'koindx', id: k.id, from: a, to: b, fee: 25, rin: fwd ? r.r0 : r.r1, rout: fwd ? r.r1 : r.r0 }); } catch (e) {}
    }
    return out;
  }
  const hopsOut = (hops, x) => LoopCore.simulate(hops.map(h => ({ rin: h.rin, rout: h.rout, venue: h.venue, feeBps: h.fee })), x);
  async function bestRoute(from, to, amt) {
    if (!amt || from === to) return null;
    const routes = (await edges(from, to)).map(e => [e]);
    const mids = Object.keys(T).filter(m => m !== from && m !== to);
    await Promise.all(mids.map(async m => {
      const [e1, e2] = await Promise.all([edges(from, m), edges(m, to)]);
      for (const x of e1) for (const y of e2) routes.push([x, y]);
    }));
    let best = null, direct = null;
    for (const hops of routes) {
      const out = hopsOut(hops, amt);
      if (out > 0n && (!best || out > best.out)) best = { hops, out };
      if (hops.length === 1 && hops[0].venue === 'own') direct = out;
    }
    if (!best) return null;
    best.direct = direct; best.from = from; best.to = to; best.amt = amt;
    // spot price along the route, for price impact
    best.spot = best.hops.reduce((r, h) => r * (Number(h.rout) / Number(h.rin)) * (1 - h.fee / 10000), 1);
    return best;
  }
  // one swap per venue run: consecutive KoinDX hops go through its router in one call
  function segments(route, minOutFinal) {
    const segs = [];
    for (const h of route.hops) {
      const last = segs[segs.length - 1];
      if (h.venue === 'koindx' && last && last.venue === 'koindx') { last.hops.push(h); last.path.push(h.to); }
      else segs.push({ venue: h.venue, hops: [h], path: [h.from, h.to] });
    }
    const k = 10000n - slipBps();
    let x = route.amt;
    segs.forEach((sg, i) => {
      sg.amountIn = x;
      sg.expected = hopsOut(sg.hops, x);
      sg.minOut = i === segs.length - 1 ? minOutFinal : sg.expected * k / 10000n;
      x = sg.minOut;
    });
    return segs;
  }
  const venueName = v => (v === 'own' ? 'A Few Pools' : 'KoinDX');
  const routeText = r => r.hops.map((h, i) => `${i ? '' : h.from}${i ? '' : ' → '}${h.to} <span class="mute">(${venueName(h.venue)} ${h.fee / 100}%)</span>`).join(' → ');
  const pathId = sym => (sym === 'KOIN' ? 'koin' : T[sym].id);

  let ROUTE = null, routeSeq = 0;
  function swapState() {
    const from = $('sFrom').value, to = $('sTo').value;
    const amt = toRaw($('sIn').value, T[from] ? T[from].dec : 8);
    const r = ROUTE && ROUTE.from === from && ROUTE.to === to && ROUTE.amt === amt ? ROUTE : null;
    const out = r ? r.out : 0n;
    const minOut = out * (10000n - slipBps()) / 10000n;
    return { from, to, amt, r, out, minOut };
  }
  let routeTimer = null;
  function updateRoute() {
    clearTimeout(routeTimer);
    routeTimer = setTimeout(async () => {
      const from = $('sFrom').value, to = $('sTo').value;
      if (!T[from] || !T[to]) return;
      const amt = toRaw($('sIn').value, T[from].dec);
      const me = ++routeSeq;
      let r = null; try { r = await bestRoute(from, to, amt); } catch (e) { console.warn('route', e); }
      if (me !== routeSeq) return;
      ROUTE = r || { from, to, amt, out: 0n, hops: [] };
      renderSwap(true);
    }, 250);
  }
  function renderSwap(fromRoute) {
    if (fromRoute !== true) updateRoute();
    const s = swapState();
    $('sFromBal').textContent = W.address ? `Balance: ${fmt(fromRaw(W.bal[s.from] || 0n, T[s.from].dec), 6)} ${s.from}` : '';
    $('sOut').value = s.out ? String(fromRaw(s.out, T[s.to].dec)) : '';
    const go = $('sGo');
    let label = 'Swap', ok = true;
    if (!CONTRACT) { label = 'Opening soon'; ok = false; }
    else if (!s.amt) { label = 'Enter an amount'; ok = false; }
    else if (!s.r) { label = 'Finding the best price…'; ok = false; }
    else if (!s.out) { label = 'No route for this pair'; ok = false; }
    else if (W.address && (W.bal[s.from] || 0n) < s.amt) { label = `Not enough ${s.from}`; ok = false; }
    else if (!W.address) label = 'Connect wallet to swap';
    go.textContent = label; go.disabled = !ok || W.busy;
    if (s.r && s.out) {
      const exec = fromRaw(s.out, T[s.to].dec) / fromRaw(s.amt, T[s.from].dec);
      const spot = s.r.spot * 10 ** (T[s.from].dec - T[s.to].dec);
      const impact = Math.max(0, (1 - exec / spot) * 100);
      const better = s.r.direct && s.r.out > s.r.direct ? ` <span class="up">(+${fmt((Number(s.r.out) / Number(s.r.direct) - 1) * 100, 2)}% vs our pool alone)</span>` : '';
      $('sInfo').innerHTML = `<span>Best route</span><b style="white-space:normal;text-align:right">${routeText(s.r)}${better}</b>
        <span>Price impact</span><b class="${impact > 5 ? 'down' : ''}">${fmt(impact, 2)}%</b>
        <span>Minimum you get</span><b>${fmt(fromRaw(s.minOut, T[s.to].dec), 8)} ${s.to}</b>`;
    } else $('sInfo').innerHTML = '';
  }
  async function doSwap() {
    if (!(await ensureConnected())) return;
    const s0 = swapState();
    kdxCache.clear();
    await loadPools();
    // fresh prices right before signing
    const r = await bestRoute(s0.from, s0.to, s0.amt);
    if (!r || !r.out) throw new Error('No route gives anything for this amount right now.');
    const minOut = r.out * (10000n - slipBps()) / 10000n;
    const segs = segments(r, minOut);
    const left = segs.slice(0, -1).map(sg => ({ sym: sg.path[sg.path.length - 1], amt: sg.expected - sg.minOut })).filter(x => x.amt > 0n);
    const ok = await review({
      title: `Swap ${s0.from} → ${s0.to}`,
      intro: segs.length > 1
        ? `Best price uses ${segs.length} swaps in one transaction (${segs.map(sg => venueName(sg.venue)).join(' then ')}). Each pool is approved for exactly what it takes. If the end result would be below the minimum, the whole transaction cancels.`
        : `One transaction on ${venueName(segs[0].venue)}: approve exactly this amount, then swap.`,
      rows: [['You pay', `${fmt(fromRaw(r.amt, T[r.from].dec), 8)} ${r.from}`], ['Route', routeText(r).replace(/<[^>]+>/g, '')], ['You get about', `${fmt(fromRaw(r.out, T[r.to].dec), 8)} ${r.to}`], ['At least', `${fmt(fromRaw(minOut, T[r.to].dec), 8)} ${r.to}`, 'up'],
        ...left.map(x => ['May stay in your wallet', `up to ${fmt(fromRaw(x.amt, T[x.sym].dec), 8)} ${x.sym} (a safety margin between the two swaps)`])],
    });
    if (!ok) return;
    const ops = [];
    for (const sg of segs) {
      const tokenIn = sg.path[0];
      if (sg.venue === 'own') {
        ops.push(await op(token(tokenIn), 'approve', { owner: W.address, spender: CONTRACT, value: sg.amountIn.toString() }));
        ops.push(await op(pool, 'swap', { from: W.address, token_in: T[tokenIn].id, token_out: T[sg.path[1]].id, amount_in: sg.amountIn.toString(), min_out: sg.minOut.toString() }));
      } else {
        ops.push(await op(token(tokenIn), 'approve', { owner: W.address, spender: PERIPHERY, value: sg.amountIn.toString() }));
        ops.push(await op(periphery, 'swap_tokens_in', { from: W.address, receiver: W.address, amountIn: sg.amountIn.toString(), amountOutMin: sg.minOut.toString(), path: sg.path.map(pathId) }));
      }
    }
    await send(ops, `Swap ${fmt(fromRaw(r.amt, T[r.from].dec), 6)} ${r.from} → ${r.to}`);
  }

  // ---------- liquidity ----------
  const selPool = () => { const [a, b] = ($('lPool').value || '/').split('/'); return findPool(a, b); };
  function addState() {
    const p = selPool(); if (!p) return null;
    let a = toRaw($('lA').value, T[p.A].dec), b;
    const first = p.total === 0n;
    if (first) b = toRaw($('lB').value, T[p.B].dec);
    else { b = p.ra ? a * p.rb / p.ra : 0n; }
    const minted = first ? 0n : (() => { const sA = a * p.total / p.ra, sB = b * p.total / p.rb; return sA < sB ? sA : sB; })();
    return { p, a, b, first, minted, minShares: minted ? minted * (10000n - slipBps()) / 10000n : 1n };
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
    $('lB').readOnly = !s.first;
    if (!s.first) $('lB').value = s.b ? String(fromRaw(s.b, T[s.p.B].dec)) : '';
    const pa = MARKET[s.p.A], pb = MARKET[s.p.B];
    if (s.first && pa && pb && document.activeElement !== $('lB') && $('lA').value) {
      // first deposit: fill the other side at the KoinDX market price
      const v = (parseFloat($('lA').value) * pa / pb).toFixed(T[s.p.B].dec).replace(/\.?0+$/, '');
      if (v !== $('lB').value) { $('lB').value = v; return renderAdd(); }
    }
    const usdA = s.a && pa ? fromRaw(s.a, T[s.p.A].dec) * pa : 0, usdB = s.b && pb ? fromRaw(s.b, T[s.p.B].dec) * pb : 0;
    $('lBNote').textContent = s.first
      ? (pa && pb ? `First deposit sets the price: filled at the KoinDX price (1 ${s.p.A} = ${fmt(pa / pb, 8)} ${s.p.B})` : 'First deposit sets the price')
      : 'Matched to the pool ratio';
    if (usdA || usdB) $('lABal').textContent += `  ·  about ${usd(usdA)} + ${usd(usdB)}`;
    $('lABal').textContent = W.address ? `Balance: ${fmt(fromRaw(W.bal[s.p.A] || 0n, T[s.p.A].dec), 6)}` : '';
    $('lBBal').textContent = W.address ? `Balance: ${fmt(fromRaw(W.bal[s.p.B] || 0n, T[s.p.B].dec), 6)}` : '';
    const share = s.minted && s.p.total ? Number(s.minted) / Number(s.p.total + s.minted) * 100 : (s.first ? 100 : 0);
    $('lInfo').innerHTML = s.a && s.b ? `<span>Your share of the pool</span><b>${fmt(share, 2)}%</b><span>Fee you earn on</span><b>${s.p.fee / 100 * 0.9}% of every trade (pool fee minus the 10% owner share), shared by LPs</b>` : '';
    let label = 'Add liquidity', ok = true;
    if (!s.a || !s.b) { label = 'Enter amounts'; ok = false; }
    else if (W.address && ((W.bal[s.p.A] || 0n) < s.a || (W.bal[s.p.B] || 0n) < s.b)) { label = 'Not enough balance'; ok = false; }
    else if (!W.address) label = 'Connect wallet';
    go.textContent = label; go.disabled = !ok || W.busy;
  }
  async function doAdd() {
    if (zapOn()) return doZap();
    if (!(await ensureConnected())) return;
    const s = addState();
    const ok = await review({
      title: `Add liquidity to ${s.p.A}/${s.p.B}`, intro: s.first ? 'This is the first deposit: it sets the starting price. 1,000 tiny shares are locked forever (standard protection).' : 'Amounts follow the pool\'s current ratio.',
      rows: [[s.p.A, fmt(fromRaw(s.a, T[s.p.A].dec), 8)], [s.p.B, fmt(fromRaw(s.b, T[s.p.B].dec), 8)], ['Minimum shares', s.minShares.toString()]],
    });
    if (!ok) return;
    const ops = [
      await op(token(s.p.A), 'approve', { owner: W.address, spender: CONTRACT, value: s.a.toString() }),
      await op(token(s.p.B), 'approve', { owner: W.address, spender: CONTRACT, value: s.b.toString() }),
      await op(pool, 'add_liquidity', { from: W.address, token_a: T[s.p.A].id, token_b: T[s.p.B].id, amount_a: s.a.toString(), amount_b: s.b.toString(), min_shares: s.minShares.toString() }),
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
    // pool after the swap: input side gains the swap minus the 10% owner share of the fee, output side loses q.out
    const ownerFee = q.fee * 1000n / 10000n;
    const rin2 = rin + sIn - ownerFee, rout2 = rout - q.out;
    const keep = X - sIn;
    const sh1 = keep * p.total / rin2, sh2 = minOut * p.total / rout2;
    const shares = sh1 < sh2 ? sh1 : sh2;
    return { p, inSym, outSym, X, sIn, out: q.out, minOut, keep, shares, minShares: shares * k / 10000n };
  }
  async function doZap() {
    if (!(await ensureConnected())) return;
    await loadPools();
    const z = zapState();
    if (!z || !z.X || !z.minOut || !z.minShares) throw new Error('Amount too small for a one-token deposit.');
    const ok = await review({
      title: `Add ${z.inSym} to ${z.p.A}/${z.p.B}`,
      intro: `One transaction: swap part of your ${z.inSym} for ${z.outSym} in this pool, then add both. The pool's ${z.p.fee / 100}% fee applies to the swapped part. Anything the pool can't match stays in your wallet.`,
      rows: [['You deposit', `${fmt(fromRaw(z.X, T[z.inSym].dec), 8)} ${z.inSym}`], ['Swapped first', `${fmt(fromRaw(z.sIn, T[z.inSym].dec), 8)} ${z.inSym} → at least ${fmt(fromRaw(z.minOut, T[z.outSym].dec), 8)} ${z.outSym}`], ['Minimum shares', z.minShares.toString()]],
    });
    if (!ok) return;
    const ops = [
      await op(token(z.inSym), 'approve', { owner: W.address, spender: CONTRACT, value: z.X.toString() }),
      await op(pool, 'swap', { from: W.address, token_in: T[z.inSym].id, token_out: T[z.outSym].id, amount_in: z.sIn.toString(), min_out: z.minOut.toString() }),
      await op(token(z.outSym), 'approve', { owner: W.address, spender: CONTRACT, value: z.minOut.toString() }),
      await op(pool, 'add_liquidity', { from: W.address, token_a: T[z.inSym].id, token_b: T[z.outSym].id, amount_a: z.keep.toString(), amount_b: z.minOut.toString(), min_shares: z.minShares.toString() }),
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
    return { p, shares, outA, outB, minA: outA * k / 10000n, minB: outB * k / 10000n };
  }
  function renderRem() {
    $('rPctLbl').textContent = $('rPct').value + '%';
    const s = remState(), go = $('rGo');
    if (!CONTRACT || !s) { go.disabled = true; $('rInfo').innerHTML = ''; return; }
    $('rInfo').innerHTML = `<span>Your shares</span><b>${s.p.mine.toString()}</b><span>You get about</span><b>${fmt(fromRaw(s.outA, T[s.p.A].dec), 8)} ${s.p.A} + ${fmt(fromRaw(s.outB, T[s.p.B].dec), 8)} ${s.p.B}</b>`;
    go.disabled = !s.shares || W.busy;
    go.textContent = !W.address ? 'Connect wallet' : s.p.mine ? 'Remove liquidity' : 'You have no shares here';
  }
  async function doRemove() {
    if (!(await ensureConnected())) return;
    const s = remState();
    if (!(await review({ title: `Remove liquidity from ${s.p.A}/${s.p.B}`, rows: [['Shares', s.shares.toString()], ['At least', `${fmt(fromRaw(s.minA, T[s.p.A].dec), 8)} ${s.p.A}`], ['and', `${fmt(fromRaw(s.minB, T[s.p.B].dec), 8)} ${s.p.B}`]] }))) return;
    await send([await op(pool, 'remove_liquidity', { from: W.address, token_a: T[s.p.A].id, token_b: T[s.p.B].id, shares: s.shares.toString(), min_a: s.minA.toString(), min_b: s.minB.toString() })], `Remove liquidity ${s.p.A}/${s.p.B}`);
  }

  // ---------- owner ----------
  async function doCreate() {
    const pick = async (sel, inp, which) => {
      if ($(sel).value !== '__other') return T[$(sel).value];
      const id = $(inp).value.trim();
      if (!isAddr(id)) throw new Error(`Paste the ${which} token's contract address (it starts with 1).`);
      return lookupToken(id);
    };
    const A = await pick('cA', 'cAx', 'first'), B = await pick('cB', 'cBx', 'second'), fee = +$('cFee').value;
    if (A.id === B.id) throw new Error('Pick two different tokens.');
    for (const t of [A, B]) if (blocked(t)) throw new Error(`No ${t.sym} pools: that's one of your rules (no VHP or KOINDX pools).`);
    const ex = (await pool.functions.get_pool({ token_a: A.id, token_b: B.id })).result;
    if (ex && ex.exists) throw new Error(`A ${A.sym}/${B.sym} pool already exists (${(+ex.fee_bps) / 100}%).`);
    const isNew = t => !window.POOLS_CONFIG.tokens.some(k => k.id === t.id);
    const rows = [['Pool', `${A.sym} / ${B.sym}`], ['Fee', `${fee / 100}% (owner gets 10% of it)`]];
    for (const t of [A, B]) rows.push([t.sym, `${t.name && t.name !== t.sym ? esc(t.name) + ' · ' : ''}${t.dec} decimals · ${t.id}`]);
    const unknown = [A, B].filter(isNew);
    const warn = 'The fee is permanent.' + (unknown.length ? ` Check ${unknown.map(t => t.sym).join(' and ')} on koinosblocks.com first: a token's own code runs on every swap and deposit, and anyone can make a token with any name.` : '');
    if (!(await review({ title: `Create ${A.sym}/${B.sym} at ${fee / 100}%`, intro: 'After creating, add the first liquidity to set the price.', rows, warn }))) return;
    await send([await op(pool, 'create_pool', { token_a: A.id, token_b: B.id, fee_bps: fee })], `Create pool ${A.sym}/${B.sym} ${fee / 100}%`);
    const ta = addToken(A), tb = addToken(B);
    if (!CFG.pairs.some(([x, y]) => (x === ta.sym && y === tb.sym) || (x === tb.sym && y === ta.sym))) CFG.pairs.push([ta.sym, tb.sym]);
    $('cAx').value = ''; $('cBx').value = '';
    await loadMarket(); await refresh();
  }
  async function doClaim(key) {
    const [a, b] = key.split('/'); const p = findPool(a, b);
    if (!(await review({ title: `Claim owner fees from ${a}/${b}`, rows: [[a, fmt(fromRaw(p.ofA, T[p.A].dec), 8)], [b, fmt(fromRaw(p.ofB, T[p.B].dec), 8)], ['To', short(W.address)]] }))) return;
    await send([await op(pool, 'claim_owner_fees', { token_a: T[p.A].id, token_b: T[p.B].id, to: W.address })], `Claim fees ${a}/${b}`);
  }

  // ---------- wallet / transactions ----------
  async function op(contract, fn, args) { const { operation } = await contract.functions[fn](args, { onlyOperation: true }); return operation; }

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
      const html = list.map((a, i) => `<option value="${a.address}">${acctLabel(a, i).replace(/[<>&"]/g, '')}</option>`).join('');
      if (sel.dataset.h !== html) { sel.innerHTML = html; sel.dataset.h = html; }
      sel.value = cur;
    }
  }
  async function connect() {
    if (!window.kondor) throw new Error('The Kondor connector did not load. Refresh and try again.');
    if (window.TermsGate && !(await window.TermsGate.connect())) return; // agree to the Terms on every connect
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
    saveAccts(list);
    // switch to the account Kondor just shared (the newest one), so "Accounts" also works as "switch"
    await useAccount(accounts[accounts.length - 1].address);
    toast(list.length > 1 ? `${list.length} accounts shared. Pick one from the list at the top.` : 'Wallet connected: ' + short(W.address), 'ok');
  }
  async function useAccount(addr) {
    if (W.busy) throw new Error('Wait for the current transaction to finish before switching accounts.');
    W.address = addr; W.bal = {}; W.mana = 0;
    try { localStorage.setItem('kc-wallet', addr); } catch (e) {}
    renderAll(); await refresh();
  }
  async function ensureConnected() { if (!W.address) await connect(); return !!W.address; }
  async function send(ops, label) {
    if (W.busy) throw new Error('Another transaction is still in progress.');
    if (window.TermsGate && !(await window.TermsGate.beforeSend())) throw new Error('You need to agree to the Terms of Use before sending a transaction.');
    W.busy = true; renderAll();
    try {
      const rc = Number(await provider.getAccountRc(W.address));
      if (rc < 5e7) throw new Error('Not enough mana to send a transaction. Mana comes from the KOIN in this wallet and recharges over time.');
      const tx = await Transaction.prepareTransaction({ header: { rc_limit: String(Math.min(rc, 5e8)), payer: W.address }, operations: ops }, provider, W.address);
      toast('Check the Kondor popup to review and sign.', 'info', 8000);
      const res = await kondor.getSigner(W.address).sendTransaction(JSON.parse(JSON.stringify(tx)), { broadcast: true, abis: plainAbis });
      const id = res.transaction.id;
      if (res.receipt && res.receipt.reverted) throw new Error('The transaction reverted (the price moved past your minimum). Nothing was traded.');
      logAct({ t: Date.now(), label, id, status: 'sent' });
      try { await provider.wait(id, 'byBlock', 60000); logAct({ id, status: 'confirmed' }); toast(label + ': confirmed', 'ok'); }
      catch (e) { logAct({ id, status: 'sent (not yet confirmed)' }); }
      $('sIn').value = ''; $('lA').value = ''; $('lB').value = '';
      await refresh();
    } catch (e) {
      const msg = String(e && e.message || e);
      if (/reject|denied|cancel/i.test(msg)) throw new Error('You rejected the transaction in Kondor. Nothing was sent.');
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
    $('aBody').innerHTML = l.length ? l.map(a => `<tr><td>${esc(new Date(a.t).toLocaleString())}</td><td>${esc(a.label)}</td><td>${esc(a.status)}</td><td><a href="${esc(CFG.explorer + a.id)}" target="_blank" rel="noopener">${esc(String(a.id).slice(6, 14))}…</a></td></tr>`).join('') : '<tr><td colspan="4" class="empty">Nothing yet.</td></tr>';
  }
  function toast(msg, kind = 'info', ms = 6000) {
    const d = document.createElement('div'); d.className = 'toast ' + kind; d.textContent = msg;
    $('toasts').appendChild(d); setTimeout(() => d.remove(), ms);
  }
  function review({ title, intro, rows, warn, confirm = 'Confirm in Kondor' }) {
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
  async function renderStats() {
    if (!CONTRACT) return;
    let snaps = [];
    try {
      const t = await (await fetch('https://raw.githubusercontent.com/bawcejawn/A-Few-Pools/stats/pools.jsonl?t=' + Date.now())).text();
      snaps = t.trim().split('\n').filter(Boolean).map(l => JSON.parse(l));
    } catch (e) { return; }
    if (!snaps.length) return;
    // value of one share, in "pool units": sqrt(ra*rb)/shares. Grows only from fees left in the pool.
    const val = p => { const s = Number(p.shares); return s ? Math.sqrt(Number(p.ra) * Number(p.rb)) / s : 0; };
    const last = snaps[snaps.length - 1];
    const rows = last.pools.map(p => {
      const key = p.a + p.b;
      const old = snaps.filter(x => Date.now() - new Date(x.at).getTime() >= 6.5 * 864e5).map(x => x.pools.find(q => q.a + q.b === key)).filter(Boolean).pop();
      const firstAt = snaps.find(x => x.pools.some(q => q.a + q.b === key)).at;
      const r7 = old && val(old) ? val(p) / val(old) - 1 : null;
      const A = byId(p.a), B = byId(p.b);
      const live = POOLS.find(x => T[x.A].id === p.a && T[x.B].id === p.b);
      return `<tr><td>${A ? A.sym : '?'} / ${B ? B.sym : '?'}</td><td><span class="feeTag">${p.fee / 100}%</span></td><td>${live ? usd(poolUsd(live)) : '—'}</td>
        <td>${r7 == null ? 'after 7 days' : (r7 * 100).toFixed(3) + '%'}</td><td>${r7 == null ? '—' : ((Math.pow(1 + r7, 365 / 7) - 1) * 100).toFixed(1) + '%'}</td><td>${esc(firstAt.slice(0, 10))}</td></tr>`;
    });
    $('stBody').innerHTML = rows.join('') || '<tr><td colspan="6" class="empty">No pools yet.</td></tr>';
  }

  function renderAll() { renderWallet(); renderPools(); fillSelects(); renderSwap(); renderAdd(); renderRem(); renderFees(); if (window.AFP) for (const f of window.AFP.onRefresh) { try { f(); } catch (e) { console.warn(e); } } }
  async function refresh() {
    try {
      [KOIN_USD] = await Promise.all([koinUsd(), loadOwner(), loadPools(), loadBalances()]);
      $('sKoin').textContent = KOIN_USD ? '$' + KOIN_USD.toFixed(4) : '—';
    } catch (e) { console.error(e); }
    renderAll();
  }

  document.addEventListener('DOMContentLoaded', () => {
    $('notDeployed').hidden = !!CONTRACT;
    $('fContract').textContent = CONTRACT || 'not deployed yet';
    $('wConnect').onclick = guarded(connect);
    $('wDisconnect').onclick = () => { W.address = null; W.bal = {}; try { localStorage.removeItem('kc-wallet'); localStorage.removeItem('kc-accounts'); } catch (e) {} renderAll(); };
    $('wSwitch').onclick = guarded(connect);
    $('wPick').onchange = e => guarded(useAccount)(e.target.value);
    $('sIn').oninput = renderSwap;
    $('sFrom').onchange = () => { fillSelects(); renderSwap(); };
    $('sTo').onchange = renderSwap;
    $('sFlip').onclick = () => { const f = $('sFrom').value, t = $('sTo').value; $('sFrom').value = t; fillSelects(); $('sTo').value = f; renderSwap(); };
    $('sMax').onclick = () => { const f = $('sFrom').value; let b = W.bal[f] || 0n; if (f === 'KOIN') { const m = toRaw(Math.max(0, W.mana - 1.5)); if (m < b) b = m; } $('sIn').value = String(fromRaw(b, T[f].dec)); renderSwap(); };
    $('slip').onchange = () => { renderSwap(); renderAdd(); renderRem(); };
    $('sGo').onclick = guarded(doSwap);
    document.querySelectorAll('.tabs button').forEach(b => b.onclick = () => {
      document.querySelectorAll('.tabs button').forEach(x => x.classList.toggle('on', x === b));
      $('lAdd').hidden = b.dataset.t !== 'add'; $('lRem').hidden = b.dataset.t !== 'remove';
    });
    $('lPool').onchange = () => { $('lA').value = ''; $('lB').value = ''; renderAdd(); renderRem(); };
    $('lA').oninput = renderAdd; $('lB').oninput = renderAdd;
    $('lAMax').onclick = () => { const p = selPool(); if (p) { const sym = zapOn() ? ($('lZTok').value || p.A) : p.A; $('lA').value = String(fromRaw(W.bal[sym] || 0n, T[sym].dec)); renderAdd(); } };
    const setZap = on => { $('lZap').checked = on; $('lOne').classList.toggle('on', on); $('lTwo').classList.toggle('on', !on); $('lA').value = ''; $('lB').value = ''; renderAdd(); };
    $('lOne').onclick = () => setZap(true);
    $('lTwo').onclick = () => setZap(false);
    $('lZTok').onchange = () => { $('lA').value = ''; renderAdd(); };
    $('lGo').onclick = guarded(doAdd);
    $('rPct').oninput = renderRem; $('rGo').onclick = guarded(doRemove);
    $('cGo').onclick = guarded(doCreate);
    $('fsGo').onclick = guarded(doFeeSettings);
    $('feeBody').onclick = e => { const b = e.target.closest('[data-claim]'); if (b) guarded(doClaim)(b.dataset.claim); };
    let saved = null; try { saved = localStorage.getItem('kc-wallet'); } catch (e) {}
    if (saved) W.address = saved;
    $('cA').addEventListener('change', () => { $('cAxRow').hidden = $('cA').value !== '__other'; });
    $('cB').addEventListener('change', () => { $('cBxRow').hidden = $('cB').value !== '__other'; });
    const discover = () => discoverPools().then(added => { if (added) return loadMarket().then(refresh); }).catch(e => console.warn('discover', e));
    loadCache(); renderActs(); renderAll(); loadMarket().then(renderAdd); refresh().then(renderStats).then(discover);
    setInterval(discover, 600000);
    setInterval(refresh, 20000);
  });

  window.KP = { quote, toRaw, fromRaw, get pools() { return POOLS; } };
  // for js/pools-insights.js (positions and charts)
  window.AFP = { T, CONTRACT, provider, fmt, fromRaw, usd, short, esc, pxOf, pb, b64, onRefresh: [], get pools() { return POOLS; }, get wallet() { return W.address; } };
})();
