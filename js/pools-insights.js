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

  // ---------------- Pool price chart ----------------
  let chart = null, series = null, CH = { rows: null, at: 0 }, invert = false, drawn = false, busy = false;
  async function loadSyncs() {
    if (CH.rows && Date.now() - CH.at < 60e3) return CH.rows;
    const vals = await history(A().CONTRACT, 8);
    const rows = [];
    for (const { e, v } of events(vals, 'pool.sync_event')) {
      const d = A().pb(A().b64(e.data));
      rows.push({ seq: +v.seq_num, id: v.trx.transaction.id, a: ADDR(d[1]), b: ADDR(d[2]), ra: big(d[3]), rb: big(d[4]), t: 0 });
    }
    // times: transaction -> block -> timestamp
    const ids = [...new Set(rows.map(r => r.id))];
    const blockOf = {};
    for (let i = 0; i < ids.length; i += 50) {
      const r = await A().provider.call('transaction_store.get_transactions_by_id', { transaction_ids: ids.slice(i, i + 50) });
      (r.transactions || []).forEach((t, k) => { blockOf[t.transaction?.id || ids[i + k]] = (t.containing_blocks || [])[0]; });
    }
    const bids = [...new Set(Object.values(blockOf).filter(Boolean))], tsOf = {};
    for (let i = 0; i < bids.length; i += 50) {
      const r = await A().provider.call('block_store.get_blocks_by_id', { block_ids: bids.slice(i, i + 50), return_block: true, return_receipt: false });
      for (const b of r.block_items || []) tsOf[b.block_id] = Math.floor(Number(b.block?.header?.timestamp || 0) / 1000);
    }
    for (const r of rows) r.t = tsOf[blockOf[r.id]] || 0;
    CH = { rows: rows.filter(r => r.t).sort((x, y) => x.seq - y.seq), at: Date.now() };
    return CH.rows;
  }
  function fillChartSelect() {
    const sel = $('chPool'); if (!sel) return;
    const keys = A().pools.map(p => `${p.A}/${p.B}`);
    const cur = keys.includes(sel.value) ? sel.value : keys[0];
    const html = keys.map(k => `<option ${k === cur ? 'selected' : ''}>${k}</option>`).join('');
    if (sel.dataset.h !== html) { sel.innerHTML = html; sel.dataset.h = html; }
  }
  async function renderChart() {
    if (busy) return; busy = true;
    try { await drawChart(); } finally { busy = false; }
  }
  async function drawChart() {
    fillChartSelect();
    const sel = $('chPool'); if (!sel || !sel.value || !window.LightweightCharts) return;
    const p = A().pools.find(x => `${x.A}/${x.B}` === sel.value); if (!p) return;
    const { T, fmt } = A();
    if (!chart) {
      chart = LightweightCharts.createChart($('chart'), {
        layout: { background: { color: '#171a20' }, textColor: '#8a909c', fontFamily: 'Geist, system-ui, sans-serif' },
        grid: { vertLines: { color: '#20242c' }, horzLines: { color: '#20242c' } },
        rightPriceScale: { borderColor: '#262a33' }, timeScale: { borderColor: '#262a33', timeVisible: true, secondsVisible: false },
        crosshair: { mode: 0 }, autoSize: true,
      });
      series = chart.addLineSeries({ color: '#ff7a1a', lineWidth: 2, priceFormat: { type: 'price', precision: 8, minMove: 0.00000001 } });
    }
    let rows = [];
    try { rows = await loadSyncs(); } catch (e) { $('chNote').textContent = 'Could not load the price history right now.'; return; }
    const ia = T[p.A].id, ib = T[p.B].id;
    const base = invert ? p.B : p.A, quote = invert ? p.A : p.B;
    const pts = new Map();
    for (const r of rows) {
      let ra, rb;
      if (r.a === ia && r.b === ib) { ra = r.ra; rb = r.rb; } else if (r.a === ib && r.b === ia) { ra = r.rb; rb = r.ra; } else continue;
      if (!ra || !rb) continue;
      const pa = Number(rb) / 10 ** T[p.B].dec / (Number(ra) / 10 ** T[p.A].dec);
      pts.set(r.t, invert ? 1 / pa : pa); // one point per second (last one wins)
    }
    const data = [...pts].map(([time, value]) => ({ time, value }));
    series.setData(data); drawn = true;
    chart.timeScale().fitContent();
    const last = data.length ? data[data.length - 1].value : 0;
    $('chNote').textContent = data.length ? `1 ${base} = ${fmt(last, last < 1 ? 8 : 4)} ${quote} · ${data.length} price changes` : 'No trades in this pool yet.';
  }

  document.addEventListener('DOMContentLoaded', () => {
    const go = () => { if (!window.AFP) return setTimeout(go, 300); A().onRefresh.push(() => { renderPositions(); fillChartSelect(); if (!drawn) renderChart(); }); renderChart(); };
    go();
    $('chPool') && ($('chPool').onchange = renderChart);
    $('chFlip') && ($('chFlip').onclick = () => { invert = !invert; renderChart(); });
    document.addEventListener('click', e => { const tr = e.target.closest('#pBody tr'); if (!tr || !$('chPool')) return; const k = tr.firstElementChild && tr.firstElementChild.textContent.replace(/\s/g, ''); if ([...$('chPool').options].some(o => o.value === k)) { $('chPool').value = k; renderChart(); $('charts').scrollIntoView({ behavior: 'smooth', block: 'start' }); } });
    setInterval(() => { if (document.visibilityState === 'visible') renderChart(); }, 60e3);
  });
})();
