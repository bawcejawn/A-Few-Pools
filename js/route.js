// Route finder (read only): the best way to get from what you have to what you want, across Koinos and Ethereum.
// It never connects a wallet or sends anything. It compares every sensible path:
//   swap on the chain you're on, bridge with Vortex (KOIN<->vKOIN, vETH<->ETH, vUSDT<->USDT, vUSDC<->USDC), swap on the other chain
// and ranks them by what you end up with after network costs. Prices: KoinDX + A Few Pools (Koinos, exact pool math on
// current reserves) and GeckoTerminal's Uniswap pool data (Ethereum, an estimate: Uniswap shows the exact quote).
(() => {
  const $ = id => document.getElementById(id);
  const CFG = window.POOLS_CONFIG || {};
  const KT = Object.fromEntries((CFG.tokens || []).map(t => [t.sym, t.id]));
  const KOIN = KT.KOIN || '19GYjDBVXU7keLbYvMLazsGQn3GTWHjHkK';
  const E = {
    vKOIN: '0xa50ad3a559a10f384a5bb2e27516f63e0b937b1a', ETH: '0xc02aaa39b223fe8d0a0e5c4f27ead9083c756cc2',
    USDT: '0xdac17f958d2ee523a2206206994597c13d831ec7', USDC: '0xa0b86991c6218b36c1d19d4a2e9eb0ce3606eb48',
  };
  const NATIVE_ETH = '0x0000000000000000000000000000000000000000';
  // the 8 assets Vortex connects (each bridges 1:1 to its twin on the other chain)
  const ASSETS = [
    { key: 'k:KOIN', chain: 'koinos', sym: 'KOIN', id: KOIN, twin: 'e:vKOIN' },
    { key: 'k:vUSDT', chain: 'koinos', sym: 'vUSDT', id: KT.vUSDT, twin: 'e:USDT' },
    { key: 'k:vUSDC', chain: 'koinos', sym: 'vUSDC', id: KT.vUSDC, twin: 'e:USDC' },
    { key: 'k:vETH', chain: 'koinos', sym: 'vETH', id: KT.vETH, twin: 'e:ETH' },
    { key: 'e:vKOIN', chain: 'ethereum', sym: 'vKOIN', id: E.vKOIN, twin: 'k:KOIN' },
    { key: 'e:USDT', chain: 'ethereum', sym: 'USDT', id: E.USDT, twin: 'k:vUSDT' },
    { key: 'e:USDC', chain: 'ethereum', sym: 'USDC', id: E.USDC, twin: 'k:vUSDC' },
    { key: 'e:ETH', chain: 'ethereum', sym: 'ETH', id: E.ETH, twin: 'k:vETH' },
  ];
  const A = Object.fromEntries(ASSETS.map(a => [a.key, a]));
  const CHAIN = { koinos: 'Koinos', ethereum: 'Ethereum' };
  // Ethereum gas used (approximate, typical): an approval, a Uniswap swap, a Vortex deposit, a Vortex redeem
  const GAS = { approve: 46000, swap: 170000, bridgeDeposit: 120000, redeem: 180000 };
  const AGG_FEE = 0.001;
  const KOINISH = new Set([KOIN, E.vKOIN]); // only ever the first or last token of a swap // the A Few Pools aggregator fee, when a Koinos swap doesn't use an A Few Pools pool

  const esc = s => String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const fmt = (x, max) => {
    if (!isFinite(x)) return '—';
    const d = max ?? (x >= 1000 ? 0 : x >= 1 ? 2 : x >= 0.01 ? 4 : 8);
    return x.toLocaleString(undefined, { maximumFractionDigits: d, minimumFractionDigits: 0 });
  };
  const usd = x => (x >= 1 ? '$' + x.toLocaleString(undefined, { maximumFractionDigits: 2, minimumFractionDigits: 2 }) : '$' + x.toPrecision(2));

  // ---------- markets ----------
  let M = null; // { pools: {koinos: [...], ethereum: [...]}, price: {assetKey: usd}, gasGwei, ethUsd, at }
  // each request gets 3 tries (rate limits and brief outages show up in browsers as "Failed to fetch")
  const getJson = async (u, opts) => {
    let err;
    for (let i = 0; i < 3; i++) {
      try { const r = await fetch(u, opts); if (r.ok) return await r.json(); err = new Error(u.split('/')[2] + ' ' + r.status); }
      catch (e) { err = new Error(u.split('/')[2] + ' unreachable'); }
      await new Promise(res => setTimeout(res, 800 * (i + 1)));
    }
    throw err;
  };

  async function koinosPools() {
    const out = [];
    const norm = id => (id === 'koin' ? KOIN : id);
    for (let pg = 1; pg < 12; pg++) {
      let j; try { j = await getJson(`https://api.koindx.com/v2/pairs?pageSize=100&page=${pg}`); } catch (e) { if (pg === 1) console.warn('KoinDX', e); break; }
      for (const p of j.result || []) {
        const r0 = +p.reserve0, r1 = +p.reserve1;
        if (!(r0 > 0 && r1 > 0) || +p.reserveUSD < 20) continue;
        out.push({ venue: 'KoinDX', id: p.id, d0: +p.token0.decimals || 8, d1: +p.token1.decimals || 8, a: norm(p.token0.id), b: norm(p.token1.id), sa: p.token0.symbol, sb: p.token1.symbol, ra: r0, rb: r1, fee: 0.0025, usd: +p.reserveUSD });
      }
      if (!j.result || j.result.length < 100) break;
    }
    // A Few Pools (read from the chain)
    try {
      const provider = new Provider([CFG.rpc || 'https://api.koinos.io', 'https://api.koinosblocks.com']);
      const pool = new Contract({ id: CFG.contract, abi: window.POOL_ABI, provider });
      const symOf = Object.fromEntries((CFG.tokens || []).map(t => [t.id, t.sym]));
      await Promise.all((CFG.pairs || []).map(async ([x, y]) => {
        try {
          const r = (await pool.functions.get_pool({ token_a: KT[x], token_b: KT[y] })).result;
          if (!r || !r.exists || !+r.reserve_a || !+r.reserve_b) return;
          out.push({ venue: 'A Few Pools', a: r.token_a, b: r.token_b, sa: symOf[r.token_a], sb: symOf[r.token_b], ra: +r.reserve_a / 1e8, rb: +r.reserve_b / 1e8, fee: (r.fee_bps || 0) / 10000, usd: 0 });
        } catch (e) {}
      }));
    } catch (e) { console.warn('A Few Pools', e); }
    return out;
  }

  async function ethereumMarkets() {
    const j = await getJson(`https://api.geckoterminal.com/api/v2/networks/eth/tokens/${E.vKOIN}/pools`);
    const tp = await getJson(`https://api.geckoterminal.com/api/v2/simple/networks/eth/token_price/${E.ETH},${E.USDT},${E.USDC},${E.vKOIN}`);
    const px = tp.data.attributes.token_prices;
    const price = { ETH: +px[E.ETH], USDT: +px[E.USDT] || 1, USDC: +px[E.USDC] || 1, vKOIN: +px[E.vKOIN] };
    const pools = [];
    for (const p of j.data || []) {
      const at = p.attributes, liq = +at.reserve_in_usd;
      // skip tiny or stale pools: under $1,000, or a vKOIN price far from vKOIN's market price (a pool nobody trades)
      if (!(liq >= 1000)) continue;
      const addr = s => String(s || '').replace(/^eth_/, '').toLowerCase();
      let base = addr(p.relationships?.base_token?.data?.id), quote = addr(p.relationships?.quote_token?.data?.id);
      if (quote === NATIVE_ETH) quote = E.ETH;
      if (base === NATIVE_ETH) base = E.ETH;
      const pb = +at.base_token_price_usd, pq = +at.quote_token_price_usd;
      if (!(pb > 0 && pq > 0)) continue;
      const vk = base === E.vKOIN ? pb : quote === E.vKOIN ? pq : 0;
      if (vk && price.vKOIN > 0 && Math.abs(vk / price.vKOIN - 1) > 0.35) continue;
      const fee = (+((at.name || '').match(/([\d.]+)%/) || [])[1] || 0.3) / 100;
      const name = (at.name || '').replace(/\s+/g, ' ');
      // Uniswap v3/v4 pools are concentrated, so this is an estimate: half the pool's value on each side
      pools.push({ venue: 'Uniswap', name, a: base, b: quote, ra: liq / 2 / pb, rb: liq / 2 / pq, fee, usd: liq, dex: at.name });
    }
    // the big Uniswap markets between ETH, USDT and USDC: deep enough that only their fee matters here
    const deep = 5e7;
    pools.push({ venue: 'Uniswap', name: 'ETH/USDT', a: E.ETH, b: E.USDT, ra: deep / price.ETH, rb: deep / price.USDT, fee: 0.0005, usd: 2 * deep });
    pools.push({ venue: 'Uniswap', name: 'ETH/USDC', a: E.ETH, b: E.USDC, ra: deep / price.ETH, rb: deep / price.USDC, fee: 0.0005, usd: 2 * deep });
    pools.push({ venue: 'Uniswap', name: 'USDT/USDC', a: E.USDT, b: E.USDC, ra: deep / price.USDT, rb: deep / price.USDC, fee: 0.0001, usd: 2 * deep });
    return { pools, price };
  }

  async function gasGwei() {
    try {
      const j = await getJson('https://ethereum-rpc.publicnode.com', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'eth_gasPrice', params: [] }) });
      return parseInt(j.result, 16) / 1e9 * 1.25; // a little headroom over the current price
    } catch (e) { return 3; } // if the node can't be reached: a cautious guess
  }

  async function loadMarkets() {
    // one source failing must not blank the page: keep the last good data for that source, or skip it
    const [kr, er, gr] = await Promise.allSettled([koinosPools(), ethereumMarkets(), gasGwei()]);
    let kp = kr.status === 'fulfilled' && kr.value.length ? kr.value : (M ? M.pools.koinos : []);
    let em = er.status === 'fulfilled' ? er.value : (M ? M.em : null);
    const g = gr.status === 'fulfilled' ? gr.value : 3;
    if (!kp.length && !em) throw new Error('price sources unreachable');
    const ethDown = !em;
    if (!em) {
      // no Ethereum data: Koinos-only results; ETH priced from the Koinos vETH market
      const spot0 = (x, y) => { const p = kp.filter(q => (q.a === x && q.b === y) || (q.a === y && q.b === x)).sort((m, n) => n.usd - m.usd)[0]; return p ? (p.a === x ? p.rb / p.ra : p.ra / p.rb) : 0; };
      const k = spot0(KOIN, KT.vUSDT) || 0.015;
      em = { pools: [], price: { ETH: spot0(KT.vETH, KT.vUSDT) || spot0(KT.vETH, KOIN) * k || 2000, USDT: 1, USDC: 1, vKOIN: k } };
    }
    // USD prices on Koinos from the deepest KOIN/vUSDT or KOIN/vUSDC pool (stablecoins counted at $1): since
    // 2026-12-03 the KoinDX KOIN/vUSDT pool is nearly empty, so it alone can't be trusted for KOIN's price
    const stable = t => t === KT.vUSDT || t === KT.vUSDC;
    const deepest = kp.filter(p => (p.a === KOIN && stable(p.b)) || (p.b === KOIN && stable(p.a))).sort((x, y) => y.usd - x.usd)[0];
    const koinUsd = deepest ? (deepest.a === KOIN ? deepest.rb / deepest.ra : deepest.ra / deepest.rb) : em.price.vKOIN;
    const spot = (x, y) => { const p = kp.filter(q => (q.a === x && q.b === y) || (q.a === y && q.b === x)).sort((m, n) => n.usd - m.usd)[0]; return p ? (p.a === x ? p.rb / p.ra : p.ra / p.rb) : 0; };
    const price = {
      'k:KOIN': koinUsd, 'k:vUSDT': 1, 'k:vUSDC': spot(KT.vUSDC, KOIN) * koinUsd || 1, 'k:vETH': spot(KT.vETH, KOIN) * koinUsd || em.price.ETH,
      'e:vKOIN': em.price.vKOIN, 'e:ETH': em.price.ETH, 'e:USDT': em.price.USDT, 'e:USDC': em.price.USDC,
    };
    // ETH's dollar price from Uniswap's own ETH/USDC quote (the same quoter the routes use), so ETH and the
    // stablecoins are priced consistently; USDT and USDC count as $1 (what an exchange charges for them)
    price['e:USDT'] = 1; price['e:USDC'] = 1;
    if (!ethDown && window.EthSwap && window.EthSwap.quoteLeg) {
      try { const px = Number(await window.EthSwap.quoteLeg({ v: 3, path: ['ETH', 'USDC'] }, 10n ** 18n)) / 1e6; if (px > 0) { price['e:ETH'] = px; em.price.ETH = px; } } catch (e) {}
    }
    QCACHE.clear();
    M = { pools: { koinos: kp, ethereum: em.pools }, price, gasGwei: g, ethUsd: em.price.ETH, at: Date.now(), em: ethDown ? (M && M.em) : em, ethDown, koinosDown: kr.status !== 'fulfilled' };
    return M;
  }

  // ---------- swaps on one chain ----------
  const hopOut = (p, from, x) => { const fwd = p.a === from; const rin = fwd ? p.ra : p.rb, rout = fwd ? p.rb : p.ra; const xi = x * (1 - p.fee); return rout * xi / (rin + xi); };
  // best path (up to 2 hops on Ethereum, 3 on Koinos) from token id `from` to `to`
  function bestSwap(chain, from, to, x) {
    const pools = M.pools[chain], maxHops = chain === 'koinos' ? 3 : 2;
    const adj = new Map();
    for (const p of pools) for (const [s, t] of [[p.a, p.b], [p.b, p.a]]) { if (!adj.has(s)) adj.set(s, []); adj.get(s).push({ p, to: t }); }
    let best = null;
    const walk = (at, amt, hops, seen) => {
      if (at === to) { if (!best || amt > best.out) best = { out: amt, hops }; return; }
      if (hops.length >= maxHops) return;
      for (const e of adj.get(at) || []) {
        if (seen.has(e.to) || (KOINISH.has(e.to) && e.to !== to && e.to !== KOIN)) continue;
        const o = hopOut(e.p, at, amt);
        if (o > 0) walk(e.to, o, [...hops, { p: e.p, from: at, to: e.to, in: amt, out: o }], new Set([...seen, e.to]));
      }
    };
    walk(from, x, [], new Set([from]));
    if (!best) return null;
    // on Koinos the swap is done on A Few Pools: 0.1% aggregator fee if no A Few Pools pool is used
    if (chain === 'koinos' && !best.hops.some(h => h.p.venue === 'A Few Pools')) {
      const net = bestSwapNoFee(chain, from, to, x * (1 - AGG_FEE), maxHops);
      if (net) return { ...net, aggFee: x * AGG_FEE };
    }
    return best;
  }
  function bestSwapNoFee(chain, from, to, x, maxHops) {
    const pools = M.pools[chain]; let best = null;
    const adj = new Map();
    for (const p of pools) for (const [s, t] of [[p.a, p.b], [p.b, p.a]]) { if (!adj.has(s)) adj.set(s, []); adj.get(s).push({ p, to: t }); }
    const walk = (at, amt, hops, seen) => {
      if (at === to) { if (!best || amt > best.out) best = { out: amt, hops }; return; }
      if (hops.length >= maxHops) return;
      for (const e of adj.get(at) || []) { if (seen.has(e.to) || (KOINISH.has(e.to) && e.to !== to && e.to !== KOIN)) continue; const o = hopOut(e.p, at, amt); if (o > 0) walk(e.to, o, [...hops, { p: e.p, from: at, to: e.to, in: amt, out: o }], new Set([...seen, e.to])); }
    };
    walk(from, x, [], new Set([from]));
    return best;
  }

  // ---------- routes across chains ----------
  // a route is a list of steps: {kind:'swap', chain, from, to} or {kind:'bridge', from, to}; evaluated for an input amount
  function candidateRoutes(startKey, endKey) {
    const s = A[startKey], t = A[endKey], routes = [];
    const swapStep = (from, to) => (from.key === to.key ? [] : [{ kind: 'swap', chain: from.chain, from: from.key, to: to.key }]);
    const onChain = c => ASSETS.filter(a => a.chain === c);
    if (s.chain === t.chain) routes.push(swapStep(s, t));
    // one bridge
    for (const b of onChain(s.chain)) {
      const tw = A[b.twin]; if (tw.chain !== t.chain) continue;
      routes.push([...swapStep(s, b), { kind: 'bridge', from: b.key, to: tw.key }, ...swapStep(tw, t)]);
    }
    // (no out-and-back routes with two bridges: slow, and they only pay by trading price gaps along the way)
    return routes.filter(r => r.length);
  }

  function runRoute(steps, amountIn) {
    let x = amountIn, gasUnits = 0, ethTx = 0, koinosTx = 0, minutes = 0;
    const done = [];
    for (const st of steps) {
      if (st.kind === 'swap') {
        const r = bestSwap(st.chain, A[st.from].id, A[st.to].id, x);
        if (!r || !(r.out > 0)) return null;
        if (st.chain === 'ethereum') { gasUnits += (A[st.from].sym === 'ETH' ? 0 : GAS.approve) + GAS.swap; ethTx += A[st.from].sym === 'ETH' ? 1 : 2; }
        else koinosTx += 1;
        done.push({ ...st, in: x, out: r.out, hops: r.hops, aggFee: r.aggFee });
        x = r.out;
      } else {
        const fromEth = A[st.from].chain === 'ethereum';
        if (fromEth) { gasUnits += (A[st.from].sym === 'ETH' ? 0 : GAS.approve) + GAS.bridgeDeposit; ethTx += A[st.from].sym === 'ETH' ? 1 : 2; koinosTx += 1; minutes += 15; }
        else { gasUnits += GAS.redeem; ethTx += 1; koinosTx += 1; minutes += 3; }
        done.push({ ...st, in: x, out: x });
      }
    }
    const costUsd = gasUnits * M.gasGwei * 1e-9 * M.ethUsd;
    return { steps: done, out: x, costUsd, gasUnits, ethTx, koinosTx, minutes };
  }

  // ---------- plain-language steps ----------
  const venueWords = h => (h.p.venue === 'Uniswap' ? `Uniswap ${esc(h.p.name || '')}` : `${h.p.venue} ${esc(h.p.sa || '')}/${esc(h.p.sb || '')} pool${h.p.venue === 'A Few Pools' ? ` (${fmt(h.p.fee * 100)}% fee)` : ''}`);
  const symOfId = (chain, id) => { const a = ASSETS.find(x => x.chain === chain && x.id === id); if (a) return a.sym; const p = M.pools[chain].find(q => q.a === id || q.b === id); return p ? (p.a === id ? p.sa : p.sb) || id.slice(0, 6) : id.slice(0, 6); };
  function stepWords(st, i, gasUsd) {
    const f = A[st.from], t = A[st.to];
    if (st.kind === 'swap') {
      const via = st.hops.length > 1 ? ` (through ${st.hops.map(h => symOfId(st.chain, h.to)).slice(0, -1).join(' and ')})` : '';
      const pools = st.hops.map(venueWords).join(', then ');
      if (st.chain === 'koinos') {
        return `<b>Swap on Koinos.</b> On the <a href="./">Pools page</a>, swap <b>${fmt(st.in)} ${f.sym}</b> for about <b>${fmt(st.out)} ${t.sym}</b>${via}. Best pools right now: ${pools}.${st.aggFee ? ` Includes the 0.1% A Few Pools aggregator fee (${fmt(st.aggFee)} ${f.sym}) because the best route here doesn't use an A Few Pools pool.` : ''} Network cost: free (uses mana from your KOIN).`;
      }
      return `<b>Swap on Ethereum.</b> On <a href="https://app.uniswap.org" target="_blank" rel="noopener">Uniswap</a>, swap <b>${fmt(st.in)} ${f.sym}</b> for about <b>${fmt(st.out)} ${t.sym}</b>${via}. Best pools right now: ${pools}. Uniswap shows the exact amount; check that its route uses the same pools.${t.sym === 'vKOIN' || f.sym === 'vKOIN' ? ` Use vKOIN's real address only: <code>${E.vKOIN}</code>.` : ''} Network cost about ${usd(gasUsd.swap(f))}.`;
    }
    const fromEth = f.chain === 'ethereum';
    return `<b>Bridge to ${CHAIN[t.chain]}.</b> On <a href="https://vortexbridge.io" target="_blank" rel="noopener">vortexbridge.io</a>, connect ${fromEth ? 'MetaMask (Ethereum) and Kondor (Koinos)' : 'Kondor (Koinos) and MetaMask (Ethereum)'}, and bridge <b>${fmt(st.in)} ${f.sym}</b> from ${CHAIN[f.chain]} to ${CHAIN[t.chain]}. You receive the same amount as <b>${t.sym}</b> (Vortex charges no bridge fee). `
      + (fromEth ? `Sending costs about ${usd(gasUsd.bridgeIn(f))} on Ethereum. After about 15 minutes the bridge signs it; then press <b>Redeem</b> to claim on Koinos (free, uses a little mana).`
        : `Sending from Koinos is free. After about 3 minutes the bridge signs it; then press <b>Redeem</b> to claim on Ethereum (about ${usd(gasUsd.redeem)} network cost, paid in ETH).`);
  }

  // ---------- page: Buy or Sell a bridgeable token (KOIN, ETH, USDT, USDC), how much, and which network ----------
  function solveForOutput(steps, target, startKey) {
    // smallest input whose result (after Ethereum costs, in end-token terms) reaches the target
    const endKey = steps.length ? steps[steps.length - 1].to : startKey;
    const net = x => { const r = runRoute(steps, x); return r ? r.out - r.costUsd / (M.price[endKey] || Infinity) : -Infinity; };
    let hi = target * (M.price[endKey] || 1) / (M.price[startKey] || 1) * 1.2 + 1e-9, n = 0;
    while (net(hi) < target && n++ < 40) hi *= 2;
    if (net(hi) < target) return null;
    let lo = 0;
    for (let i = 0; i < 60; i++) { const mid = (lo + hi) / 2; if (net(mid) >= target) hi = mid; else lo = mid; }
    return hi;
  }
  // the best way from `from` to `to` (most out for an input, or least in for an output)
  function bestRoute(from, to, amount, mode) {
    let best = null;
    for (const steps of candidateRoutes(from, to)) {
      const input = mode === 'have' ? amount : solveForOutput(steps, amount, from);
      if (!(input > 0)) continue;
      const r = runRoute(steps, input); if (!r) continue;
      const usdIn = input * (M.price[from] || 0) + r.costUsd, usdOut = r.out * (M.price[to] || 0) - r.costUsd;
      const cand = { steps, input, ...r, usdIn, usdOut, from, to };
      if (!best || (mode === 'have' ? cand.usdOut > best.usdOut : cand.usdIn < best.usdIn)) best = cand;
    }
    return best;
  }

  // ---------- on-chain check of the Koinos pools a route uses ----------
  // The KoinDX list can lag a few blocks. Before we call anything "best", the reserves of every KoinDX pool the
  // leading routes use are read straight from the chain (A Few Pools pools are already read from the chain).
  let KPROV = null;
  const pbDec = buf => { const o = {}; let i = 0; const vr = () => { let r = 0n, sh = 0n, b; do { b = buf[i++]; r |= BigInt(b & 127) << sh; sh += 7n; } while (b & 128); return r; };
    while (i < buf.length) { const k = Number(vr()), f = k >> 3, t = k & 7; if (t === 0) o[f] = vr(); else if (t === 2) { const l = Number(vr()); o[f] = buf.slice(i, i + l); i += l; } else break; } return o; };
  const b64d = x => Uint8Array.from(atob(String(x || '').replace(/-/g, '+').replace(/_/g, '/')), c => c.charCodeAt(0));
  async function verifyKoinos(routes) {
    const pools = new Set();
    for (const r of routes) for (const st of (r && r.steps) || []) if (st.kind === 'swap' && st.chain === 'koinos') for (const h of st.hops || []) if (h.p.venue === 'KoinDX' && h.p.id && !h.p.live) pools.add(h.p);
    if (!pools.size) return 0;
    KPROV = KPROV || new Provider([CFG.rpc || 'https://api.koinos.io', 'https://api.koinosblocks.com']);
    let n = 0;
    for (const p of pools) {
      try {
        const d = pbDec(b64d((await KPROV.call('chain.read_contract', { contract_id: p.id, entry_point: 0x6d0c5abf, args: '' })).result));
        const r0 = Number(d[2] || 0n) / 10 ** p.d0, r1 = Number(d[3] || 0n) / 10 ** p.d1;
        if (r0 > 0 && r1 > 0) { p.ra = r0; p.rb = r1; p.live = true; n++; }
      } catch (e) { /* keep the listed reserves */ }
    }
    return n;
  }

  // ---------- exact Ethereum quotes ----------
  // Ethereum steps that buy or sell vKOIN are re-priced with Uniswap's own on-chain quoters (the same ones the
  // Ethereum swap tab uses, fee included), because pool totals can hide one-sided liquidity.
  const ethSym = k => A[k].sym; // ETH, USDT, USDC, vKOIN
  const ETHDEC = { ETH: 18, USDT: 6, USDC: 6, vKOIN: 8 };
  async function exactEth(fromKey, toKey, x) {
    const f = ethSym(fromKey), t = ethSym(toKey);
    if (!window.EthSwap) return null;
    const raw = BigInt(Math.floor(x * 10 ** ETHDEC[f]));
    if (raw <= 0n) return null;
    if (f !== 'vKOIN' && t !== 'vKOIN') {
      // ETH, USDT, USDC: Uniswap's quoter on the deep v3 pool (fee and price impact included)
      if (!window.EthSwap.quoteLeg) return null;
      try { return Number(await window.EthSwap.quoteLeg({ v: 3, path: [f, t] }, raw)) / 10 ** ETHDEC[t]; } catch (e) { return null; }
    }
    // vKOIN on our own Ethereum tab: exactly what that tab will do (its best single route, 0.1% fee included)
    if (OUR_ETH) {
      const key0 = 'our:' + f + '>' + t + ':' + raw;
      if (QCACHE.has(key0)) return QCACHE.get(key0);
      const q = await window.EthSwap.bestQuote(f, t, raw); const v = q ? Number(q.out) / 10 ** ETHDEC[t] : 0;
      QCACHE.set(key0, v); return v;
    }
    // vKOIN: quote every Uniswap route for it, then try splitting the amount between the best two (Uniswap's own
    // app splits large orders the same way). These steps are done on app.uniswap.org, so no A Few Pools fee here.
    const key = f + '>' + t + ':' + raw;
    if (QCACHE.has(key)) return QCACHE.get(key);
    const ES = window.EthSwap;
    const quote = async (r, a) => { if (a <= 0n) return 0n; let v = a; for (const l of r) v = await ES.quoteLeg(l, v); return v; };
    const full = (await Promise.all(ES.routes(f, t).map(async r => { try { return { r, out: await quote(r, raw) }; } catch (e) { return null; } })))
      .filter(z => z && z.out > 0n).sort((a, b) => (b.out > a.out ? 1 : -1));
    let best = full.length ? full[0].out : 0n;
    if (full.length > 1) {
      for (const pc of [25n, 50n, 75n]) {
        try { const a = raw * pc / 100n; const v = (await quote(full[0].r, raw - a)) + (await quote(full[1].r, a)); if (v > best) best = v; } catch (e) {}
      }
    }
    const res = Number(best) / 10 ** ETHDEC[t];
    QCACHE.set(key, res);
    return res;
  }
  const QCACHE = new Map();
  // our Ethereum swap tab is used once it's public (or when testing with ?eth=1)
  const OUR_ETH = !!(CFG.ethPublic || new URLSearchParams(location.search).get('eth') === '1') && !!CFG.ethFeeTo;
  async function exactRun(steps, amountIn) {
    let x = amountIn;
    for (const st of steps) {
      if (st.kind !== 'swap') continue;
      if (st.chain === 'ethereum') {
        const ex = await exactEth(st.from, st.to, x);
        if (ex === 0) return 0; // no liquidity that way
        if (ex != null) { x = ex; continue; }
      }
      const r = bestSwap(st.chain, A[st.from].id, A[st.to].id, x); if (!r) return 0; x = r.out;
    }
    return x;
  }
  const touchesEth = r => r.steps.some(s => s.kind === 'swap' && s.chain === 'ethereum');
  async function refine(r, mode, target) {
    if (!touchesEth(r) || !window.EthSwap) return r;
    try {
      let input = r.input, out = await exactRun(r.steps, input);
      if (mode === 'want') { for (let i = 0; i < 2 && out > 0; i++) { input = input * target / out; out = await exactRun(r.steps, input); } }
      if (!(out > 0)) return null;
      const scale = out / r.out;
      const steps = r.steps.map(s => ({ ...s, out: s.out * scale, in: s === r.steps[0] ? input : s.in * scale }));
      // keep the step amounts consistent from start to end
      let x = input; for (const s of steps) { s.in = x; if (s.kind === 'bridge') s.out = x; x = s.out; }
      return { ...r, steps, input, out, usdIn: input * (M.price[r.from] || 0) + r.costUsd, usdOut: out * (M.price[r.to] || 0) - r.costUsd };
    } catch (e) { return r; }
  }

  // ---------- page ----------
  // You say: which token (KOIN, ETH, USDT or USDC), buy or sell, how much, and which network you're on. Results stay on your network (instant, no
  // bridge) unless you tick "also check the other network". Each result is a card with one Swap button.
  let SIDE = 'cash', NET = 'koinos', OTHER = false, LAST = [], TOK = 'KOIN', RETRY = null;
  // the four tokens Vortex bridges: [its Koinos asset, its Ethereum asset], and a starting amount
  const FAM = { KOIN: ['k:KOIN', 'e:vKOIN'], ETH: ['k:vETH', 'e:ETH'], USDT: ['k:vUSDT', 'e:USDT'], USDC: ['k:vUSDC', 'e:USDC'] };
  const START = { KOIN: '1000', ETH: '0.1', USDT: '100', USDC: '100' };
  const UNI = a => (a.sym === 'ETH' ? 'ETH' : a.id);

  function actionFor(st) {
    const f = A[st.from], t = A[st.to];
    if (st.kind === 'swap' && st.chain === 'koinos')
      return { label: 'Swap on A Few Pools', href: `./?from=${f.id}&to=${t.id}&amount=${+st.in.toFixed(8)}`, text: `Swap <span class="b">${fmt(st.in)} ${f.sym}</span> for about <span class="b">${fmt(st.out)} ${t.sym}</span> on Koinos` };
    // vKOIN swaps run on our own Ethereum tab (Pools page), which charges the 0.1% aggregator fee; the amounts
    // here are quoted for exactly that. ETH/USDT/USDC among themselves stay on Uniswap.
    if (st.kind === 'swap' && OUR_ETH && (f.sym === 'vKOIN' || t.sym === 'vKOIN'))
      return { label: 'Swap on A Few Pools', href: `./?net=ethereum${CFG.ethPublic ? '' : '&eth=1'}&efrom=${f.sym}&eto=${t.sym}&eamt=${+st.in.toFixed(f.sym === 'ETH' ? 6 : 4)}`,
        text: `Swap <span class="b">${fmt(st.in)} ${f.sym}</span> for about <span class="b">${fmt(st.out)} ${t.sym}</span> on Ethereum (MetaMask, on the Pools page)` };
    if (st.kind === 'swap')
      return { label: 'Swap on Uniswap', href: `https://app.uniswap.org/swap?chain=mainnet&inputCurrency=${UNI(f)}&outputCurrency=${UNI(t)}&value=${+st.in.toFixed(6)}&field=input`, ext: true,
        text: `Swap <span class="b">${fmt(st.in)} ${f.sym}</span> for about <span class="b">${fmt(st.out)} ${t.sym}</span> on Ethereum (MetaMask)` };
    const fromEth = f.chain === 'ethereum';
    return { label: 'Open Vortex bridge', href: 'https://vortexbridge.io/bridge', ext: true,
      text: `Bridge <span class="b">${fmt(st.in)} ${f.sym}</span> to ${CHAIN[t.chain]} (arrives as ${t.sym}). Wait about ${fromEth ? 15 : 3} minutes, then press <span class="b">Redeem</span> on Vortex${fromEth ? ' (free on Koinos)' : ' (small ETH fee)'}` };
  }

  async function plan() {
    const amt = +String($('rAmt').value).replace(/,/g, '');
    const out = $('rOut');
    if (!(amt > 0)) { out.innerHTML = `<p class="mute">Enter how much ${esc(A[FAM[TOK][NET === 'koinos' ? 0 : 1]].sym)}.</p>`; return; }
    out.innerHTML = '<p class="mute">Finding the best price…</p>';
    try { if (!M || Date.now() - M.at > 60e3) await loadMarkets(); }
    catch (e) { if (!M) { out.innerHTML = `<p class="warn">Couldn't load prices right now (${esc(e.message)}). Trying again in 20 seconds…</p>`; clearTimeout(RETRY); RETRY = setTimeout(go, 20e3); return; } }
    if (SIDE === 'cash') return planCash(amt, out);
    const koinKey = FAM[TOK][NET === 'koinos' ? 0 : 1], K = A[koinKey];
    const others = ASSETS.map(a => a.key).filter(k => !FAM[TOK].includes(k) && (A[k].chain === NET || OTHER));
    const compute = () => others.map(p => (SIDE === 'buy' ? bestRoute(p, koinKey, amt, 'want') : bestRoute(koinKey, p, amt, 'have'))).filter(Boolean);
    let res = compute();
    out.innerHTML = '<p class="mute">Checking the pools on-chain…</p>';
    if (await verifyKoinos(res)) res = compute();
    // exact Uniswap prices for any Ethereum vKOIN step
    for (let i = 0; i < res.length; i++) res[i] = await refine(res[i], SIDE === 'buy' ? 'want' : 'have', amt);
    for (let i = res.length - 1; i >= 0; i--) if (!res[i]) res.splice(i, 1);
    const down = M.ethDown ? '<p class="status small">Ethereum prices are unavailable right now, so only Koinos routes are shown. They come back on their own.</p>' : '';
    if (!res.length) { out.innerHTML = (M.ethDown && (NET === 'ethereum' || OTHER) ? down : '<p class="mute">No route right now. Try a smaller amount.</p>'); return; }
    const val = r => (SIDE === 'buy' ? -r.usdIn : r.usdOut);
    res.sort((x, y) => val(y) - val(x));
    LAST = res;
    const best = res[0];
    const card = (r, i) => {
      const tok = A[SIDE === 'buy' ? r.from : r.to];
      const big = SIDE === 'buy' ? `Pay ${fmt(r.input)} ${tok.sym}` : `Get ${fmt(r.out)} ${tok.sym}`;
      const bridges = r.steps.filter(s => s.kind === 'bridge').length;
      const sub = [`≈ ${usd(SIDE === 'buy' ? r.usdIn : r.usdOut)}${r.costUsd > 0.005 ? ' incl. network costs' : ''}`, bridges ? `${r.steps.length} steps · about ${r.minutes + 2} min` : 'one step · instant', tok.chain !== NET ? `${tok.sym} is on ${CHAIN[tok.chain]}` : ''].filter(Boolean).join(' · ');
      const gap = Math.abs(val(r) - val(best));
      const diff = i === 0 ? '' : `<span class="tag">${gap < 0.01 ? 'about the same' : usd(gap) + (SIDE === 'buy' ? ' more' : ' less')}</span>`;
      return `<div class="rcard ${i === 0 ? 'best' : ''}"><div class="rmain"><div class="rbig">${big}${i === 0 ? ' <span class="tag best">Best price</span>' : ' ' + diff}</div><div class="rsub">${sub}</div></div>
        <button type="button" class="rswap" data-i="${i}">${bridges ? 'Start' : 'Swap'}</button></div>`;
    };
    const hint = !OTHER ? `<p class="status">Only ${CHAIN[NET]} is shown (instant, no bridging). <button type="button" class="linkish" id="rMore">Also check ${CHAIN[NET === 'koinos' ? 'ethereum' : 'koinos']}</button> — sometimes cheaper, but it needs the Vortex bridge (about 15 minutes).</p>` : '';
    out.innerHTML = `<p class="rhead">To ${SIDE === 'buy' ? 'get' : 'sell'} <b>${fmt(amt)} ${K.sym}</b> on ${CHAIN[NET]}, ${SIDE === 'buy' ? 'this costs you the least' : 'this gets you the most'}:</p>
      ${card(best, 0)}${alts(res.slice(1, OTHER ? 6 : 3).map((r, i) => card(r, i + 1)))}${hint}<div id="rRun"></div>
      ${down}<p class="status small">${COUNTED} Checked ${new Date().toLocaleTimeString()}.</p>`;
    for (const b of out.querySelectorAll('.rswap')) b.onclick = () => run(LAST[+b.dataset.i]);
    if (best.steps.length > 1) run(best, true);
    const more = $('rMore'); if (more) more.onclick = () => { OTHER = true; $('rOther').checked = true; go(); };
  }

  // ---------- "I have cash": dollars on an exchange (Coinbase, Robinhood...), nothing bought yet ----------
  // Try each coin you can buy there and send to an Ethereum wallet (ETH, USDC, USDT), follow the best route from it
  // to the token you want, and rank by how much of that token you end with. Ethereum network costs are paid from the
  // same dollars (you keep a little ETH for them), so the comparison is fair.
  const CASH_START = ['e:ETH', 'e:USDC', 'e:USDT'];
  const COUNTED = 'Counted: every pool fee, price impact (slippage) for your amount, the 0.1% A Few Pools fee where it applies, and Ethereum network costs. Koinos pools are re-read on-chain and Ethereum amounts come from Uniswap\'s own quoter.';
  const SEND_GAS = { ETH: 21000, USDC: 65000, USDT: 65000 };
  // what each asset is worth at market, to compare "value for your dollar" across tokens. vUSDT/vUSDC/vETH/vKOIN
  // bridge 1:1 to USDT/USDC/ETH/KOIN, so each is valued as its twin.
  const refUsd = k => { const sym = A[k].sym.replace(/^v(?=(USDT|USDC|ETH|KOIN)$)/, ''); return sym === 'KOIN' ? M.price['k:KOIN'] : sym === 'ETH' ? M.ethUsd : (M.price['e:' + sym] || 1); };
  const baseSym = k => A[k].sym.replace(/^v(?=(USDT|USDC|ETH)$)/, '');
  async function cashRoutes(amt, target) {
    const gasUsd = units => units * M.gasGwei * 1e-9 * M.ethUsd;
    const list = [];
    for (const st of CASH_START) {
      const sendUsd = gasUsd(SEND_GAS[A[st].sym]); // what withdrawing it to your wallet roughly costs on Ethereum
      if (st === target) { const got = (amt - sendUsd) / M.price[st]; if (got > 0) list.push({ start: st, steps: [], input: got, out: got, costUsd: 0, minutes: 0, sendUsd }); continue; }
      // first pass for the network costs, second pass with those dollars set aside
      let r = bestRoute(st, target, (amt - sendUsd) / M.price[st], 'have'); if (!r) continue;
      const spend = (amt - sendUsd - r.costUsd) / M.price[st]; if (!(spend > 0)) continue;
      r = bestRoute(st, target, spend, 'have'); if (r) list.push({ ...r, start: st, sendUsd, spend });
    }
    return list.sort((x, y) => y.out - x.out);
  }
  async function exactCash(list, n) {
    const done = [];
    for (const r of list.slice(0, n)) {
      if (!r.steps.length) { done.push(r); continue; }
      const x = await refine(r, 'have', r.spend); if (x && x.out > 0) done.push({ ...x, start: r.start, sendUsd: r.sendUsd });
    }
    return done.sort((x, y) => y.out - x.out);
  }
  async function planCash(amt, out) {
    if (!M.em || M.ethDown) { out.innerHTML = '<p class="warn">Ethereum prices are unavailable right now, and every route from an exchange starts on Ethereum. Trying again shortly.</p>'; clearTimeout(RETRY); RETRY = setTimeout(go, 20e3); return; }
    const target = FAM[TOK][NET === 'koinos' ? 0 : 1], T0 = A[target];
    // every token, both networks: best way to each
    out.innerHTML = '<p class="mute">Comparing every token on both networks…</p>';
    let all = {}; for (const a of ASSETS) all[a.key] = await cashRoutes(amt, a.key);
    out.innerHTML = '<p class="mute">Checking the pools on-chain…</p>';
    if (await verifyKoinos(Object.values(all).flat())) for (const a of ASSETS) all[a.key] = await cashRoutes(amt, a.key);
    out.innerHTML = '<p class="mute">Getting exact Uniswap quotes…</p>';
    const top = {};
    for (const a of ASSETS) { const ex = await exactCash(all[a.key], a.key === target ? 3 : 1); if (ex.length) top[a.key] = ex; }
    const rows = Object.entries(top).map(([k, l]) => ({ k, r: l[0], worth: l[0].out * refUsd(k) })).sort((x, y) => y.worth - x.worth);
    if (!rows.length) { out.innerHTML = '<p class="mute">No route right now. Try a larger amount (Ethereum network costs can eat a small one).</p>'; return; }
    const words = r => {
      const bits = [`buy ${A[r.start].sym}`, 'send to MetaMask'];
      for (const x of r.steps) bits.push(x.kind === 'bridge' ? `bridge to ${CHAIN[A[x.to].chain]}` : `swap to ${A[x.to].sym} (${x.chain === 'koinos' ? 'A Few Pools' : 'Uniswap'})`);
      return bits.join(' → ');
    };
    const pct = w => (w / amt * 100);
    const table = `<div class="cmpWrap"><table class="cmp"><thead><tr><th>You end with</th><th>Network</th><th>Worth at market</th><th title="Market value you end with for each $1 you start with">Per $1</th><th>Path</th></tr></thead><tbody>
      ${rows.map((x, i) => `<tr class="${x.k === target ? 'sel' : ''}" data-k="${x.k}"><td><b>${fmt(x.r.out)} ${esc(A[x.k].sym)}</b>${i === 0 ? ' <span class="tag best">Best value</span>' : ''}</td><td>${CHAIN[A[x.k].chain]}</td><td>${usd(x.worth)}</td>
        <td class="${pct(x.worth) >= 100 ? 'up' : ''}">$${(x.worth / amt).toFixed(3)}</td><td class="path">${words(x.r)}</td></tr>`).join('')}</tbody></table></div>`;
    const res = top[target] || [];
    LAST = res;
    const best = res[0];
    const card = (r, i) => {
      const costs = r.sendUsd + (r.costUsd || 0), gap = best.out - r.out;
      const tag = i === 0 ? ' <span class="tag best">Most ' + esc(T0.sym) + '</span>' : ` <span class="tag">${gap / best.out < 0.0005 ? 'about the same' : fmt(gap) + ' ' + esc(T0.sym) + ' less'}</span>`;
      const sub = [words(r), `network costs about ${usd(costs)}`, r.minutes ? `about ${r.minutes + 5} min after the exchange sends` : 'arrives when the exchange sends'].join(' · ');
      return `<div class="rcard ${i === 0 ? 'best' : ''}"><div class="rmain"><div class="rbig">Get ${fmt(r.out)} ${esc(T0.sym)}${tag}</div><div class="rsub">${sub}</div></div>
        <button type="button" class="rswap" data-i="${i}">Start</button></div>`;
    };
    const mine = rows.find(x => x.k === target), top1 = rows[0];
    const lost = mine ? 1 - mine.worth / amt : 0;
    const insight = mine ? `<div class="insight">${lost > 0.02
        ? `Heads up: turning cash into <b>${esc(T0.sym)}</b> on ${CHAIN[T0.chain]} loses about <b>${(lost * 100).toFixed(1)}%</b> of its market value right now (thin markets on the way). ${top1.k !== target ? `Your dollars hold their value best as <b>${esc(A[top1.k].sym)}</b> on ${CHAIN[A[top1.k].chain]}.` : ''} A smaller amount usually loses less.`
        : `Good value: you keep about <b>${((1 - lost) * 100).toFixed(1)}%</b> of your dollars' value as ${esc(T0.sym)}.`}</div>` : '';
    out.innerHTML = `<p class="rhead">To turn <b>${usd(amt)}</b> into the most <b>${esc(T0.sym)}</b> on ${CHAIN[T0.chain]}:</p>
      ${best ? card(best, 0) : '<p class="mute">No route to this one right now.</p>'}<div id="rRun"></div>${insight}
      ${best && res.length > 1 ? alts(res.slice(1).map((r, i) => card(r, i + 1))) : ''}
      <details class="more"><summary>Compare all 8: what ${usd(amt)} becomes in each token</summary>${table}
      <p class="status small">"Worth at market" values each token at its market price (KOIN ${usd(M.price['k:KOIN'])}, ETH ${usd(M.ethUsd)}, USDT and USDC $1; vUSDT, vUSDC, vETH and vKOIN bridge 1:1 to their twins). Under $1.000 per $1 means value is lost on the way. Click a row to plan that one.</p></details>
      <p class="status small">${COUNTED} Not counted: your exchange's own trading and withdrawal fees (check them; they're usually the same whichever coin you buy). Your exchange must let you withdraw that coin on the <b>Ethereum</b> network. Checked ${new Date().toLocaleTimeString()}.</p>`;
    for (const b of out.querySelectorAll('.rswap')) b.onclick = () => run(LAST[+b.dataset.i]);
    for (const tr of out.querySelectorAll('tr[data-k]')) tr.onclick = () => {
      const k = tr.dataset.k; TOK = Object.keys(FAM).find(t => FAM[t].includes(k)); NET = A[k].chain;
      for (const b of document.querySelectorAll('#rNet button')) b.classList.toggle('on', b.dataset.v === NET);
      paintTok(); go();
    };
    if (best) run(best, true);
  }
  const cashFirst = r => ({ text: `On Coinbase, Robinhood or your exchange, buy <span class="b">${usd(r.input * M.price[r.start])} of ${A[r.start].sym}</span>${r.costUsd > 0.005 ? ` plus about ${usd(r.costUsd)} of ETH for network costs` : ''}, and <span class="b">withdraw</span> it to your MetaMask address on the <span class="b">Ethereum</span> network` });

  // the other ways, folded away: the top card is the answer
  const alts = cards => (cards.length ? `<details class="alts"><summary>${cards.length} other way${cards.length > 1 ? 's' : ''} (all give you less)</summary>${cards.join('')}</details>` : '');

  // the steps of a route as a checklist; one step: straight to the swap. quiet: show it without jumping to it
  function run(r, quiet) {
    const acts = [...(r.start ? [cashFirst(r)] : []), ...r.steps.map(actionFor)];
    if (acts.length === 1 && acts[0].href && !quiet) { const a = acts[0]; if (a.ext) window.open(a.href, '_blank', 'noopener'); else location.href = a.href; return; }
    const key = 'afp-route:' + JSON.stringify([r.start || '', ...r.steps.map(s => [s.kind, s.from, s.to])]);
    let done = []; try { done = JSON.parse(localStorage.getItem(key) || '[]'); } catch (e) {}
    const paint = () => {
      const next = acts.findIndex((_, i) => !done[i]);
      $('rRun').innerHTML = `<div class="rrun"><div class="rrunHead">Do it in ${acts.length} step${acts.length > 1 ? 's' : ''} <span class="mute">(${done.filter(Boolean).length} done)</span><button type="button" class="linkish" id="rRunClose">Close</button></div>
        <ol>${acts.map((a, i) => `<li class="${done[i] ? 'done' : i === next ? 'now' : ''}"><div>${a.text}.</div>
          <div class="ract">${a.href ? `<a class="btnS" href="${a.href}" ${a.ext ? 'target="_blank" rel="noopener"' : 'target="_blank"'}>${a.label}</a>` : ''}
          <label><input type="checkbox" data-k="${i}" ${done[i] ? 'checked' : ''}> Done</label></div></li>`).join('')}</ol>
        ${next < 0 ? '<p class="okMsg">All done.</p>' : '<p class="status small">Each button opens the right page with the trade filled in where it can. Tick Done as you go; this page remembers.</p>'}</div>`;
      for (const c of $('rRun').querySelectorAll('input[data-k]')) c.onchange = () => { done[+c.dataset.k] = c.checked; try { localStorage.setItem(key, JSON.stringify(done)); } catch (e) {} paint(); };
      $('rRunClose').onclick = () => { $('rRun').innerHTML = ''; };
    };
    paint();
    if (!quiet) $('rRun').scrollIntoView({ behavior: 'smooth', block: 'start' });
  }

  function paintTok() {
    for (const b of document.querySelectorAll('#rTok button')) b.classList.toggle('on', b.dataset.v === TOK);
    const sym = A[FAM[TOK][NET === 'koinos' ? 0 : 1]].sym;
    const cash = SIDE === 'cash';
    $('rUnit').textContent = cash ? 'USD' : sym; $('rAmt').setAttribute('aria-label', cash ? 'How many dollars' : 'How much ' + sym);
    $('qTokLbl').textContent = SIDE === 'sell' ? 'What are you selling?' : 'What do you want to end up with?';
    $('rNetLbl').textContent = SIDE === 'sell' ? 'Which network is it on now?' : cash ? 'On which network?' : 'Which network are your coins on?';
    $('qAmtLbl').textContent = cash ? 'How many dollars?' : SIDE === 'buy' ? `How much ${sym} do you want?` : `How much ${sym} are you selling?`;
    $('rOtherBox').style.display = cash ? 'none' : '';
  }
  const go = () => plan().catch(e => { $('rOut').innerHTML = `<p class="warn">${esc(e.message || e)}</p>`; });
  document.addEventListener('DOMContentLoaded', () => {
    const seg = (id, val) => { for (const b of document.querySelectorAll(`#${id} button`)) b.classList.toggle('on', b.dataset.v === val); };
    for (const b of document.querySelectorAll('#rSide button')) b.onclick = () => {
      const was = SIDE; SIDE = b.dataset.v; seg('rSide', SIDE);
      if ((was === 'cash') !== (SIDE === 'cash')) $('rAmt').value = SIDE === 'cash' ? '500' : START[TOK];
      paintTok(); go();
    };
    for (const b of document.querySelectorAll('#rNet button')) b.onclick = () => { NET = b.dataset.v; seg('rNet', NET); paintTok(); go(); };
    for (const b of document.querySelectorAll('#rTok button')) b.onclick = () => { if (TOK === b.dataset.v) return; TOK = b.dataset.v; if (SIDE !== 'cash') $('rAmt').value = START[TOK]; paintTok(); go(); };
    $('rOther').onchange = () => { OTHER = $('rOther').checked; go(); };
    let t = null;
    $('rAmt').addEventListener('input', () => { clearTimeout(t); t = setTimeout(go, 600); });
    const q = new URLSearchParams(location.search);
    if (q.get('side') === 'sell' || q.get('side') === 'buy') { SIDE = q.get('side'); $('rAmt').value = START[TOK]; }
    if (q.get('side') === 'cash') { SIDE = 'cash'; $('rAmt').value = '500'; }
    if (q.get('on') === 'ethereum') NET = 'ethereum';
    if (FAM[(q.get('token') || '').toUpperCase()]) { TOK = q.get('token').toUpperCase(); if (SIDE !== 'cash') $('rAmt').value = START[TOK]; }
    if (+q.get('amount') > 0) $('rAmt').value = q.get('amount');
    if (+q.get('koin') > 0) $('rAmt').value = q.get('koin');
    seg('rSide', SIDE); seg('rNet', NET); paintTok();
    go();
  });
})();
