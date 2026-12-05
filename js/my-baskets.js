// My Baskets (Carl 2026-12-05): a Basket you buy on the Rebalance page stays on the Baskets page as YOUR Basket, a
// basket of the tokens you got, so you can see how it is doing: what it is worth now, the gain on each token and on the
// whole Basket, against the token you paid with or in US dollars. Not a fund and no shares: the tokens are simply in your
// wallet, and this is a record kept in this browser (per wallet), nothing on chain.
// - A buy is recorded from the balances read just before and just after the rebalance (what really arrived, fees and
//   price moves included), with what was spent on each token.
// - Selling: when your wallet holds less of a token than your Baskets do, the difference is taken out of every Basket
//   that holds it, in proportion, and its value at that moment is kept as "sold", so the gain still counts it.
// - Sold out: when every token of a Basket is gone it stays as a closed record (bought, sold, realized gain or loss).
// - Hide: any Basket can be hidden (archived); hidden ones stay hidden until you show them again.
// - Your wallet: the rest of your wallet (up to your 10 biggest holdings by value, minus what your Baskets hold) shows
//   as one more basket, with how that mix did over 7 and 30 days (js/basket-perf.js). It has no buy price, so no gain.
// Prices: each token's deepest KOIN pool right now (KoinDX or A Few Pools); USD from the site's KOIN price.
// Read-only: nothing here signs or sends. Runs in the browser and in Node (tests).
(function (g) {
  const KOIN = '19GYjDBVXU7keLbYvMLazsGQn3GTWHjHkK';
  const KEY = 'afp.myBaskets.v1:';
  const MAX = 30, TOP = 10;
  const ADDR = /^1[1-9A-HJ-NP-Za-km-z]{25,34}$/;
  const INT = /^\d{1,40}$/;
  const big = v => { try { return INT.test(String(v)) ? BigInt(v) : 0n; } catch (e) { return 0n; } };
  const num = (raw, dec) => Number(big(raw)) / 10 ** dec;
  const fin = x => (Number.isFinite(+x) ? +x : 0);

  // ---------- storage (this browser, per wallet); an odd saved entry is dropped ----------
  function clean(list) {
    if (!Array.isArray(list)) return [];
    return list.filter(b => b && typeof b.id === 'string' && typeof b.name === 'string' && ADDR.test(b.from) && Number.isInteger(b.fromDec)
      && Number.isSafeInteger(b.at) && Array.isArray(b.legs) && b.legs.length >= 1 && b.legs.length <= 10
      && b.legs.every(l => l && ADDR.test(l.to) && typeof l.sym === 'string' && Number.isInteger(l.dec) && INT.test(String(l.spent)) && INT.test(String(l.got)) && INT.test(String(l.held))))
      .slice(0, MAX)
      .map(b => ({ ...b, name: b.name.slice(0, 40), koinPerFrom: fin(b.koinPerFrom), koinUsd: fin(b.koinUsd),
        hidden: b.hidden === true, closedAt: Number.isSafeInteger(b.closedAt) ? b.closedAt : 0,
        legs: b.legs.map(l => ({ ...l, sym: l.sym.slice(0, 12), soldKoin: fin(l.soldKoin), soldUsd: fin(l.soldUsd), soldFrom: fin(l.soldFrom) })) }));
  }
  const store = () => { try { return typeof localStorage !== 'undefined' ? localStorage : null; } catch (e) { return null; } };
  function read(wallet) { try { const s = store(); return clean(JSON.parse((s && s.getItem(KEY + wallet)) || '[]')); } catch (e) { return []; } }
  function write(wallet, list) { try { const s = store(); if (s) s.setItem(KEY + wallet, JSON.stringify(clean(list))); } catch (e) {} }

  // ---------- a new Basket from a finished rebalance ----------
  // buy = { name, from, fromDec, legs: [{ to, sym, dec, spent (raw from-token), before (raw), after (raw) }], koinPerFrom, koinUsd }
  // got = after - before (never below 0; a kept leg, the token you paid with, got = spent)
  function make(buy, now = Date.now()) {
    const legs = (buy.legs || []).map(l => {
      const got = l.to === buy.from ? big(l.spent) : (big(l.after) > big(l.before) ? big(l.after) - big(l.before) : 0n);
      return { to: l.to, sym: String(l.sym || '?'), dec: +l.dec || 0, spent: String(big(l.spent)), got: String(got), held: String(got), soldKoin: 0, soldUsd: 0, soldFrom: 0 };
    }).filter(l => big(l.got) > 0n);
    if (!legs.length) return null;
    return { id: 'b' + now.toString(36) + Math.random().toString(36).slice(2, 6), name: String(buy.name || 'My mix').slice(0, 40), at: now,
      from: buy.from, fromSym: String(buy.fromSym || ''), fromDec: +buy.fromDec || 0, koinPerFrom: fin(buy.koinPerFrom), koinUsd: fin(buy.koinUsd), legs };
  }

  // ---------- sales: your wallet holds less of a token than your Baskets do ----------
  // bal: { tokenId: raw BigInt or null (unknown: left alone) }; px: { koin(id), usd() }
  // Returns true when anything changed.
  function applySales(list, bal, px, now = Date.now()) {
    let changed = false;
    const ids = [...new Set(list.flatMap(b => b.legs.map(l => l.to)))];
    for (const id of ids) {
      const have = bal[id]; if (have == null) continue;
      const legs = list.flatMap(b => b.legs.filter(l => l.to === id).map(l => ({ b, l })));
      const tracked = legs.reduce((s, x) => s + big(x.l.held), 0n);
      if (!(have < tracked)) continue;
      let short = tracked - have, left = short;
      legs.forEach((x, i) => {
        const cut = i === legs.length - 1 ? left : (short * big(x.l.held)) / tracked;
        const take = cut > big(x.l.held) ? big(x.l.held) : cut;
        left -= take;
        if (!(take > 0n)) return;
        const units = num(take, x.l.dec), k = px.koin(id) * units, kf = px.koin(x.b.from);
        x.l.soldKoin += k; x.l.soldUsd += k * px.usd(); x.l.soldFrom += kf > 0 ? k / kf : 0;
        x.l.held = String(big(x.l.held) - take);
        changed = true;
      });
    }
    // sold out: every token gone. The Basket stays as a closed record of its buy and sells (realized gain or loss).
    for (const b of list) if (!b.closedAt && b.legs.every(l => big(l.held) === 0n)) { b.closedAt = now; changed = true; }
    return changed;
  }

  // ---------- how a Basket is doing ----------
  // base: 'paid' (the token you paid with) or 'usd'. Values are null when a price is missing (never a guess).
  function summary(b, px, base) {
    const kf = px.koin(b.from), ku = px.usd();
    const rows = b.legs.map(l => {
      const spent = num(l.spent, b.fromDec), held = num(l.held, l.dec), k = px.koin(l.to);
      const costKoin = spent * b.koinPerFrom;
      const cost = base === 'usd' ? (b.koinUsd > 0 ? costKoin * b.koinUsd : null) : spent;
      const nowK = k > 0 ? held * k : (held === 0 ? 0 : null);
      const worth = nowK == null ? null : base === 'usd' ? (ku > 0 ? nowK * ku : null) : (kf > 0 ? nowK / kf : null);
      const sold = base === 'usd' ? l.soldUsd : l.soldFrom;
      const gain = worth == null || !(cost > 0) ? null : (worth + sold) / cost - 1;
      return { to: l.to, sym: l.sym, held, worth, sold, cost, gain };
    });
    const known = rows.every(r => r.worth != null && r.cost != null);
    const cost = rows.every(r => r.cost != null) ? rows.reduce((s, r) => s + r.cost, 0) : null;
    const worth = known ? rows.reduce((s, r) => s + r.worth, 0) : null;
    const sold = rows.reduce((s, r) => s + r.sold, 0);
    return { rows, cost, worth, sold, gain: known && cost > 0 ? (worth + sold) / cost - 1 : null };
  }

  // your wallet: up to 10 biggest holdings by value, minus what your Baskets hold. bal: { id: raw }, meta(id) -> { sym, dec }
  function portfolio(list, bal, meta, px) {
    const inB = {};
    for (const b of list) for (const l of b.legs) inB[l.to] = (inB[l.to] || 0n) + big(l.held);
    const rows = [];
    for (const [id, raw] of Object.entries(bal)) {
      if (raw == null) continue;
      const free = raw - (inB[id] || 0n); if (!(free > 0n)) continue;
      const m = meta(id); if (!m) continue;
      const units = num(free, m.dec), k = px.koin(id);
      if (!(k > 0)) continue;
      rows.push({ to: id, sym: m.sym, held: units, koin: units * k });
    }
    rows.sort((a, b) => b.koin - a.koin);
    const top = rows.slice(0, TOP), total = top.reduce((s, r) => s + r.koin, 0);
    if (!(total > 0)) return null;
    // the mix as percentages (for the 7- and 30-day figures); rounding puts the remainder on the biggest
    const pcts = top.map(r => Math.round(r.koin / total * 10000) / 100);
    pcts[0] = Math.round((pcts[0] + 100 - pcts.reduce((s, x) => s + x, 0)) * 100) / 100;
    return { rows: top, totalKoin: total, mix: top.map((r, i) => ({ to: r.to, pct: String(pcts[i]) })).filter(r => +r.pct > 0) };
  }

  // ---------- prices from the pools the page already has ----------
  // KOIN per whole token from its deepest KOIN pool (KoinDX or A Few Pools); 0 when no pool
  function koinPrice(id, A) {
    if (id === KOIN) return 1;
    let best = 0, depth = 0;
    for (const p of (A && A.KDX_RAW) || []) {
      const a = String(p.token0 && p.token0.id), b = String(p.token1 && p.token1.id);
      const ka = a === KOIN || a === 'koin', kb = b === KOIN || b === 'koin';
      if (!((ka && b === id) || (kb && a === id))) continue;
      const rk = +(ka ? p.reserve0 : p.reserve1), rt = +(ka ? p.reserve1 : p.reserve0);
      if (rk > depth && rt > 0) { depth = rk; best = rk / rt; }
    }
    const T = (A && A.T) || {};
    for (const p of (A && A.pools) || []) {
      const ta = T[p.A], tb = T[p.B]; if (!ta || !tb || !p.ra || !p.rb) continue;
      const ka = ta.id === KOIN, kb = tb.id === KOIN;
      if (!((ka && tb.id === id) || (kb && ta.id === id))) continue;
      const rk = num(ka ? p.ra : p.rb, (ka ? ta : tb).dec), rt = num(ka ? p.rb : p.ra, (ka ? tb : ta).dec);
      if (rk > depth && rt > 0) { depth = rk; best = rk / rt; }
    }
    return best;
  }

  // hide (archive) or show again one Basket; hidden ones stay hidden (saved)
  const setHidden = (list, id) => list.map(b => (b.id === id ? { ...b, hidden: !b.hidden } : b));
  g.AFPMyBaskets = { setHidden, KEY, clean, make, applySales, summary, portfolio, koinPrice, read, write };

  // ---------- the browser: record buys (js/rebalance.js calls record) and draw the Baskets page panel ----------
  if (typeof document === 'undefined') return;
  const $ = id => document.getElementById(id);
  const A = () => g.AFP, E = () => g.AFPSwapEngine;
  const t = s => (g.AFP_t ? g.AFP_t(s) : s);
  const esc = s => String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  // live pools first; if none is loaded (KoinDX's list slow to answer), the newest price from the price histories
  const px = () => ({ koin: id => koinPrice(id, A()) || (g.AFPBasketPerf && g.AFPBasketPerf.koinNow ? g.AFPBasketPerf.koinNow(id) : 0), usd: () => { try { return +A().pxOf('KOIN') || 0; } catch (e) { return 0; } } });
  let BASE = 'paid'; try { if (store() && store().getItem('afp.myBasketsBase') === 'usd') BASE = 'usd'; } catch (e) {}
  let busy = false, lastWallet = null;

  // called by js/rebalance.js after a rebalance; never throws (a failed record must not look like a failed trade)
  g.AFPMyBaskets.record = buy => {
    try {
      const w = A() && A().wallet; if (!w) return;
      const p = px(), b = make({ ...buy, koinPerFrom: p.koin(buy.from), koinUsd: p.usd() });
      if (!b) return;
      write(w, [b, ...read(w)]);
      paint();
    } catch (e) { console.warn('my baskets', e); }
  };

  const fmt = (x, d = 2) => (x == null ? '–' : A() && A().fmt ? A().fmt(x, d) : x.toFixed(d));
  const pct = x => (x == null ? '–' : (x >= 0.0005 ? '+' : x <= -0.0005 ? '−' : '') + Math.abs(x * 100).toFixed(1) + '%');
  const cls = x => (x == null ? '' : x >= 0.0005 ? 'up' : x <= -0.0005 ? 'down' : '');
  const money = (x, b, sym) => (x == null ? '–' : b === 'usd' ? '$' + fmt(x) : `${fmt(x, x >= 100 ? 2 : 4)} ${esc(sym)}`);
  const day = ms => { try { return new Date(ms).toLocaleDateString(undefined, { month: 'short', day: 'numeric' }); } catch (e) { return ''; } };

  async function refresh() {
    const box = $('myBk'); if (!box || busy) return;
    const w = A() && A().wallet;
    if (!w) { box.hidden = true; return; }
    busy = true;
    try {
      const list = read(w);
      const ids = new Set(list.flatMap(b => b.legs.map(l => l.to)));
      for (const x of ((g.OFFICIAL_TOKENS || {}).koinos || [])) ids.add(x.id);
      for (const x of Object.values(A().T || {})) ids.add(x.id);
      const bal = {};
      await Promise.all([...ids].map(async id => { try { bal[id] = await E().balance(id, { fresh: w !== lastWallet }); } catch (e) { bal[id] = null; } }));
      if ((A().wallet || null) !== w) return; // switched wallets while reading
      lastWallet = w;
      if (applySales(list, bal, px())) write(w, list);
      paint(bal);
    } finally { busy = false; }
  }

  let BAL = null, SHOW_HIDDEN = false;
  function paint(bal) {
    const box = $('myBk'); if (!box || !A()) return;
    if (bal) BAL = bal;
    const w = A().wallet; if (!w) { box.hidden = true; return; }
    const list = read(w), p = px();
    // official tokens by their own symbol first; otherwise the swap engine's name (a token it doesn't know is skipped)
    const meta = id => { const o = ((g.OFFICIAL_TOKENS || {}).koinos || []).find(x => x.id === id); if (o) return { sym: o.sym, dec: o.dec };
      try { const x = E().tok(id); return x && x.sym && !x.sym.endsWith('…') ? { sym: x.sym, dec: x.dec } : null; } catch (e) { return null; } };
    const pf = BAL ? portfolio(list, BAL, meta, p) : null;
    if (!list.length && !pf) { box.hidden = true; return; }
    box.hidden = false;
    const hiddenN = list.filter(b => b.hidden).length;
    if (!hiddenN) SHOW_HIDDEN = false;
    const shown = list.filter(b => SHOW_HIDDEN || !b.hidden).sort((a, b) => (!!a.closedAt - !!b.closedAt) || b.at - a.at);
    const cards = shown.map(b => {
      const s = summary(b, p, BASE), sym = BASE === 'usd' ? '' : b.fromSym || (meta(b.from) || {}).sym || '';
      const closed = !!b.closedAt;
      // open: what you hold and what it is worth; sold out: what each token was sold for
      const rows = s.rows.map(r => `<tr><td>${esc(r.sym)}</td>${closed ? '' : `<td>${fmt(r.held, r.held >= 100 ? 2 : 4)}</td>`}<td>${money(closed ? r.sold : r.worth, BASE, sym)}</td><td class="${cls(r.gain)}">${pct(r.gain)}</td></tr>`).join('');
      const head = closed ? `<th>${esc(t('Token'))}</th><th>${esc(t('Sold for'))}</th><th>${esc(t('Gain'))}</th>` : `<th>${esc(t('Token'))}</th><th>${esc(t('Held'))}</th><th>${esc(t('Worth'))}</th><th>${esc(t('Gain'))}</th>`;
      const hideL = b.hidden ? t('Show') : t('Hide');
      const gainAbs = s.cost != null && s.worth != null ? s.worth + s.sold - s.cost : null;
      return `<div class="myBkCard${closed ? ' myBkClosed' : ''}${b.hidden ? ' myBkHidden' : ''}"><div class="myBkTop"><b>${esc(b.name)}</b>${closed ? `<span class="myBkTag">${esc(t('Sold out'))}</span>` : ''}<button type="button" class="btn small myBkHide" data-hide="${esc(b.id)}" aria-label="${esc(hideL)} ${esc(b.name)}">${esc(hideL)}</button></div>`
        + `<small class="mute">${esc(t('Bought'))} ${esc(day(b.at))} · ${esc(t('paid'))} ${money(s.cost, BASE, sym)}${closed ? ` · ${esc(t('sold out'))} ${esc(day(b.closedAt))}` : ''}</small>`
        + (closed
          ? `<div class="myBkNow"><span>${esc(t('Sold for'))} <b>${money(s.sold, BASE, sym)}</b> · ${esc(gainAbs != null && gainAbs < 0 ? t('loss') : t('gain'))} <b class="${cls(s.gain)}">${money(gainAbs == null ? null : Math.abs(gainAbs), BASE, sym)}</b></span><b class="myBkGain ${cls(s.gain)}">${pct(s.gain)}</b></div>`
          : `<div class="myBkNow"><span>${esc(t('Worth now'))} <b>${money(s.worth, BASE, sym)}</b></span><b class="myBkGain ${cls(s.gain)}">${pct(s.gain)}</b></div>`)
        + (s.sold > 0 && !closed ? `<small class="mute">${esc(t('Sold so far'))}: ${money(s.sold, BASE, sym)}</small>` : '')
        + `<table class="myBkT"><thead><tr>${head}</tr></thead><tbody>${rows}</tbody></table></div>`;
    });
    if (pf) {
      const perf = g.AFPBasketPerf, ku = p.usd();
      const base = BASE === 'usd' ? 'USD' : KOIN;
      const line = perf && perf.ready() ? perf.html(pf.mix, undefined, undefined, base) : '';
      const total = BASE === 'usd' ? (ku > 0 ? '$' + fmt(pf.totalKoin * ku) : '–') : `${fmt(pf.totalKoin)} KOIN`;
      cards.push(`<div class="myBkCard myBkPf"><div class="myBkTop"><b>${esc(t('Your wallet'))}</b></div><small class="mute">${esc(t('Your biggest holdings outside your Baskets'))}</small>`
        + `<div class="myBkNow"><span>${esc(t('Worth now'))} <b>${total}</b></span></div>${line ? line.replace('class="bkPerf"', 'class="bkPerf myBkPerf"') : ''}`
        + `<table class="myBkT"><thead><tr><th>${esc(t('Token'))}</th><th>${esc(t('Held'))}</th><th>%</th></tr></thead><tbody>${pf.rows.map((r, i) => `<tr><td>${esc(r.sym)}</td><td>${fmt(r.held, r.held >= 100 ? 2 : 4)}</td><td>${esc((pf.mix[i] || {}).pct || '0')}%</td></tr>`).join('')}</tbody></table></div>`);
    }
    $('myBkList').innerHTML = cards.join('') || `<p class="status small">${esc(t('All your Baskets are hidden.'))}</p>`;
    const hb = $('myBkShowHidden');
    if (hb) { hb.hidden = !hiddenN; hb.textContent = SHOW_HIDDEN ? t('Hide hidden Baskets') : `${t('Show hidden Baskets')} (${hiddenN})`; }
    document.querySelectorAll('#myBkBase button').forEach(x => x.setAttribute('aria-pressed', String(x.dataset.base === BASE)));
  }

  function init() {
    if (!$('myBk')) return;
    if (!A() || !E() || !A().KDX_DONE) return setTimeout(init, 400);
    $('myBkBase').onclick = e => { const b = e.target.closest('button[data-base]'); if (!b) return; BASE = b.dataset.base === 'usd' ? 'usd' : 'paid'; try { store().setItem('afp.myBasketsBase', BASE); } catch (x) {} paint(); };
    $('myBkList').onclick = e => {
      const b = e.target.closest('button[data-hide]'); if (!b || !A().wallet) return;
      write(A().wallet, setHidden(read(A().wallet), b.dataset.hide)); paint();
    };
    if ($('myBkShowHidden')) $('myBkShowHidden').onclick = () => { SHOW_HIDDEN = !SHOW_HIDDEN; paint(); };
    if (A().onRefresh) A().onRefresh.push(() => refresh());
    if (g.AFPBasketPerf && g.AFPBasketPerf.load) g.AFPBasketPerf.load().then(() => paint()).catch(() => {});
    setInterval(refresh, 60000);
    refresh();
  }
  if (g.AFP_VIEW === 'baskets') { if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init); else init(); }
})(typeof window !== 'undefined' ? window : globalThis);
