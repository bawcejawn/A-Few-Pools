// KOIN's USD price for display and alerts: a liquidity-weighted MEDIAN over every KOIN/stablecoin pool on Koinos that
// holds enough money (KoinDX and A Few Pools; KOIN/vETH pools count too, priced through the vETH/stablecoin pools).
// vUSDT and vUSDC count as $1 (the same 1:1 Carl chose for the bot on 2026-12-03).
// Why: on 2026-12-03 a provider pulled ~99% of the KoinDX KOIN/vUSDT pool (about $10,000 down to about $77), so a $4
// trade there moved KOIN's price 17%. Reading one pool (or "the deepest" one) lets one thin pool move the whole site.
// Rules: a pool below MIN_POOL_USD is ignored; each pool's vote weighs as much as the money in it; a pool more than
// OUTLIER_PCT away from the first median is dropped and the median is taken again. thin=true when what is left is
// small, so callers that act on the price (alerts) can hold back.
// Runs in the browser (window.KoinPrice) and in Node (globalThis.KoinPrice). Display and alerts only: no trade uses it.
(function (g) {
  const KOIN = '19GYjDBVXU7keLbYvMLazsGQn3GTWHjHkK', VETH = '1Tf1QKv3gVYLjq34yURSHw5ErTYbFjqTG';
  const VUSDT = '12VoHz41a4HtfiyhTWbg9RXqGMRbYk6pXh', VUSDC = '1N8iYrYEJdCVK1rhbqv3qZUzHcpoeKmFnj';
  const SYM = { [KOIN]: 'KOIN', [VETH]: 'vETH', [VUSDT]: 'vUSDT', [VUSDC]: 'vUSDC' };
  const STABLE = new Set([VUSDT, VUSDC]);
  const OWN = '17JXKTCKbhAemkUnU7414frEXBj2X6DebR'; // A Few Pools pool contract (js/pools-config.js `contract`)
  // KoinDX pairs read straight from the chain (KoinDX's own API is not needed)
  const POOLS = [
    { id: '1E8AjPZxKLJGFouXtNNkPcYxAgsTh4AUTN', label: 'KoinDX KOIN/vUSDT' },
    { id: '19ygpmxRiM9zU7yiVc9wnbtHEK4Aa6s2gL', label: 'KoinDX KOIN/vUSDC' },
    { id: '1PWto4ZxqG9HMiBLzesRUiBULuzosKexsg', label: 'KoinDX KOIN/vETH' },
  ];
  const OWN_PAIRS = [[KOIN, VUSDT], [KOIN, VUSDC], [KOIN, VETH], [VETH, VUSDT], [VETH, VUSDC]];
  const MIN_POOL_USD = 100;   // a pool holding less than this (both sides, in $) is ignored
  const OUTLIER_PCT = 15;     // a pool this far from the first median is dropped
  const THIN_USD = 500;       // less than this in total (or only one pool left) = thin
  const SHALLOW_USD = 500;    // the market chart warns when its pool holds less than this
  const REF_MAX_PCT = 25;     // offChainCheck: on-chain vs off-chain price this far apart = do not trust either

  // sources: [{ price, weight }]. The price where half the weight is below and half above.
  function weightedMedian(sources) {
    const s = sources.filter(x => x.price > 0 && x.weight > 0 && Number.isFinite(x.price) && Number.isFinite(x.weight))
      .sort((a, b) => a.price - b.price);
    if (!s.length) return 0;
    const total = s.reduce((a, x) => a + x.weight, 0);
    let cum = 0;
    for (let i = 0; i < s.length; i++) {
      cum += s[i].weight;
      if (cum * 2 > total) return s[i].price;
      if (cum * 2 === total) return i + 1 < s.length ? (s[i].price + s[i + 1].price) / 2 : s[i].price;
    }
    return s[s.length - 1].price;
  }

  // pools: [{ id, label, a, b, ra, rb }] with token ids and reserves in whole tokens (any venue, any token order;
  // pools of other tokens are skipped). Returns { price, depthUsd, used, thin, label, id, ethUsd, sources } or null.
  function fromPools(pools) {
    const ok = p => p && SYM[p.a] && SYM[p.b] && p.a !== p.b && p.ra > 0 && p.rb > 0 && Number.isFinite(+p.ra) && Number.isFinite(+p.rb);
    const rows = (pools || []).filter(ok).map(p => ({ ...p, ra: +p.ra, rb: +p.rb }));
    const side = (p, t) => (p.a === t ? p.ra : p.rb), other = (p, t) => (p.a === t ? p.b : p.a);
    const has = (p, t) => p.a === t || p.b === t;
    const name = p => p.label || `${p.venue ? p.venue + ' ' : ''}${SYM[p.a]}/${SYM[p.b]}`;
    // ETH's dollar price from the vETH/stablecoin pools (same floor and median)
    const eth = rows.filter(p => has(p, VETH) && STABLE.has(other(p, VETH)))
      .map(p => ({ price: side(p, other(p, VETH)) / side(p, VETH), weight: 2 * side(p, other(p, VETH)) }))
      .filter(x => x.weight >= MIN_POOL_USD);
    const ethUsd = weightedMedian(eth), ethDepth = eth.reduce((a, x) => a + x.weight, 0);
    const all = [];
    for (const p of rows) {
      if (!has(p, KOIN)) continue;
      const o = other(p, KOIN), k = side(p, KOIN), q = side(p, o);
      if (STABLE.has(o)) all.push({ id: p.id || name(p), label: name(p), price: q / k, depthUsd: 2 * q, weight: 2 * q });
      else if (o === VETH && ethUsd > 0) {
        // a KOIN/vETH pool is only as trustworthy as the ETH price behind it: it never weighs more than that
        const d = 2 * q * ethUsd;
        all.push({ id: p.id || name(p), label: name(p) + ' (via vETH)', price: q / k * ethUsd, depthUsd: d, weight: Math.min(d, ethDepth) });
      }
    }
    for (const s of all) if (s.depthUsd < MIN_POOL_USD) s.skip = 'too little money in it';
    let use = all.filter(s => !s.skip);
    const first = weightedMedian(use);
    if (!(first > 0)) return null;
    for (const s of use) if (Math.abs(s.price / first - 1) * 100 > OUTLIER_PCT) s.skip = `more than ${OUTLIER_PCT}% from the others`;
    if (use.every(s => s.skip)) { // all far apart (e.g. two equal pools 30%+ apart): keep the one nearest the median
      const near = use.reduce((a, s) => (Math.abs(s.price - first) < Math.abs(a.price - first) ? s : a), use[0]);
      near.skip = '';
    }
    use = use.filter(s => !s.skip);
    const price = weightedMedian(use);
    if (!(price > 0)) return null;
    const depthUsd = use.reduce((a, s) => a + s.weight, 0);
    const top = use.reduce((a, s) => (s.weight > a.weight ? s : a), use[0]);
    return {
      price, depthUsd, used: use.length, thin: use.length < 2 || depthUsd < THIN_USD, ethUsd: ethUsd || 0,
      label: use.length === 1 ? use[0].label : `median of ${use.length} KOIN pools`, id: top.id,
      sources: all.map(s => ({ id: s.id, label: s.label, price: s.price, depthUsd: s.depthUsd, used: !s.skip, why: s.skip || '' })),
    };
  }

  // Compares the on-chain result with an outside price (e.g. an exchange average). ok=false when they are more than
  // maxPct apart: one of them is being pushed around or is broken, so nothing should act on it.
  function offChainCheck(res, ref, maxPct = REF_MAX_PCT) {
    if (!res || !(res.price > 0) || !(ref > 0) || !Number.isFinite(ref)) return { ok: true, checked: false, diffPct: 0 };
    const diffPct = (res.price / ref - 1) * 100;
    return { ok: Math.abs(diffPct) <= maxPct, checked: true, diffPct };
  }

  function bytes(s) {
    const t = String(s || '').replace(/-/g, '+').replace(/_/g, '/');
    if (typeof atob === 'function') return Uint8Array.from(atob(t), c => c.charCodeAt(0));
    return Uint8Array.from(Buffer.from(t, 'base64'));
  }
  // contract arguments go out as base64url (what koilib sends)
  function b64(arr) {
    const t = typeof btoa === 'function' ? btoa(String.fromCharCode(...arr)) : Buffer.from(arr).toString('base64');
    return t.replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
  }
  function pb(buf) {
    const o = {}; let i = 0;
    const vr = () => { let r = 0n, s = 0n, b; do { b = buf[i++]; r |= BigInt(b & 127) << s; s += 7n; } while (b & 128); return r; };
    while (i < buf.length) { const k = Number(vr()), f = k >> 3, t = k & 7; if (t === 0) o[f] = vr(); else if (t === 2) { const l = Number(vr()); o[f] = buf.slice(i, i + l); i += l; } else break; }
    return o;
  }

  // address bytes <-> base58 text (used when the caller has no koilib, e.g. the GitHub alert script)
  const ABC = '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz';
  function base58(buf) {
    let n = 0n; for (const b of buf) n = n * 256n + BigInt(b);
    let s = ''; while (n > 0n) { s = ABC[Number(n % 58n)] + s; n /= 58n; }
    for (const b of buf) { if (b !== 0) break; s = '1' + s; }
    return s;
  }
  function unbase58(s) {
    let n = 0n; for (const c of s) { const v = ABC.indexOf(c); if (v < 0) throw new Error('bad address'); n = n * 58n + BigInt(v); }
    const out = []; while (n > 0n) { out.unshift(Number(n & 255n)); n >>= 8n; }
    for (const c of s) { if (c !== '1') break; out.unshift(0); }
    return out;
  }

  const TOKENS = new Map(); // KoinDX pair -> [token0, token1]: a pair's tokens never change, read them once
  // Reads the KoinDX pairs in POOLS and the A Few Pools pools, then combines them with fromPools().
  // call(method, params) is a Koinos JSON-RPC call (returns the result). b58(bytes) turns address bytes into an
  // address (a built-in encoder is used when none is given). opts.own = pool contract (default OWN; '' = skip it).
  // One pool failing to read just leaves it out.
  async function read(call, b58 = base58, opts = {}) {
    const rc = async (id, ep, args = '') => pb(bytes((await call('chain.read_contract', { contract_id: id, entry_point: ep, args })).result));
    const kdx = POOLS.map(async p => {
      try {
        let t = TOKENS.get(p.id);
        // both reads together, and both always awaited (a stray rejected read would crash the Node alert script)
        const [res, x] = await Promise.all([rc(p.id, 0x6d0c5abf), t ? null : rc(p.id, 0x7d5b5ed7)]);
        if (!t) {
          if (!x || !x[1] || !x[2]) return null; // token order unknown: never guess which side is KOIN
          t = [b58(x[1]), b58(x[2])]; TOKENS.set(p.id, t);
        }
        return { id: p.id, label: p.label, a: t[0], b: t[1], ra: Number(res[2] || 0n) / 1e8, rb: Number(res[3] || 0n) / 1e8 };
      } catch (e) { return null; }
    });
    const own = opts.own === undefined ? OWN : opts.own;
    const mine = !own ? [] : OWN_PAIRS.map(async ([x, y]) => {
      try {
        const ax = unbase58(x), ay = unbase58(y);
        const d = await rc(own, 0x5c137711, b64([0x0a, ax.length, ...ax, 0x12, ay.length, ...ay]));
        if (!d[1] || !d[2] || !d[3]) return null;
        const a = b58(d[2]), b = b58(d[3]);
        if (![x, y].includes(a) || ![x, y].includes(b)) return null;
        return { id: `${own}:${SYM[x]}/${SYM[y]}`, label: `A Few Pools ${SYM[x]}/${SYM[y]}`, a, b, ra: Number(d[4] || 0n) / 1e8, rb: Number(d[5] || 0n) / 1e8 };
      } catch (e) { return null; }
    });
    return fromPools(await Promise.all([...kdx, ...mine]));
  }

  // KoinDX KOIN/token pairs for official tokens that have no dollar pool of their own (same pairs as
  // scripts/market-history.mjs and js/basket-perf.js). Used by the swap box (js/embed.js) for a rough price.
  const KOIN_PAIRS = {
    '12Y5vW6gk8GceH53YfRkRre2Rrcsgw7Naq': '1NqLghiFRwkXZR7NBFHHiCJkF5gLHyJap1', // VHP
    '17t977jJZ7DYKPQsjqtStbpvmde1DditXW': '1914pEZsFMmAUJ1BkPgRzhTSn8muxKgRYa', // UP
    '1Ee4FLRyLWEhmhGZzwiRe82yXtJmq5J7yJ': '156dxwshpLoFfcfQLchk8LRYw7WXSjLb1X', // RLE
    '1DdERbxQte8XCwLQT8KVDyq1NJo5EGhpdg': '14U6hjB6mdDj3HtHiT2Cgjmv2TfKmcveXR', // KOINDX
  };
  // KoinDX KOIN pairs of the unofficial tokens A Few Pools opened pools for (js/launch-rules.js OWNER_OPENED). Only the
  // Pools page asks for them, for its price warnings; the swap box and the P2P fee keep to KOIN_PAIRS.
  const MORE_PAIRS = {
    '1A7ix1dr77wUVD3XtCwbthbysT5LeB1CeG': '1LHSoD7mRrwtXxrJ8dDY9BegThnNKaHptr', // DRUGS
    '1HMmpaijocfMvTXDZ6hchQdqDfg2YoFdca': '147VtrwCSKnHSFXZ2HJg7Y9YxmbVFLhamu', // MK
  };
  // Reads each KOIN_PAIRS pool (or the given pairs): { [token id]: { koin: KOIN per 1 token, koinSide: KOIN in the pool } }.
  // A pool that fails to read, or whose tokens are not KOIN + that token, is left out (never guessed).
  // Display only: assumes 8 decimals on both sides (true for every token in KOIN_PAIRS, js/official-tokens.js, and in MORE_PAIRS).
  async function koinRates(call, b58 = base58, pairs = KOIN_PAIRS) {
    const rc = async (id, ep) => pb(bytes((await call('chain.read_contract', { contract_id: id, entry_point: ep, args: '' })).result));
    const out = {};
    await Promise.all(Object.entries(pairs).map(async ([tok, pair]) => {
      try {
        let t = TOKENS.get(pair);
        const [res, x] = await Promise.all([rc(pair, 0x6d0c5abf), t ? null : rc(pair, 0x7d5b5ed7)]);
        if (!t) {
          if (!x || !x[1] || !x[2]) return;
          t = [b58(x[1]), b58(x[2])]; TOKENS.set(pair, t);
        }
        const ra = Number(res[2] || 0n) / 1e8, rb = Number(res[3] || 0n) / 1e8;
        let k, q;
        if (t[0] === KOIN && t[1] === tok) { k = ra; q = rb; } else if (t[1] === KOIN && t[0] === tok) { k = rb; q = ra; } else return;
        if (k > 0 && q > 0 && Number.isFinite(k) && Number.isFinite(q)) out[tok] = { koin: k / q, koinSide: k };
      } catch (e) { /* left out */ }
    }));
    return out;
  }

  // The same for A Few Pools' own KOIN/token pools: { [token id]: { koin, koinSide } }. No such pool, or a failed read:
  // left out. Display only (the swap box uses whichever of the two pools holds more KOIN).
  async function ownRates(call, b58 = base58, ids = Object.keys(KOIN_PAIRS), own = OWN) {
    const out = {}, ak = unbase58(KOIN);
    await Promise.all(ids.map(async tok => {
      try {
        const at = unbase58(tok);
        const d = pb(bytes((await call('chain.read_contract', { contract_id: own, entry_point: 0x5c137711, args: b64([0x0a, ak.length, ...ak, 0x12, at.length, ...at]) })).result));
        if (!d[1] || !d[2] || !d[3]) return;
        const a = b58(d[2]), b = b58(d[3]), ra = Number(d[4] || 0n) / 1e8, rb = Number(d[5] || 0n) / 1e8;
        const [k, q] = a === KOIN && b === tok ? [ra, rb] : b === KOIN && a === tok ? [rb, ra] : [0, 0];
        if (k > 0 && q > 0) out[tok] = { koin: k / q, koinSide: k };
      } catch (e) { /* left out */ }
    }));
    return out;
  }

  g.KoinPrice = { ownRates, KOIN_PAIRS, MORE_PAIRS, koinRates, KOIN, VETH, VUSDT, VUSDC, OWN, POOLS, OWN_PAIRS, MIN_POOL_USD, OUTLIER_PCT, THIN_USD, SHALLOW_USD, REF_MAX_PCT,
    weightedMedian, fromPools, offChainCheck, read, base58, unbase58, forget: () => TOKENS.clear() };
})(typeof window !== 'undefined' ? window : globalThis);
