// "Order books" on the Best route page (moved from the old This week page, which went to Koinos Tools on 2026-12-07):
// Trade Koinos orders near the pool price with real money behind them (js/orderbook-watch.js). Read only: it never
// connects a wallet, signs or sends anything. Everything from the chain is escaped before it is shown.
if (typeof document !== 'undefined' && document.getElementById('obSum')) (() => {
  const $ = id => document.getElementById(id);
  const esc = s => String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const num = x => Math.round(+x || 0).toLocaleString('en-US');
  // 3) Trade Koinos order book (js/orderbook-watch.js): orders near the pool price with real money behind them
  (async () => {
    const W = window.OrderbookWatch, KP = window.KoinPrice;
    if (!W || !KP || !$('obSum')) return;
    try {
      const kp = await KP.read((m, p) => W.rpc(m, p));
      const pairs = [];
      try {
        for (let pg = 1; pg < 12; pg++) {
          const j = await (await fetch(`https://api.koindx.com/v2/pairs?pageSize=100&page=${pg}`)).json();
          for (const p of j.result || []) pairs.push({ t0: p.token0.id, t1: p.token1.id, s0: p.token0.symbol, s1: p.token1.symbol, d0: +p.token0.decimals, d1: +p.token1.decimals, r0: +p.reserve0, r1: +p.reserve1, usd: +p.reserveUSD || 0 });
          if (!j.result || j.result.length < 100) break;
        }
      } catch (e) { console.warn('order book: KoinDX prices', e); } // KOIN, vETH and the stablecoins still get a price
      const ref = W.refsFrom(kp, pairs);
      if (!ref[KP.KOIN]) throw new Error('no KOIN price');
      const { markets, books } = await W.read((m, p) => W.rpc(m, p), ref);
      const a = W.assess(markets, books, ref);
      const px = x => (x >= 1000 ? x.toLocaleString('en-US', { maximumFractionDigits: 0 }) : x >= 1 ? x.toLocaleString('en-US', { maximumFractionDigits: 4 }) : x.toPrecision(3));
      const pct = d => (Math.abs(d) >= 1000 ? (d > 0 ? 'over 1000% above' : 'over 1000% below') : Math.abs(d) < 0.05 ? 'at pool price' : `${Math.abs(d).toFixed(Math.abs(d) < 10 ? 1 : 0)}% ${d > 0 ? 'above' : 'below'}`);
      const cell = o => (!o ? '<span class="mute">none</span>' : `<b>${esc(px(o.price))}</b><div class="mute m">${esc(pct(o.diffPct))}, $${esc(o.sizeUsd >= 1 ? num(o.sizeUsd) : o.sizeUsd.toFixed(2))} left</div>`);
      $('obSum').innerHTML = `<span><b>${num(a.markets)}</b> markets</span><span><b>${num(a.priced)}</b> we can price</span><span><b>${num(a.withOrders)}</b> with orders</span>`
        + (a.usable ? `<span class="up"><b>${num(a.usable)}</b> with usable orders</span>` : '<span>No usable orders right now</span>')
        + (a.failed ? `<span class="down">${num(a.failed)} could not be read</span>` : '');
      $('obRows').innerHTML = a.rows.map(r => `<tr><td><b>${esc(r.pair)}</b></td><td>${esc(px(r.fair))}</td><td>${cell(r.bestAsk)}</td><td>${cell(r.bestBid)}</td><td>${r.usable ? `<span class="up">Yes, $${esc(num(r.usableUsd))}</span>` : '<span class="mute">No</span>'}</td></tr>`).join('')
        || '<tr><td colspan="5" class="mute">No orders in markets we can price.</td></tr>';
    } catch (e) {
      console.warn('order book', e);
      $('obSum').textContent = 'Could not read the order book. Try again in a few minutes.';
    }
  })();
})();
