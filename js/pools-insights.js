// Pools page extras: "Your positions" (what you hold in each pool and how it compares with just holding the
// tokens) and a price chart for each pool, both built from the chain.
(() => {
  const $ = id => document.getElementById(id);
  const A = () => window.AFP;
  const big = v => { try { return BigInt(v || 0); } catch (e) { return 0n; } };
  const ADDR = u8 => utils.encodeBase58(u8);

  async function history(address, maxPages = 6) {
    // newest first, up to maxPages * 500 entries
    const out = []; let seq = null;
    for (let p = 0; p < maxPages; p++) {
      const params = { address, limit: 500, ascending: false, irreversible: false };
      if (seq != null) params.seq_num = String(seq);
      const r = await A().provider.call('account_history.get_account_history', params);
      const vals = (r && r.values) || [];
      out.push(...vals);
      if (vals.length < 500) break;
      seq = Math.min(...vals.map(v => +v.seq_num)) - 1;
      if (seq < 0) break;
    }
    return out;
  }
  const events = (vals, name) => {
    const C = A().CONTRACT, out = [];
    for (const v of vals) for (const e of ((v.trx && v.trx.receipt && v.trx.receipt.events) || [])) if (e.source === C && e.name === name) out.push({ e, v });
    return out;
  };

  // ---------------- Your positions ----------------
  let posFor = null, flows = {};
  async function loadFlows(addr) {
    const f = {};
    for (const { e } of events(await history(addr), 'pool.liquidity_event')) {
      const d = A().pb(A().b64(e.data));
      const ta = ADDR(d[2]), tb = ADDR(d[3]), key = [ta, tb].join('/');
      const s = d[7] ? 1n : -1n;
      const x = f[key] = f[key] || { a: 0n, b: 0n, n: 0 };
      x.a += s * big(d[4]); x.b += s * big(d[5]); x.n++;
    }
    return f;
  }
  async function renderPositions() {
    const box = $('posBody'); if (!box) return;
    const addr = A().wallet;
    if (!addr) { box.innerHTML = '<tr><td colspan="6" class="empty">Connect a wallet to see your positions.</td></tr>'; $('posSum').textContent = ''; return; }
    if (posFor !== addr) { posFor = addr; flows = {}; box.innerHTML = '<tr><td colspan="6" class="empty">Loading your positions…</td></tr>'; try { flows = await loadFlows(addr); } catch (e) { console.warn('flows', e); } if (A().wallet !== addr) return; }
    const { T, fmt, fromRaw, usd, pxOf } = A();
    const mine = A().pools.filter(p => p.mine > 0n);
    if (!mine.length) { box.innerHTML = '<tr><td colspan="6" class="empty">No liquidity in A Few Pools from this wallet.</td></tr>'; $('posSum').textContent = ''; return; }
    let totNow = 0, totHold = 0;
    box.innerHTML = mine.map(p => {
      const amtA = p.mine * p.ra / p.total, amtB = p.mine * p.rb / p.total;
      const nA = fromRaw(amtA, T[p.A].dec), nB = fromRaw(amtB, T[p.B].dec);
      const now = nA * pxOf(p.A) + nB * pxOf(p.B);
      const f = flows[[T[p.A].id, T[p.B].id].join('/')] || flows[[T[p.B].id, T[p.A].id].join('/')];
      let vs = '—';
      if (f && (f.a > 0n || f.b > 0n)) {
        const sameOrder = flows[[T[p.A].id, T[p.B].id].join('/')] === f;
        const dA = fromRaw(sameOrder ? f.a : f.b, T[p.A].dec), dB = fromRaw(sameOrder ? f.b : f.a, T[p.B].dec);
        const hold = Math.max(0, dA) * pxOf(p.A) + Math.max(0, dB) * pxOf(p.B);
        if (hold > 0) { totNow += now; totHold += hold; const d = now - hold, pc = d / hold * 100; vs = `<span class="${d >= 0 ? 'up' : 'down'}">${d >= 0 ? '+' : ''}${usd(Math.abs(d)) === '—' ? '$0' : (d < 0 ? '-' : '') + usd(Math.abs(d))} (${d >= 0 ? '+' : ''}${fmt(pc, 2)}%)</span>`; }
      }
      const share = Number(p.mine) / Number(p.total) * 100;
      return `<tr><td>${p.A} / ${p.B}</td><td>${fmt(share, share < 1 ? 4 : 2)}%</td><td>${fmt(nA, 6)} ${p.A}<br>${fmt(nB, 6)} ${p.B}</td><td>${usd(now)}</td><td>${p.fee / 100 * 0.9}%</td><td>${vs}</td></tr>`;
    }).join('');
    const d = totNow - totHold;
    $('posSum').innerHTML = totHold ? `Worth <b>${usd(totNow)}</b> now · <b class="${d >= 0 ? 'up' : 'down'}">${d >= 0 ? '+' : '-'}${usd(Math.abs(d))}</b> compared with just holding the tokens you put in` : '';
  }

  // ---------------- Pool chart (candles, volume, simple drawing tools) ----------------
  let chart = null, candles = null, volume = null, priceLine = null, CHS = {}, invert = false, drawn = false, busy = false;
  let userPicked = false, tf = 900, tool = 'none', pending = null, drawings = { h: [], t: [] }, drawnObjs = [];
  const LS = (() => { try { return window.localStorage; } catch (e) { return { getItem: () => null, setItem: () => {} }; } })();
  const drawKey = () => `afp-draw:${A().wallet || 'guest'}:${$('chPool').value}:${invert ? 'inv' : 'n'}`;
  const loadDrawings = () => { try { drawings = JSON.parse(LS.getItem(drawKey()) || 'null') || { h: [], t: [] }; } catch (e) { drawings = { h: [], t: [] }; } };
  const saveDrawings = () => { try { LS.setItem(drawKey(), JSON.stringify(drawings)); } catch (e) {} };

  // The market chart: KoinDX's deepest KOIN/stablecoin pool right now (most stablecoin in it). The configured
  // koinUsdPool is only the fallback: it was drained to about $78 on 2026-12-03, and its chart then showed a "crash".
  const MKT = 'MKT';
  function marketPair() {
    const T = A().T, norm = t => (t === 'koin' ? T.KOIN.id : t);
    const stable = new Set([T.vUSDT && T.vUSDT.id, T.vUSDC && T.vUSDC.id].filter(Boolean));
    let best = null, bestUsd = 0;
    for (const x of A().KDX_RAW || []) {
      const a = norm(x.token0.id), b = norm(x.token1.id);
      const usd = a === T.KOIN.id && stable.has(b) ? +x.reserve1 : b === T.KOIN.id && stable.has(a) ? +x.reserve0 : 0;
      if (usd > bestUsd) { best = x; bestUsd = usd; }
    }
    const id = best ? best.id : (window.POOLS_CONFIG || {}).koinUsdPool; if (!id) return null;
    const p = best || (A().KDX_RAW || []).find(x => x.id === id); if (!p) return null;
    const t0 = norm(p.token0.id), t1 = norm(p.token1.id);
    const sym = id => Object.values(T).find(t => t.id === id)?.sym;
    if (!sym(t0) || !sym(t1)) return null;
    return { id, t0, t1, A: 'KOIN', B: sym(t0) === 'KOIN' ? sym(t1) : sym(t0) };
  }
  async function loadEvents(src) {
    const contract = src ? src.id : A().CONTRACT;
    const c = CHS[contract]; if (c && Date.now() - c.at < 60e3) return c.rows;
    const vals = await history(contract, src ? 1 : 8);
    const rows = [];
    let prevS = null;
    for (const v of [...vals].sort((x, y) => +x.seq_num - +y.seq_num)) {
      if (!v.trx) continue;
      const evs = (v.trx.receipt && v.trx.receipt.events) || [];
      for (const e of evs) {
        if (e.source !== contract) continue;
        const d = A().pb(A().b64(e.data));
        if (src) {
          // KoinDX pair: core.sync_event {reserve0, reserve1}; volume = how much of each side moved
          if (e.name !== 'core.sync_event') continue;
          const s = { k: 's', seq: +v.seq_num, id: v.trx.transaction.id, a: src.t0, b: src.t1, ra: big(d[1]), rb: big(d[2]) };
          if (prevS && ((s.ra > prevS.ra && s.rb < prevS.rb) || (s.ra < prevS.ra && s.rb > prevS.rb))) {
            const inA = s.ra > prevS.ra;
            rows.push({ k: 'w', seq: s.seq, id: s.id, tin: inA ? src.t0 : src.t1, tout: inA ? src.t1 : src.t0, ain: inA ? s.ra - prevS.ra : s.rb - prevS.rb, aout: inA ? prevS.rb - s.rb : prevS.ra - s.ra });
          }
          rows.push(s); prevS = s;
        } else if (e.name === 'pool.sync_event') rows.push({ k: 's', seq: +v.seq_num, id: v.trx.transaction.id, a: ADDR(d[1]), b: ADDR(d[2]), ra: big(d[3]), rb: big(d[4]) });
        else if (e.name === 'pool.swap_event') rows.push({ k: 'w', seq: +v.seq_num, id: v.trx.transaction.id, tin: ADDR(d[2]), tout: ADDR(d[3]), ain: big(d[4]), aout: big(d[5]) });
      }
    }
    await stamp(rows);
    CHS[contract] = { rows: rows.filter(r => r.t).sort((x, y) => x.seq - y.seq), at: Date.now() };
    return CHS[contract].rows;
  }
  // block time of each row's transaction (two batched lookups)
  async function stamp(rows) {
    const ids = [...new Set(rows.map(r => r.id))], blockOf = {};
    for (let i = 0; i < ids.length; i += 50) {
      const r = await A().provider.call('transaction_store.get_transactions_by_id', { transaction_ids: ids.slice(i, i + 50) });
      (r.transactions || []).forEach((t, k) => { blockOf[t.transaction?.id || ids[i + k]] = (t.containing_blocks || [])[0]; });
    }
    const bids = [...new Set(Object.values(blockOf).filter(Boolean))], tsOf = {};
    for (let i = 0; i < bids.length; i += 50) {
      const r = await A().provider.call('block_store.get_blocks_by_id', { block_ids: bids.slice(i, i + 50), return_block: true, return_receipt: false });
      for (const b of r.block_items || []) tsOf[b.block_id] = Math.floor(Number(b.block?.header?.timestamp || 0) / 1000);
    }
    for (const r of rows) r.t = r.t || tsOf[blockOf[r.id]] || 0;
  }
  // The market chart: the history is prepared every 30 minutes by a GitHub job (one small file), and only the
  // trades since then are read live, so it loads in a second instead of making hundreds of lookups.
  const RAW = 'https://raw.githubusercontent.com/bawcejawn/A-Few-Pools/stats/';
  async function loadMarket(src) {
    const c = CHS[src.id]; if (c && Date.now() - c.at < 60e3) return c.rows;
    let base = null;
    try { const r = await fetch(`${RAW}market-${src.id}.json?m=${Math.floor(Date.now() / 300e3)}`); if (r.ok) base = await r.json(); } catch (e) {}
    if (!base || !(base.rows || []).length) return loadEvents(src); // no prepared file yet: read the chain directly
    const syncs = base.rows.map(([t, seq, a, b]) => ({ t, seq, ra: BigInt(a), rb: BigInt(b) }));
    try {
      const r = await A().provider.call('account_history.get_account_history', { address: src.id, limit: 200, ascending: false, irreversible: false });
      const tail = [];
      for (const v of (r && r.values) || []) {
        if (!v.trx || +v.seq_num < base.seq) continue;
        for (const e of v.trx.receipt?.events || []) {
          if (e.source !== src.id || e.name !== 'core.sync_event') continue;
          const d = A().pb(A().b64(e.data));
          tail.push({ seq: +v.seq_num, id: v.trx.transaction.id, ra: big(d[1]), rb: big(d[2]) });
        }
      }
      if (tail.length) { await stamp(tail); syncs.push(...tail.filter(x => x.t)); }
    } catch (e) { /* the prepared history is still shown */ }
    syncs.sort((x, y) => x.seq - y.seq);
    const rows = []; let prev = null;
    for (const s2 of syncs) {
      const sRow = { k: 's', seq: s2.seq, t: s2.t, a: src.t0, b: src.t1, ra: s2.ra, rb: s2.rb };
      if (prev && ((s2.ra > prev.ra && s2.rb < prev.rb) || (s2.ra < prev.ra && s2.rb > prev.rb))) {
        const inA = s2.ra > prev.ra;
        rows.push({ k: 'w', seq: s2.seq, t: s2.t, tin: inA ? src.t0 : src.t1, tout: inA ? src.t1 : src.t0, ain: inA ? s2.ra - prev.ra : s2.rb - prev.rb, aout: inA ? prev.rb - s2.rb : prev.ra - s2.ra });
      }
      rows.push(sRow); prev = s2;
    }
    CHS[src.id] = { rows, at: Date.now() };
    return rows;
  }
  function fillChartSelect() {
    const sel = $('chPool'); if (!sel) return;
    if (!A().KDX_DONE && !userPicked) return; // wait for KoinDX's data, so the chart opens straight on the market price
    const keys = A().pools.map(p => `${p.A}/${p.B}`), m = marketPair();
    if (m) keys.unshift(MKT);
    // the market chart opens first, as soon as KoinDX's data is in (until you pick another chart yourself)
    const cur = !userPicked && m ? MKT : keys.includes(sel.value) ? sel.value : keys[0];
    if (sel.value && cur !== sel.value) drawn = false;
    const label = k => (k === MKT ? `KOIN market price (KoinDX KOIN/${m.B})` : `${k} · A Few Pools`);
    const html = keys.map(k => `<option value="${k}" ${k === cur ? 'selected' : ''}>${label(k)}</option>`).join('');
    if (sel.dataset.h !== html) { sel.innerHTML = html; sel.dataset.h = html; }
  }
  function ensureChart() {
    if (chart) return;
    chart = LightweightCharts.createChart($('chart'), {
      layout: { background: { color: '#11141b' }, textColor: '#b4bac8', fontFamily: 'Inter, system-ui, sans-serif', fontSize: 14 },
      grid: { vertLines: { color: '#1b1f2a' }, horzLines: { color: '#1b1f2a' } },
      rightPriceScale: { borderColor: '#252a37', scaleMargins: { top: 0.08, bottom: 0.25 } },
      timeScale: { borderColor: '#252a37', timeVisible: true, secondsVisible: false, rightOffset: 4, barSpacing: 10, minBarSpacing: 4 },
      crosshair: { mode: LightweightCharts.CrosshairMode.Normal, vertLine: { color: '#5f6680', labelBackgroundColor: '#7c5cff' }, horzLine: { color: '#5f6680', labelBackgroundColor: '#7c5cff' } },
      autoSize: true,
      // a finger moving up or down over the chart scrolls the page; sideways moves the chart, two fingers zoom it
      handleScroll: { vertTouchDrag: false },
      // your local time (the library defaults to UTC)
      localization: { timeFormatter: t => new Date(t * 1000).toLocaleString(undefined, { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' }) },
    });
    chart.applyOptions({ timeScale: { tickMarkFormatter: dayTick } });
    // the price axis never zooms into a flat line (see js/chart-view.js)
    const span = { autoscaleInfoProvider: orig => { const r = orig(); return r && r.priceRange ? { ...r, priceRange: CV().minSpan(r.priceRange) } : r; } };
    candles = chart.addCandlestickSeries({ ...span, upColor: '#2fd08a', downColor: '#ff5d6c', borderVisible: false, wickUpColor: '#2fd08a', wickDownColor: '#ff5d6c', priceFormat: { type: 'price', precision: 8, minMove: 0.00000001 } });
    // a thin line through the closes, so quiet hours (no trades, flat candles) still read as a steady price
    priceLine = chart.addLineSeries({ ...span, color: 'rgba(155,135,255,.55)', lineWidth: 1, lastValueVisible: false, priceLineVisible: false, crosshairMarkerVisible: false });
    volume = chart.addHistogramSeries({ priceScaleId: 'vol', priceFormat: { type: 'volume' }, color: '#2a3145', lastValueVisible: false, priceLineVisible: false });
    chart.priceScale('vol').applyOptions({ scaleMargins: { top: 0.8, bottom: 0 } });
    chart.subscribeCrosshairMove(param => legend(param));
    chart.subscribeClick(param => onClick(param));
    // a plain mouse wheel scrolls the page past the chart instead of zooming it; Ctrl + wheel or a pinch zooms
    $('chart').addEventListener('wheel', e => { if (CV().wheelForPage(e)) e.stopPropagation(); }, { capture: true });
  }
  const CV = () => window.ChartView;
  // the opening view: the newest 90 candles, price axis back on automatic
  function homeView(n) {
    chart.priceScale('right').applyOptions({ autoScale: true });
    if (n > 90) chart.timeScale().setVisibleLogicalRange({ from: n - 90, to: n + 3 }); else chart.timeScale().fitContent();
  }
  let SHAPE = { n: 0, first: 0 };
  let LAST = null, SHOWN = null;
  // The library puts its day marks at midnight UTC, which is evening in the Americas: a plain date there named the
  // wrong day (7 PM Dec 2 showed as "Dec 2" right before Dec 3's morning). Off local midnight, show the time too.
  function dayTick(t, type) {
    const d = new Date(t * 1000);
    if (type >= 3) return d.toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' });
    const day = d.toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
    return d.getHours() || d.getMinutes() ? `${day} ${d.toLocaleTimeString(undefined, { hour: 'numeric' })}` : day;
  }
  function legend(param) {
    const { fmt } = A();
    const c = param && param.time ? param.seriesData.get(candles) : LAST;
    const v = param && param.time ? param.seriesData.get(volume) : null;
    if (!c) { $('chLegend').innerHTML = ''; return; }
    const d = x => fmt(x, x < 1 ? 8 : 4);
    $('chLegend').innerHTML = `O <b>${d(c.open)}</b>H <b>${d(c.high)}</b>L <b>${d(c.low)}</b>C <b class="${c.close >= c.open ? 'up' : 'down'}">${d(c.close)}</b>${v ? `Vol <b>${fmt(v.value, 2)}</b>` : ''}`;
  }
  function paintDrawings() {
    for (const o of drawnObjs) { try { o.kind === 'h' ? candles.removePriceLine(o.obj) : chart.removeSeries(o.obj); } catch (e) {} }
    drawnObjs = [];
    for (const price of drawings.h) drawnObjs.push({ kind: 'h', obj: candles.createPriceLine({ price, color: '#9b87ff', lineWidth: 1, lineStyle: 2, axisLabelVisible: true, title: '' }) });
    for (const [t1, p1, t2, p2] of drawings.t) {
      const s = chart.addLineSeries({ color: '#ffb547', lineWidth: 2, lastValueVisible: false, priceLineVisible: false, crosshairMarkerVisible: false });
      const pts = [{ time: t1, value: p1 }, { time: t2, value: p2 }].sort((x, y) => x.time - y.time);
      if (pts[0].time === pts[1].time) pts[1].time += 1;
      s.setData(pts);
      drawnObjs.push({ kind: 't', obj: s });
    }
  }
  function onClick(param) {
    if (tool === 'none' || !param.point || !param.time) return;
    const price = candles.coordinateToPrice(param.point.y);
    if (price == null) return;
    if (tool === 'hline') { drawings.h.push(price); saveDrawings(); paintDrawings(); setTool('none'); return; }
    if (tool === 'trend') {
      if (!pending) { pending = [param.time, price]; $('chNote').textContent = 'Click the second point'; return; }
      drawings.t.push([pending[0], pending[1], param.time, price]); pending = null; saveDrawings(); paintDrawings(); setTool('none');
    }
  }
  function setTool(t) {
    tool = t; pending = null;
    for (const b of document.querySelectorAll('#chTools button')) b.classList.toggle('on', b.dataset.tool === t || (t === 'none' && b.dataset.tool === 'none'));
    $('chart').classList.toggle('drawing', t !== 'none');
    if (t === 'none') renderNote();
  }
  let NOTE = '', retries = 0;
  const renderNote = () => { $('chNote').textContent = NOTE; };
  let again = false;
  async function renderChart() {
    if (busy) { again = true; return; } // asked while drawing (e.g. a new pool picked): draw once more after
    busy = true;
    try { await drawChart(); } finally { busy = false; if (again) { again = false; renderChart(); } }
  }
  async function drawChart() {
    fillChartSelect();
    const sel = $('chPool'); if (!sel || !sel.value || !window.LightweightCharts) { if (!A().KDX_DONE) { NOTE = 'Loading price history…'; renderNote(); setTimeout(renderChart, 700); } return; }
    const key = sel.value;
    const m = key === MKT ? marketPair() : null;
    const p = m || A().pools.find(x => `${x.A}/${x.B}` === key); if (!p) return;
    const { T, fmt } = A();
    ensureChart();
    if (key !== SHOWN) {
      // a different chart: clear the old one first, so one pool's candles never show under another's name
      candles.setData([]); volume.setData([]); priceLine.setData([]); LAST = null; legend(null); drawn = false;
      NOTE = 'Loading price history…'; renderNote();
    }
    let rows = [];
    try { rows = m ? await loadMarket(m) : await loadEvents(null); retries = 0; }
    catch (e) {
      // public nodes sometimes refuse a burst of requests: try again shortly, keep showing what we have
      if (retries++ < 5) { NOTE = 'Loading price history…'; renderNote(); setTimeout(renderChart, 3000 * retries); }
      else { NOTE = 'The price history is slow to load right now; it will retry in a minute.'; renderNote(); retries = 0; }
      return;
    }
    if ($('chPool').value !== key) return; // switched while this was loading
    SHOWN = key;
    const ia = T[p.A].id, ib = T[p.B].id, da = T[p.A].dec, db = T[p.B].dec;
    const base = invert ? p.B : p.A, quote = invert ? p.A : p.B;
    // candles from every price change; volume in the quote token
    const bars = new Map(); let prev = null;
    const priceOf = (ra, rb) => { const pa = Number(rb) / 10 ** db / (Number(ra) / 10 ** da); return invert ? 1 / pa : pa; };
    for (const r of rows) {
      const bucket = Math.floor(r.t / tf) * tf;
      if (r.k === 's') {
        let ra, rb;
        if (r.a === ia && r.b === ib) { ra = r.ra; rb = r.rb; } else if (r.a === ib && r.b === ia) { ra = r.rb; rb = r.ra; } else continue;
        if (!ra || !rb) continue;
        const px = priceOf(ra, rb);
        let c = bars.get(bucket);
        if (!c) { const o = prev ?? px; c = { time: bucket, open: o, high: Math.max(o, px), low: Math.min(o, px), close: px, vol: 0 }; bars.set(bucket, c); }
        else { c.high = Math.max(c.high, px); c.low = Math.min(c.low, px); c.close = px; }
        prev = px;
      } else {
        const ids = [r.tin, r.tout];
        if (!(ids.includes(ia) && ids.includes(ib))) continue;
        const qId = invert ? ia : ib, qDec = invert ? da : db;
        const v = r.tin === qId ? Number(r.ain) / 10 ** qDec : Number(r.aout) / 10 ** qDec;
        const c = bars.get(bucket); if (c) c.vol += v; else bars.set(bucket, { time: bucket, open: prev, high: prev, low: prev, close: prev, vol: v, pendingVol: true });
      }
    }
    let data = [...bars.values()].filter(c => c.open != null).sort((x, y) => x.time - y.time);
    // empty periods become flat candles at the last price, so time is even and a few trades don't fill the screen
    if (data.length) {
      const filled = [], end = Math.floor(Date.now() / 1000 / tf) * tf, start = Math.max(data[0].time, end - tf * 400);
      let i = 0, last = null;
      while (i < data.length && data[i].time < start) last = data[i++].close;
      for (let t = start; t <= end; t += tf) {
        if (i < data.length && data[i].time === t) { last = data[i].close; filled.push(data[i++]); }
        else if (last != null) filled.push({ time: t, open: last, high: last, low: last, close: last, vol: 0 });
      }
      data = filled;
    }
    // keep the zoom and place you chose when the minute's refresh redraws the candles (js/chart-view.js)
    const view = drawn ? chart.timeScale().getVisibleLogicalRange() : null, shape = { n: data.length, first: data.length ? data[0].time : 0 };
    candles.setData(data.map(({ time, open, high, low, close }) => ({ time, open, high, low, close })));
    priceLine.setData(data.map(c => ({ time: c.time, value: c.close })));
    volume.setData(data.map(c => ({ time: c.time, value: c.vol, color: c.close >= c.open ? 'rgba(47,208,138,.35)' : 'rgba(255,93,108,.35)' })));
    LAST = data.length ? data[data.length - 1] : null; legend(null);
    const next = view && CV().nextView(view, SHAPE, shape, tf);
    if (!drawn) homeView(data.length); else if (next) chart.timeScale().setVisibleLogicalRange(next);
    SHAPE = shape; drawn = true;
    loadDrawings(); paintDrawings();
    const last = LAST ? LAST.close : 0;
    NOTE = data.length ? `1 ${base} = ${fmt(last, last < 1 ? 8 : 4)} ${quote}` : 'No trades in this pool yet.';
    if (tool === 'none') renderNote();
    // a market pool with little money in it: say so, since a few dollars can draw a "crash" like 2026-12-03's
    const warn = $('chWarn');
    if (warn) {
      let depth = 0;
      if (m && window.KoinPrice) { const s = [...rows].reverse().find(r => r.k === 's'); if (s) depth = 2 * Number(s.a === ib ? s.ra : s.rb) / 10 ** db; }
      const src = A().KOIN_USD_SRC;
      warn.hidden = !(depth > 0 && depth < window.KoinPrice.SHALLOW_USD);
      if (!warn.hidden) warn.textContent = `Heads-up: this KoinDX pool holds only about $${Math.round(depth).toLocaleString('en-US')}, so small trades move its price a lot.` + (src && src.id !== m.id ? ` The KOIN price at the top of the page comes from ${src.used > 1 ? `the middle price of ${src.used} KOIN pools, weighted by the money in each` : src.label}, so one thin pool can't move it.` : '');
    }
    // (no bot-trade marks on the chart: Carl, 2026-12-03, they clutter it; the bot page lists the bot's trades)
  }

  document.addEventListener('DOMContentLoaded', () => {
    const go = () => { if (!window.AFP) return setTimeout(go, 300); let lastKey = ''; A().onRefresh.push(() => { renderPositions(); fillChartSelect(); if (!drawn) renderChart(); else if (chart && $('chPool').value && drawKey() !== lastKey) { lastKey = drawKey(); loadDrawings(); paintDrawings(); } }); renderChart(); };
    go();
    $('chPool') && ($('chPool').onchange = () => { userPicked = true; drawn = false; renderChart(); });
    $('chFit') && ($('chFit').onclick = () => { if (chart) homeView(SHAPE.n); });
    $('chFlip') && ($('chFlip').onclick = () => { invert = !invert; drawn = false; renderChart(); });
    for (const b of document.querySelectorAll('#chTf button')) b.onclick = () => { tf = +b.dataset.tf; for (const x of document.querySelectorAll('#chTf button')) x.classList.toggle('on', x === b); drawn = false; renderChart(); };
    for (const b of document.querySelectorAll('#chTools button')) b.onclick = () => {
      const t = b.dataset.tool;
      if (t === 'undo') { if (drawings.t.length || drawings.h.length) { (drawings.t.length ? drawings.t : drawings.h).pop(); saveDrawings(); paintDrawings(); } return; }
      if (t === 'clear') { drawings = { h: [], t: [] }; saveDrawings(); paintDrawings(); return; }
      setTool(tool === t ? 'none' : t);
      if (t === 'trend' && tool === 'trend') $('chNote').textContent = 'Click the first point';
      if (t === 'hline' && tool === 'hline') $('chNote').textContent = 'Click a price level';
    };
    document.addEventListener('click', e => {
      const tr = e.target.closest('#pBody tr'); if (!tr || !$('chPool')) return;
      const btn = e.target.closest('[data-pool-act]');
      if (!btn && e.target.closest('button, a, input, select')) return;
      const k = btn ? `${btn.dataset.a}/${btn.dataset.b}` : tr.firstElementChild && tr.firstElementChild.textContent.replace(/\s/g, '');
      if (![...$('chPool').options].some(o => o.value === k)) return;
      userPicked = true; $('chPool').value = k; drawn = false; renderChart();
      // the Trade / Add liquidity buttons take you to the swap or deposit form; only a plain row click opens the chart
      if (!btn) $('charts').scrollIntoView({ behavior: 'smooth', block: 'start' });
    });
    setInterval(() => { if (document.visibilityState === 'visible') renderChart(); }, 60e3);
  });
})();
