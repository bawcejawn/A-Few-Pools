// How each Basket has done (Roadmap item 9): on the Baskets page every Basket shows how its mix did over the last 7
// and 30 days compared with just holding KOIN (or another token you pay with, or in US dollars: the "Compare with"
// list), plus a tiny 30-day line. "Did" = the mix bought that many days ago at its percentages and then held (no
// rebalancing): +3% vs KOIN means it ended 3% ahead of keeping the KOIN.
// Each price is the middle of the 12 hourly prices before that moment (steadyAt), so one odd trade can't swing it.
// Prices come from the KoinDX KOIN/<token> pool histories that the existing 30-minute "Market history" job already
// writes to the stats branch (scripts/market-history.mjs): no extra job runs, no paid service, no wallet needed.
// vUSDT is priced from the KOIN/vUSDC pool (vUSDT and vUSDC count 1:1, Carl 2026-12-03), because the KoinDX
// KOIN/vUSDT pool was drained to about $78 on 2026-12-03 and a few dollars move it.
// A Basket holding any token without a history here (or a history more than 3 days stale) shows nothing: never a
// guess. No APR or yearly figure (Carl). Read-only; nothing here signs or sends. Runs in the browser and in Node (tests).
(function (g) {
  const DAY = 86400;
  const KOIN = '19GYjDBVXU7keLbYvMLazsGQn3GTWHjHkK';
  // token -> its KoinDX KOIN pool and which side of that pool's reserves (a or b) is KOIN (read on chain 2026-12-05)
  const PAIRS = {
    '12Y5vW6gk8GceH53YfRkRre2Rrcsgw7Naq': { pair: '1NqLghiFRwkXZR7NBFHHiCJkF5gLHyJap1', koin: 'b' }, // VHP
    '1Tf1QKv3gVYLjq34yURSHw5ErTYbFjqTG': { pair: '1PWto4ZxqG9HMiBLzesRUiBULuzosKexsg', koin: 'a' },  // vETH
    '1N8iYrYEJdCVK1rhbqv3qZUzHcpoeKmFnj': { pair: '19ygpmxRiM9zU7yiVc9wnbtHEK4Aa6s2gL', koin: 'a' }, // vUSDC
    '12VoHz41a4HtfiyhTWbg9RXqGMRbYk6pXh': { pair: '19ygpmxRiM9zU7yiVc9wnbtHEK4Aa6s2gL', koin: 'a' }, // vUSDT, 1:1 with vUSDC
    '17t977jJZ7DYKPQsjqtStbpvmde1DditXW': { pair: '1914pEZsFMmAUJ1BkPgRzhTSn8muxKgRYa', koin: 'a' }, // UP
    '1Ee4FLRyLWEhmhGZzwiRe82yXtJmq5J7yJ': { pair: '156dxwshpLoFfcfQLchk8LRYw7WXSjLb1X', koin: 'a' }, // RLE
    '1DdERbxQte8XCwLQT8KVDyq1NJo5EGhpdg': { pair: '14U6hjB6mdDj3HtHiT2Cgjmv2TfKmcveXR', koin: 'a' }, // KOINDX
  };
  const RAW = 'https://raw.githubusercontent.com/bawcejawn/A-Few-Pools/stats/';
  const STALE = 3 * DAY;
  const SERIES = {}; // pair -> [[t, koinPerToken]] oldest first (null: no usable file)
  let loaded = false, loading = null;

  // a prepared file -> [[t, KOIN per token]] (raw units: decimals cancel out in the ratios below). Odd rows are dropped.
  function series(file, koinSide, now) {
    if (!file || !Array.isArray(file.rows)) return null;
    const up = Date.parse(file.updated || '');
    if (!(up > 0) || now - up / 1000 > STALE) return null;
    const INT = /^\d{1,40}$/;
    const out = [];
    for (const r of file.rows) {
      if (!Array.isArray(r) || !Number.isSafeInteger(r[0]) || !INT.test(String(r[2])) || !INT.test(String(r[3]))) continue;
      const a = Number(r[2]), b = Number(r[3]);
      if (!(a > 0 && b > 0)) continue;
      out.push([r[0], koinSide === 'b' ? b / a : a / b]);
    }
    out.sort((x, y) => x[0] - y[0]);
    return out.length ? out : null;
  }
  // the pool's price at time t = the last price change at or before t (null: the history starts later)
  function priceAt(s, t) {
    if (!s || !s.length || s[0][0] > t) return null;
    let lo = 0, hi = s.length - 1;
    while (lo < hi) { const m = (lo + hi + 1) >> 1; if (s[m][0] <= t) lo = m; else hi = m - 1; }
    return s[lo][1];
  }
  // the price used at time t: the middle of the 12 hourly prices up to t, so one odd trade in a thin pool (undone an
  // hour later) does not swing the figure. null if the history does not reach back that far.
  function steadyAt(s, t) {
    const ps = [];
    for (let h = 0; h < 12; h++) { const p = priceAt(s, t - h * 3600); if (p == null) return null; ps.push(p); }
    ps.sort((a, b) => a - b);
    return (ps[5] + ps[6]) / 2;
  }
  const pct = v => { const x = parseFloat(String(v).replace(',', '.')); return x > 0 && x <= 100 ? x : 0; };
  // What the mix is compared with (Carl 2026-12-05): holding the token you would pay with (KOIN by default, or any token
  // priced here), or US dollars. USD = vUSDC's price (vUSDT and vUSDC count as $1). Chosen in the "Compare with" list.
  const USD = 'USD', USDC = '1N8iYrYEJdCVK1rhbqv3qZUzHcpoeKmFnj';
  const SYM = { [KOIN]: 'KOIN', '12Y5vW6gk8GceH53YfRkRre2Rrcsgw7Naq': 'VHP', '12VoHz41a4HtfiyhTWbg9RXqGMRbYk6pXh': 'vUSDT', [USDC]: 'vUSDC',
    '1Tf1QKv3gVYLjq34yURSHw5ErTYbFjqTG': 'vETH', '17t977jJZ7DYKPQsjqtStbpvmde1DditXW': 'UP', '1Ee4FLRyLWEhmhGZzwiRe82yXtJmq5J7yJ': 'RLE', '1DdERbxQte8XCwLQT8KVDyq1NJo5EGhpdg': 'KOINDX' };
  const BASES = [...Object.keys(SYM), USD];
  const BASE_KEY = 'afp.bkVs';
  let BASE = KOIN;
  const setBase = b => { BASE = BASES.includes(b) ? b : KOIN; return BASE; };
  const baseToken = b => (b === USD ? USDC : b);
  // value at time t of the mix bought at t0, per 1 unit of the base put in (1 = same as holding the base). null = unknown.
  function valueAt(rows, t0, t, get = id => SERIES[(PAIRS[id] || {}).pair], base = BASE) {
    if (!Array.isArray(rows) || !rows.length) return null;
    const total = rows.reduce((s, r) => s + pct(r.pct), 0);
    if (Math.abs(total - 100) > 0.01) return null;
    // how many times its starting KOIN price a token is worth at t (KOIN itself: always 1)
    const move = id => {
      if (id === KOIN) return 1;
      const s = get(id); if (!s) return null;
      const p0 = steadyAt(s, t0), p1 = steadyAt(s, t);
      return p0 > 0 && p1 > 0 ? p1 / p0 : null;
    };
    const b = move(baseToken(base)); if (b == null) return null;
    let v = 0;
    for (const r of rows) { const m = move(r.to); if (m == null) return null; v += pct(r.pct) / 100 * m; }
    return v / b;
  }
  // change over the last `days` days compared with holding the base, as a fraction (0.031 = +3.1%), or null
  function perf(rows, days, now = Date.now() / 1000, get, base = BASE) {
    const v = valueAt(rows, now - days * DAY, now, get, base);
    return v == null ? null : v - 1;
  }
  // 31 daily points of the 30-day line (1 = holding the base), or null
  function spark(rows, now = Date.now() / 1000, get, base = BASE) {
    const out = [];
    for (let d = 30; d >= 0; d--) { const v = valueAt(rows, now - 30 * DAY, now - d * DAY, get, base); if (v == null) return null; out.push(v); }
    return out;
  }

  const t = s => (g.AFP_t ? g.AFP_t(s) : s);
  const fmt = x => (x >= 0.0005 ? '+' : x <= -0.0005 ? '−' : '') + Math.abs(x * 100).toFixed(1) + '%';
  const cls = x => (x >= 0.0005 ? 'up' : x <= -0.0005 ? 'down' : '');
  function sparkSvg(pts) {
    if (!pts) return '';
    const W = 64, H = 18, lo = Math.min(1, ...pts), hi = Math.max(1, ...pts), span = hi - lo || 1;
    const y = v => (H - 1 - (v - lo) / span * (H - 2)).toFixed(1);
    const line = pts.map((v, i) => `${(i * W / (pts.length - 1)).toFixed(1)},${y(v)}`).join(' ');
    return `<svg class="bkSpark ${cls(pts[pts.length - 1] - 1)}" viewBox="0 0 ${W} ${H}" width="${W}" height="${H}" aria-hidden="true"><line x1="0" x2="${W}" y1="${y(1)}" y2="${y(1)}"/><polyline points="${line}"/></svg>`;
  }
  // the line shown on a Basket card ('' when there is nothing trustworthy to show)
  function html(rows, now = Date.now() / 1000, get, base = BASE) {
    if (!loaded && !get) return '';
    const parts = [[7, t('7 days')], [30, t('30 days')]].map(([d, label]) => { const x = perf(rows, d, now, get, base); return x == null ? '' : `${label} <b class="${cls(x)}">${fmt(x)}</b>`; }).filter(Boolean);
    if (!parts.length) return '';
    const usd = base === USD;
    const tip = usd ? t('If you had bought this mix then and held it, measured in US dollars (vUSDT and vUSDC count as $1). Past moves, not a promise.')
      : t('If you had bought this mix then and held it, compared with just keeping the token you paid with. Past moves, not a promise.');
    const vs = usd ? t('in US dollars') : `${t('vs holding')} ${SYM[base] || 'KOIN'}`;
    return `<small class="bkPerf" title="${tip}">${sparkSvg(spark(rows, now, get, base))}<span>${parts.join(' · ')} ${vs}</span></small>`;
  }

  async function load(fetchFn = g.fetch) {
    if (loading) return loading;
    loading = (async () => {
      const now = Date.now() / 1000, bust = Math.floor(Date.now() / 300e3);
      const pairs = [...new Set(Object.values(PAIRS).map(p => p.pair))];
      await Promise.all(pairs.map(async pair => {
        const side = Object.values(PAIRS).find(p => p.pair === pair).koin;
        try { const r = await fetchFn(`${RAW}market-${pair}.json?m=${bust}`); SERIES[pair] = r.ok ? series(await r.json(), side, now) : null; } catch (e) { SERIES[pair] = null; }
      }));
      loaded = true;
    })();
    return loading;
  }

  // KOIN per whole token right now from its history (every token listed here has 8 decimals, like KOIN, so the raw
  // reserve ratio is the whole-token price); 0 when unknown
  const koinNow = id => { if (id === KOIN) return 1; const s = SERIES[(PAIRS[id] || {}).pair]; return (s && steadyAt(s, Date.now() / 1000)) || 0; };
  g.AFPBasketPerf = { koinNow, PAIRS, KOIN, USD, BASES, SYM, series, priceAt, steadyAt, valueAt, perf, spark, html, sparkSvg, load, setBase, base: () => BASE, ready: () => loaded };

  // the Baskets page only: load the histories, then redraw the cards (js/rebalance.js puts html() in each card) and
  // offer "Best last 30 days" in the sort list
  if (typeof document !== 'undefined' && g.AFP_VIEW === 'baskets') {
    const start = () => {
      const sel = document.getElementById('rbSortF');
      if (sel && !sel.querySelector('[value=best30]')) { const o = document.createElement('option'); o.value = 'best30'; o.textContent = t('Best last 30 days'); sel.appendChild(o); }
      // "Compare with": the token you would pay with, or US dollars (remembered in this browser)
      try { setBase(localStorage.getItem(BASE_KEY)); } catch (e) {}
      if (sel && !document.getElementById('bkVs')) {
        const vs = document.createElement('select');
        vs.id = 'bkVs'; vs.setAttribute('aria-label', t('Compare with'));
        for (const b of BASES) { const o = document.createElement('option'); o.value = b; o.textContent = b === USD ? t('Compare in US dollars') : `${t('Compare with')} ${SYM[b]}`; vs.appendChild(o); }
        vs.value = BASE;
        vs.onchange = () => { setBase(vs.value); try { localStorage.setItem(BASE_KEY, BASE); } catch (e) {} if (g.AFPRebalance) g.AFPRebalance.repaint(); };
        sel.parentNode.insertBefore(vs, sel.nextSibling);
      }
      load().then(() => { if (g.AFPRebalance) g.AFPRebalance.repaint(); }).catch(() => {});
      setInterval(() => { loading = null; load().then(() => { if (g.AFPRebalance) g.AFPRebalance.repaint(); }).catch(() => {}); }, 30 * 60e3);
    };
    if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', start); else start();
  }
})(typeof window !== 'undefined' ? window : globalThis);
