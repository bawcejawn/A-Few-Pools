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
  const AGG_FEE = 0.001; // the A Few Pools aggregator fee, when a Koinos swap doesn't use an A Few Pools pool

  const esc = s => String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const fmt = (x, max) => {
    if (!isFinite(x)) return '—';
    const d = max ?? (x >= 1000 ? 0 : x >= 1 ? 2 : x >= 0.01 ? 4 : 8);
    return x.toLocaleString(undefined, { maximumFractionDigits: d, minimumFractionDigits: 0 });
  };
  const usd = x => (x >= 1 ? '$' + x.toLocaleString(undefined, { maximumFractionDigits: 2, minimumFractionDigits: 2 }) : '$' + x.toPrecision(2));

  // ---------- markets ----------
  let M = null; // { pools: {koinos: [...], ethereum: [...]}, price: {assetKey: usd}, gasGwei, ethUsd, at }
  const getJson = async (u, opts) => { const r = await fetch(u, opts); if (!r.ok) throw new Error(u.split('/')[2] + ' ' + r.status); return r.json(); };

  async function koinosPools() {
    const out = [];
    const norm = id => (id === 'koin' ? KOIN : id);
    for (let pg = 1; pg < 12; pg++) {
      const j = await getJson(`https://api.koindx.com/v2/pairs?pageSize=100&page=${pg}`);
      for (const p of j.result || []) {
        const r0 = +p.reserve0, r1 = +p.reserve1;
        if (!(r0 > 0 && r1 > 0) || +p.reserveUSD < 20) continue;
        out.push({ venue: 'KoinDX', a: norm(p.token0.id), b: norm(p.token1.id), sa: p.token0.symbol, sb: p.token1.symbol, ra: r0, rb: r1, fee: 0.0025, usd: +p.reserveUSD });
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
    const [kp, em, g] = await Promise.all([koinosPools(), ethereumMarkets(), gasGwei()]);
    // USD prices on Koinos from the deepest KOIN/vUSDT pool (vUSDT counted at $1)
    const deepest = kp.filter(p => (p.a === KOIN && p.b === KT.vUSDT) || (p.b === KOIN && p.a === KT.vUSDT)).sort((x, y) => y.usd - x.usd)[0];
    const koinUsd = deepest ? (deepest.a === KOIN ? deepest.rb / deepest.ra : deepest.ra / deepest.rb) : em.price.vKOIN;
    const spot = (x, y) => { const p = kp.filter(q => (q.a === x && q.b === y) || (q.a === y && q.b === x)).sort((m, n) => n.usd - m.usd)[0]; return p ? (p.a === x ? p.rb / p.ra : p.ra / p.rb) : 0; };
    const price = {
      'k:KOIN': koinUsd, 'k:vUSDT': 1, 'k:vUSDC': spot(KT.vUSDC, KOIN) * koinUsd || 1, 'k:vETH': spot(KT.vETH, KOIN) * koinUsd || em.price.ETH,
      'e:vKOIN': em.price.vKOIN, 'e:ETH': em.price.ETH, 'e:USDT': em.price.USDT, 'e:USDC': em.price.USDC,
    };
    M = { pools: { koinos: kp, ethereum: em.pools }, price, gasGwei: g, ethUsd: em.price.ETH, at: Date.now() };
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
        if (seen.has(e.to)) continue;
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
      for (const e of adj.get(at) || []) { if (seen.has(e.to)) continue; const o = hopOut(e.p, at, amt); if (o > 0) walk(e.to, o, [...hops, { p: e.p, from: at, to: e.to, in: amt, out: o }], new Set([...seen, e.to])); }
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
    // two bridges (out and back), only when you start and end on the same chain
    if (s.chain === t.chain) {
      for (const b1 of onChain(s.chain)) for (const b2 of onChain(A[b1.twin].chain)) {
        const back = A[b2.twin];
        if (b1.twin === b2.key) continue; // straight there and back is pointless
        routes.push([...swapStep(s, b1), { kind: 'bridge', from: b1.key, to: b1.twin }, ...swapStep(A[b1.twin], b2), { kind: 'bridge', from: b2.key, to: back.key }, ...swapStep(back, t)]);
      }
    }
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
        return `<b>Swap on Koinos.</b> On the <a href="pools.html">Pools page</a>, swap <b>${fmt(st.in)} ${f.sym}</b> for about <b>${fmt(st.out)} ${t.sym}</b>${via}. Best pools right now: ${pools}.${st.aggFee ? ` Includes the 0.1% A Few Pools aggregator fee (${fmt(st.aggFee)} ${f.sym}) because the best route here doesn't use an A Few Pools pool.` : ''} Network cost: free (uses mana from your KOIN).`;
      }
      return `<b>Swap on Ethereum.</b> On <a href="https://app.uniswap.org" target="_blank" rel="noopener">Uniswap</a>, swap <b>${fmt(st.in)} ${f.sym}</b> for about <b>${fmt(st.out)} ${t.sym}</b>${via}. Best pools right now: ${pools}. Uniswap shows the exact amount; check that its route uses the same pools.${t.sym === 'vKOIN' || f.sym === 'vKOIN' ? ` Use vKOIN's real address only: <code>${E.vKOIN}</code>.` : ''} Network cost about ${usd(gasUsd.swap(f))}.`;
    }
    const fromEth = f.chain === 'ethereum';
    return `<b>Bridge to ${CHAIN[t.chain]}.</b> On <a href="https://vortexbridge.io" target="_blank" rel="noopener">vortexbridge.io</a>, connect ${fromEth ? 'MetaMask (Ethereum) and Kondor (Koinos)' : 'Kondor (Koinos) and MetaMask (Ethereum)'}, and bridge <b>${fmt(st.in)} ${f.sym}</b> from ${CHAIN[f.chain]} to ${CHAIN[t.chain]}. You receive the same amount as <b>${t.sym}</b> (Vortex charges no bridge fee). `
      + (fromEth ? `Sending costs about ${usd(gasUsd.bridgeIn(f))} on Ethereum. After about 15 minutes the bridge signs it; then press <b>Redeem</b> to claim on Koinos (free, uses a little mana).`
        : `Sending from Koinos is free. After about 3 minutes the bridge signs it; then press <b>Redeem</b> to claim on Ethereum (about ${usd(gasUsd.redeem)} network cost, paid in ETH).`);
  }

  // ---------- page ----------
  const opt = a => `<option value="${a.key}">${a.sym} on ${CHAIN[a.chain]}</option>`;
  function fillSelects() {
    const groups = c => `<optgroup label="${CHAIN[c]}">${ASSETS.filter(a => a.chain === c).map(opt).join('')}</optgroup>`;
    $('rFrom').innerHTML = groups('ethereum') + groups('koinos');
    $('rTo').innerHTML = groups('koinos') + groups('ethereum');
    $('rFrom').value = 'e:USDT'; $('rTo').value = 'k:KOIN';
  }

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

  async function plan() {
    const from = $('rFrom').value, to = $('rTo').value, mode = $('rMode').value, amt = +$('rAmt').value;
    const out = $('rOut');
    if (from === to) { out.innerHTML = '<p class="mute">Pick two different tokens.</p>'; return; }
    if (!(amt > 0)) { out.innerHTML = '<p class="mute">Enter an amount.</p>'; return; }
    out.innerHTML = '<p class="mute">Checking prices on Koinos and Ethereum…</p>';
    try { if (!M || Date.now() - M.at > 60e3) await loadMarkets(); }
    catch (e) { out.innerHTML = `<p class="warn">Couldn't load prices right now (${esc(e.message)}). Try again in a minute.</p>`; return; }
    const gasUsd = {
      swap: f => ((f.sym === 'ETH' ? 0 : GAS.approve) + GAS.swap) * M.gasGwei * 1e-9 * M.ethUsd,
      bridgeIn: f => ((f.sym === 'ETH' ? 0 : GAS.approve) + GAS.bridgeDeposit) * M.gasGwei * 1e-9 * M.ethUsd,
      redeem: GAS.redeem * M.gasGwei * 1e-9 * M.ethUsd,
    };
    const endPx = M.price[to] || 0, startPx = M.price[from] || 0;
    const res = [];
    for (const steps of candidateRoutes(from, to)) {
      const input = mode === 'have' ? amt : solveForOutput(steps, amt, from);
      if (!(input > 0)) continue;
      const r = runRoute(steps, input); if (!r) continue;
      const net = r.out - (endPx ? r.costUsd / endPx : 0);
      res.push({ steps, input, ...r, net, valueUsd: net * endPx });
    }
    if (!res.length) { out.innerHTML = '<p class="mute">No route found for that pair right now.</p>'; return; }
    // best = most out for the same input, or least input for the same output
    res.sort((x, y) => (mode === 'have' ? y.net - x.net : x.input - y.input));
    const best = res[0], T = A[to], F = A[from];
    const head = mode === 'have'
      ? `Best route: <b>${fmt(best.out)} ${T.sym}</b> on ${CHAIN[T.chain]} for ${fmt(amt)} ${F.sym}${best.costUsd > 0.005 ? `, after about ${usd(best.costUsd)} in Ethereum network costs` : ''}.`
      : `Cheapest route to <b>${fmt(amt)} ${T.sym}</b> on ${CHAIN[T.chain]}: about <b>${fmt(best.input)} ${F.sym}</b>${best.costUsd > 0.005 ? ` plus about ${usd(best.costUsd)} in Ethereum network costs` : ''}.`;
    const card = (r, i) => {
      const diff = mode === 'have' ? (best.net > 0 ? (r.net / best.net - 1) * 100 : 0) : (best.input > 0 ? (r.input / best.input - 1) * 100 : 0);
      const badge = i === 0 ? '<span class="tag best">Best</span>' : `<span class="tag">${mode === 'have' ? fmt(Math.abs(diff), 1) + '% less' : fmt(Math.abs(diff), 1) + '% more needed'}</span>`;
      const pathTxt = [F.sym + ' (' + CHAIN[F.chain] + ')', ...r.steps.map(s => s.kind === 'bridge' ? `bridge → ${A[s.to].sym} (${CHAIN[A[s.to].chain]})` : `swap → ${A[s.to].sym}`)].join('  ·  ');
      const time = r.minutes ? `about ${r.minutes + 2} min` : 'a few seconds';
      return `<details class="route" ${i === 0 ? 'open' : ''}><summary>${badge}<span class="rpath">${esc(pathTxt)}</span><span class="rget">${mode === 'have' ? `${fmt(r.out)} ${T.sym}` : `${fmt(r.input)} ${F.sym}`}</span></summary>
        <div class="rmeta">You end with about <b>${fmt(r.out)} ${T.sym}</b>${endPx ? ` (≈ ${usd(r.out * endPx)})` : ''} · Ethereum network costs ≈ ${usd(r.costUsd)} · ${r.ethTx} Ethereum and ${r.koinosTx} Koinos transaction${r.koinosTx === 1 ? '' : 's'} · ${time}</div>
        <ol>${r.steps.map((s, k) => `<li>${stepWords(s, k, gasUsd)}</li>`).join('')}</ol></details>`;
    };
    out.innerHTML = `<p class="rhead">${head}</p>${res.slice(0, 5).map(card).join('')}
      <p class="status">Prices as of ${new Date(M.at).toLocaleTimeString()}: Koinos from KoinDX and A Few Pools pools (exact for their current reserves); Ethereum from GeckoTerminal's Uniswap pool data (an estimate, since Uniswap pools concentrate liquidity; Uniswap shows the exact amount before you confirm). Ethereum gas ≈ ${fmt(M.gasGwei, 2)} gwei, ETH ≈ ${usd(M.ethUsd)}. Bigger amounts move prices more, so check each step's quote before you sign it. This page only reads prices: it never connects a wallet or moves anything.</p>`;
  }

  document.addEventListener('DOMContentLoaded', () => {
    fillSelects();
    const go = () => plan().catch(e => { $('rOut').innerHTML = `<p class="warn">${esc(e.message || e)}</p>`; });
    $('rGo').onclick = go;
    $('rSwap').onclick = () => { const a = $('rFrom').value; $('rFrom').value = $('rTo').value; $('rTo').value = a; go(); };
    $('rMode').onchange = () => { $('rAmtLabel').textContent = $('rMode').value === 'have' ? 'Amount you have' : 'Amount you want to end with'; go(); };
    for (const id of ['rFrom', 'rTo']) $(id).onchange = go;
    $('rAmt').addEventListener('keydown', e => { if (e.key === 'Enter') go(); });
    const q = new URLSearchParams(location.search);
    if (q.get('from') && A[q.get('from')]) $('rFrom').value = q.get('from');
    if (q.get('to') && A[q.get('to')]) $('rTo').value = q.get('to');
    if (q.get('want')) { $('rMode').value = 'want'; $('rAmt').value = q.get('want'); $('rAmtLabel').textContent = 'Amount you want to end with'; }
    go();
  });
})();
