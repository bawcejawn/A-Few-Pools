// "This week on Koinos" (idea #34): weekly KoinDX volume and trades per pair, from the snapshots the existing
// pool-stats job already saves (stats branch koindx.jsonl: cumulative volumeUSD and txCount per pair). No new
// GitHub runs. Names and token ids come from KoinDX's public pair list. Read-only page: links only pre-fill the swap.
(function (root) {
  const DAY = 864e5;
  // hist = [{at, pairs:[{id, vol, usd, tx}]}] oldest first; meta = {pairId: {s0, s1, t0, t1}}; now = ms
  function weekly(hist, meta, now) {
    const snaps = (hist || []).filter(h => h && h.at && Array.isArray(h.pairs)).sort((a, b) => Date.parse(a.at) - Date.parse(b.at));
    if (snaps.length < 2) return null;
    const last = snaps[snaps.length - 1];
    // the snapshot closest to 7 days before the latest one, but never the latest itself
    const target = Date.parse(last.at) - 7 * DAY;
    let first = snaps[0];
    for (const s of snaps.slice(0, -1)) if (Math.abs(Date.parse(s.at) - target) < Math.abs(Date.parse(first.at) - target)) first = s;
    const before = new Map(first.pairs.map(p => [p.id, p]));
    const rows = [];
    for (const p of last.pairs) {
      const b = before.get(p.id); if (!b) continue;
      const vol = Math.max(0, (+p.vol || 0) - (+b.vol || 0)), tx = Math.max(0, (+p.tx || 0) - (+b.tx || 0));
      if (!vol && !tx) continue;
      const m = (meta || {})[p.id] || {};
      rows.push({ id: p.id, name: m.s0 && m.s1 ? `${m.s0}/${m.s1}` : p.id.slice(0, 6) + '…', t0: m.t0, t1: m.t1, vol, tx, usd: +p.usd || 0 });
    }
    rows.sort((a, b) => b.vol - a.vol || b.tx - a.tx);
    return {
      from: first.at, to: last.at, days: (Date.parse(last.at) - Date.parse(first.at)) / DAY,
      vol: rows.reduce((s, r) => s + r.vol, 0), tx: rows.reduce((s, r) => s + r.tx, 0), rows,
      stale: now ? now - Date.parse(last.at) > 3 * DAY : false,
    };
  }
  const api = { weekly };
  if (typeof module !== 'undefined' && module.exports) module.exports = api; else root.AFPMarketNote = api;
})(typeof window !== 'undefined' ? window : globalThis);

// page wiring (browser only)
if (typeof document !== 'undefined' && document.getElementById('mnRows')) (() => {
  const $ = id => document.getElementById(id);
  const esc = s => String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const usd = x => '$' + Math.round(x).toLocaleString('en-US');
  const day = s => new Date(s).toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
  const O = window.OFFICIAL_TOKENS;
  const KOIN = O ? O.koinos.find(t => t.sym === 'KOIN').id : '';
  const tid = x => (x === 'koin' ? KOIN : x === 'vhp' && O ? O.koinos.find(t => t.sym === 'VHP').id : x);
  const swapLink = r => {
    const a = tid(r.t0), b = tid(r.t1);
    if (!O || !a || !b || !O.isOfficial('koinos', a) || !O.isOfficial('koinos', b)) return '';
    return `<a class="buyBtn" href="./?from=${encodeURIComponent(a)}&amp;to=${encodeURIComponent(b)}">Swap</a>`;
  };
  (async () => {
    try {
      const txt = await (await fetch('https://raw.githubusercontent.com/bawcejawn/A-Few-Pools/stats/koindx.jsonl?t=' + Math.floor(Date.now() / 600e3))).text();
      const hist = txt.trim().split('\n').filter(Boolean).map(l => { try { return JSON.parse(l); } catch (e) { return null; } }).filter(Boolean);
      const meta = {};
      for (let pg = 1; pg < 12; pg++) {
        const j = await (await fetch(`https://api.koindx.com/v2/pairs?pageSize=100&page=${pg}`)).json();
        for (const p of j.result || []) meta[p.id] = { s0: p.token0.symbol === 'koin' ? 'KOIN' : p.token0.symbol, s1: p.token1.symbol === 'koin' ? 'KOIN' : p.token1.symbol, t0: p.token0.id, t1: p.token1.id };
        if (!j.result || j.result.length < 100) break;
      }
      const w = window.AFPMarketNote.weekly(hist, meta, Date.now());
      if (!w) { $('mnSum').textContent = 'Not enough snapshots yet. Check back in a day.'; return; }
      $('mnSum').innerHTML = `<span><b>${usd(w.vol)}</b> traded on KoinDX</span><span><b>${w.tx.toLocaleString()}</b> trades</span><span>${esc(day(w.from))} to ${esc(day(w.to))} (${w.days.toFixed(1)} days)</span>${w.stale ? '<span class="down">Data is more than 3 days old</span>' : ''}`;
      $('mnRows').innerHTML = w.rows.slice(0, 10).map((r, i) => `<tr><td>${i + 1}</td><td><b>${esc(r.name)}</b></td><td>${usd(r.vol)}</td><td>${r.tx.toLocaleString()}</td><td>${usd(r.usd)}</td><td>${swapLink(r)}</td></tr>`).join('')
        || '<tr><td colspan="6" class="mute">No trades in this window.</td></tr>';
    } catch (e) {
      console.warn('market note', e);
      $('mnSum').textContent = 'Could not load this week\'s numbers. Try again in a few minutes.';
    }
  })();
})();
