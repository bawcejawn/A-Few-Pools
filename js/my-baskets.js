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
// - Views (Carl 2026-12-09): "All together" (every Basket as one: total worth, gain, the mix as a bar, and a ranking of
//   your Baskets by gain), "By Basket" (each Basket with all its purchases inside; buying the same Basket again adds a
//   purchase to it) and "Each purchase" (every buy on its own card). Combine: pick two or more Baskets and give them one
//   name; they then show as one Basket. Split undoes it. Combining only changes how they are shown, in this browser.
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
        hidden: b.hidden === true, group: typeof b.group === 'string' && b.group.trim() ? b.group.trim().slice(0, 40) : '', closedAt: Number.isSafeInteger(b.closedAt) ? b.closedAt : 0,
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
  // base: 'paid' (the token you paid with), 'koin' or 'usd'. Values are null when a price is missing (never a guess).
  function summary(b, px, base) {
    const kf = base === 'koin' ? 1 : px.koin(b.from), ku = px.usd();
    const rows = b.legs.map(l => {
      const spent = num(l.spent, b.fromDec), held = num(l.held, l.dec), k = px.koin(l.to);
      const costKoin = spent * b.koinPerFrom;
      const cost = base === 'usd' ? (b.koinUsd > 0 ? costKoin * b.koinUsd : null) : base === 'koin' ? (b.koinPerFrom > 0 ? costKoin : null) : spent;
      const nowK = k > 0 ? held * k : (held === 0 ? 0 : null);
      const worth = nowK == null ? null : base === 'usd' ? (ku > 0 ? nowK * ku : null) : (kf > 0 ? nowK / kf : null);
      const sold = base === 'usd' ? l.soldUsd : base === 'koin' ? l.soldKoin : l.soldFrom;
      const gain = worth == null || !(cost > 0) ? null : (worth + sold) / cost - 1;
      return { to: l.to, sym: l.sym, held, worth, sold, cost, gain };
    });
    const known = rows.every(r => r.worth != null && r.cost != null);
    const cost = rows.every(r => r.cost != null) ? rows.reduce((s, r) => s + r.cost, 0) : null;
    const worth = known ? rows.reduce((s, r) => s + r.worth, 0) : null;
    const sold = rows.reduce((s, r) => s + r.sold, 0);
    return { rows, cost, worth, sold, gain: known && cost > 0 ? (worth + sold) / cost - 1 : null };
  }

  // ---------- several purchases as one (By Basket, All together, Combine) ----------
  // the Basket a purchase shows under: the name you combined it into, else the name it was bought as
  const groupOf = b => b.group || b.name;
  // purchases under one name, newest Basket first; each group lists its purchases newest first
  function groups(list) {
    const m = new Map();
    for (const b of [...list].sort((x, y) => y.at - x.at)) {
      const k = groupOf(b);
      if (!m.has(k)) m.set(k, { key: k, items: [] });
      m.get(k).items.push(b);
    }
    return [...m.values()].map(x => ({ ...x, combined: x.items.some(b => b.group), closed: x.items.every(b => b.closedAt), hidden: x.items.every(b => b.hidden) }));
  }
  // the unit several purchases can be added up in: what you paid with when they all used the same token, else KOIN
  const unitOf = (items, base) => (base === 'usd' ? { base: 'usd' } : base === 'paid' && items.length && items.every(b => b.from === items[0].from)
    ? { base: 'paid', from: items[0].from, sym: items[0].fromSym } : { base: 'koin', from: KOIN, sym: 'KOIN' });
  // add up purchases: the same token in several of them is one row. Same rules as summary (null when a price is missing).
  function combine(items, px, base) {
    const unit = unitOf(items, base), sums = items.map(b => ({ b, s: summary(b, px, unit.base) }));
    const by = new Map();
    for (const { b, s } of sums) s.rows.forEach((r, i) => {
      const id = r.to, x = by.get(id) || { to: id, sym: r.sym, dec: b.legs[i].dec, held: 0, worth: 0, sold: 0, cost: 0, okW: true, okC: true };
      x.held += r.held; x.sold += r.sold;
      if (r.worth == null) x.okW = false; else x.worth += r.worth;
      if (r.cost == null) x.okC = false; else x.cost += r.cost;
      by.set(id, x);
    });
    const rows = [...by.values()].map(x => ({ to: x.to, sym: x.sym, held: x.held, sold: x.sold, worth: x.okW ? x.worth : null, cost: x.okC ? x.cost : null,
      gain: x.okW && x.okC && x.cost > 0 ? (x.worth + x.sold) / x.cost - 1 : null }));
    rows.sort((a, b) => (b.worth || 0) - (a.worth || 0));
    const add = k => (sums.every(x => x.s[k] != null) ? sums.reduce((t, x) => t + x.s[k], 0) : null);
    const cost = add('cost'), worth = add('worth'), sold = sums.reduce((t, x) => t + x.s.sold, 0);
    return { unit, rows, cost, worth, sold, n: items.length, parts: sums, gain: cost != null && worth != null && cost > 0 ? (worth + sold) / cost - 1 : null };
  }
  // Combine: the purchases of the Baskets named in keys all show under one name. Split: back to the names they were bought as.
  // A name already used by a Basket that was not picked is refused (it would quietly pull that Basket in).
  const nameTaken = (list, keys, name) => { const nm = String(name || '').trim().slice(0, 40), ks = new Set(keys); return list.some(b => groupOf(b) === nm && !ks.has(nm)); };
  function setGroup(list, keys, name) {
    const nm = String(name || '').trim().slice(0, 40), ks = new Set(keys);
    if (!nm || ks.size < 1 || nameTaken(list, keys, nm)) return list;
    return list.map(b => (ks.has(groupOf(b)) ? { ...b, group: nm } : b));
  }
  const split = (list, key) => list.map(b => (b.group && b.group === key ? { ...b, group: '' } : b));
  // a new purchase of a Basket you combined joins the combined one
  const inheritGroup = (old, b) => { const same = old.find(x => x.name === b.name && x.group); return same ? { ...b, group: same.group } : b; };
  // hide or show every purchase of one Basket (hidden only when all of them are)
  const setGroupHidden = (list, key) => { const all = list.filter(b => groupOf(b) === key).every(b => b.hidden); return list.map(b => (groupOf(b) === key ? { ...b, hidden: !all } : b)); };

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
  g.AFPMyBaskets = { setHidden, setGroupHidden, groupOf, groups, combine, setGroup, nameTaken, split, inheritGroup, KEY, clean, make, applySales, summary, portfolio, koinPrice, read, write };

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
      const old = read(w);
      write(w, [inheritGroup(old, b), ...old]);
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

  let BAL = null, SHOW_HIDDEN = false, PICK = null;
  // which view: 'all' (All together), 'basket' (By Basket, the default) or 'each' (Each purchase); saved in this browser
  let VIEW = 'basket'; try { const v = store() && store().getItem('afp.myBasketsView'); if (v === 'all' || v === 'each') VIEW = v; } catch (e) {}
  // colours for the mix bar (readable on the dark cards)
  const COLORS = ['#7c8cff', '#2fd08a', '#ffb547', '#ff6fa8', '#43c6e8', '#c48bff', '#f0e05a', '#ff8a5c', '#9ad0a0', '#c0c5d1'];
  const unitSym = (u, meta) => (u.base === 'usd' ? '' : u.sym || (meta(u.from) || {}).sym || '');
  const amt = (x, d) => fmt(x, x >= 100 ? 2 : d);

  // one purchase (the Each purchase view)
  function purchaseCard(b, p, meta) {
    const s = summary(b, p, BASE), sym = BASE === 'usd' ? '' : b.fromSym || (meta(b.from) || {}).sym || '';
    const closed = !!b.closedAt;
    // open: what you hold and what it is worth; sold out: what each token was sold for
    const rows = s.rows.map(r => `<tr><td>${esc(r.sym)}</td>${closed ? '' : `<td>${amt(r.held, 4)}</td>`}<td>${money(closed ? r.sold : r.worth, BASE, sym)}</td><td class="${cls(r.gain)}">${pct(r.gain)}</td></tr>`).join('');
    const head = closed ? `<th>${esc(t('Token'))}</th><th>${esc(t('Sold for'))}</th><th>${esc(t('Gain'))}</th>` : `<th>${esc(t('Token'))}</th><th>${esc(t('Held'))}</th><th>${esc(t('Worth'))}</th><th>${esc(t('Gain'))}</th>`;
    const hideL = b.hidden ? t('Show') : t('Hide');
    const gainAbs = s.cost != null && s.worth != null ? s.worth + s.sold - s.cost : null;
    return `<div class="myBkCard${closed ? ' myBkClosed' : ''}${b.hidden ? ' myBkHidden' : ''}"><div class="myBkTop"><b>${esc(b.name)}</b>${b.group ? `<span class="myBkTag">${esc(t('in'))} ${esc(b.group)}</span>` : ''}${closed ? `<span class="myBkTag">${esc(t('Sold out'))}</span>` : ''}<button type="button" class="btn small myBkHide" data-hide="${esc(b.id)}" aria-label="${esc(hideL)} ${esc(b.name)}">${esc(hideL)}</button></div>`
      + `<small class="mute">${esc(t('Bought'))} ${esc(day(b.at))} · ${esc(t('paid'))} ${money(s.cost, BASE, sym)}${closed ? ` · ${esc(t('sold out'))} ${esc(day(b.closedAt))}` : ''}</small>`
      + (closed
        ? `<div class="myBkNow"><span>${esc(t('Sold for'))} <b>${money(s.sold, BASE, sym)}</b> · ${esc(gainAbs != null && gainAbs < 0 ? t('loss') : t('gain'))} <b class="${cls(s.gain)}">${money(gainAbs == null ? null : Math.abs(gainAbs), BASE, sym)}</b></span><b class="myBkGain ${cls(s.gain)}">${pct(s.gain)}</b></div>`
        : `<div class="myBkNow"><span>${esc(t('Worth now'))} <b>${money(s.worth, BASE, sym)}</b></span><b class="myBkGain ${cls(s.gain)}">${pct(s.gain)}</b></div>`)
      + (s.sold > 0 && !closed ? `<small class="mute">${esc(t('Sold so far'))}: ${money(s.sold, BASE, sym)}</small>` : '')
      + `<table class="myBkT"><thead><tr>${head}</tr></thead><tbody>${rows}</tbody></table></div>`;
  }

  // the mix as one coloured bar (what each token is worth now), with a legend
  function mixBar(c) {
    const open = c.rows.filter(r => r.worth > 0), tot = open.reduce((x, r) => x + r.worth, 0);
    if (!(tot > 0)) return '';
    const segs = open.map((r, i) => ({ sym: r.sym, w: r.worth / tot * 100, c: COLORS[Math.min(i, COLORS.length - 1)] }));
    return `<div class="myBkMix" role="img" aria-label="${esc(t('Your mix'))}: ${esc(segs.map(x => `${x.sym} ${x.w.toFixed(0)}%`).join(', '))}">${segs.map(x => `<span style="width:${x.w.toFixed(2)}%;background:${x.c}"></span>`).join('')}</div>`
      + `<div class="myBkLegend">${segs.map(x => `<span><i style="background:${x.c}"></i>${esc(x.sym)} ${x.w >= 10 ? x.w.toFixed(0) : x.w.toFixed(1)}%</span>`).join('')}</div>`;
  }

  // one Basket with all its purchases (By Basket view)
  function groupCard(gr, p, meta) {
    const c = combine(gr.items, p, BASE), sym = unitSym(c.unit, meta), base = c.unit.base;
    const m = (x) => money(x, base, sym);
    const hideL = gr.hidden ? t('Show') : t('Hide');
    const picked = PICK && PICK.has(gr.key);
    // the unit goes in the column head (not in every row) so the table fits a phone
    const bare = x => (x == null ? '–' : base === 'usd' ? '$' + fmt(x) : amt(x, 4));
    const rows = c.rows.map(r => `<tr><td>${esc(r.sym)}</td><td>${r.held > 0 ? amt(r.held, 4) : '–'}</td><td>${bare(r.held > 0 ? r.worth : r.sold)}</td><td class="${cls(r.gain)}">${pct(r.gain)}</td></tr>`).join('');
    const buys = gr.items.map(b => { const s = c.parts.find(x => x.b === b).s;
      return `<li><span>${esc(day(b.at))}${gr.combined && b.name !== gr.key ? ` · ${esc(b.name)}` : ''}${b.closedAt ? ` · ${esc(t('sold out'))}` : ''}</span><span>${esc(t('paid'))} ${m(s.cost)}</span><b class="${cls(s.gain)}">${pct(s.gain)}</b></li>`; }).join('');
    const n = gr.items.length;
    return `<div class="myBkCard${gr.closed ? ' myBkClosed' : ''}${gr.hidden ? ' myBkHidden' : ''}${picked ? ' myBkPicked' : ''}">`
      + `<div class="myBkTop">${PICK ? `<label class="myBkPick"><input type="checkbox" data-pick="${esc(gr.key)}"${picked ? ' checked' : ''}> <b>${esc(gr.key)}</b></label>` : `<b class="myBkName">${esc(gr.key)}</b>`}<span class="myBkActs">`
      + `<span class="myBkTag">${n} ${esc(n === 1 ? t('purchase') : t('purchases'))}</span>${gr.combined ? `<span class="myBkTag">${esc(t('Combined'))}</span>` : ''}${gr.closed ? `<span class="myBkTag">${esc(t('Sold out'))}</span>` : ''}`
      + (PICK ? '' : `${gr.combined ? `<button type="button" class="btn small myBkHide" data-split="${esc(gr.key)}">${esc(t('Split'))}</button>` : ''}<button type="button" class="btn small myBkHide" data-hidegroup="${esc(gr.key)}" aria-label="${esc(hideL)} ${esc(gr.key)}">${esc(hideL)}</button>`) + `</span></div>`
      + `<small class="mute">${esc(t('paid'))} ${m(c.cost)}${c.sold > 0 ? ` · ${esc(t('Sold so far'))}: ${m(c.sold)}` : ''}${c.unit.base === 'koin' && BASE === 'paid' ? ` · ${esc(t('in KOIN: paid with different tokens'))}` : ''}</small>`
      + `<div class="myBkNow"><span>${esc(gr.closed ? t('Sold for') : t('Worth now'))} <b>${m(gr.closed ? c.sold : c.worth)}</b></span><b class="myBkGain ${cls(c.gain)}">${pct(c.gain)}</b></div>`
      + (gr.closed ? '' : mixBar(c))
      + `<table class="myBkT"><thead><tr><th>${esc(t('Token'))}</th><th>${esc(t('Held'))}</th><th>${esc(t('Worth'))}${sym ? ` <small class="mute">${esc(sym)}</small>` : ''}</th><th>${esc(t('Gain'))}</th></tr></thead><tbody>${rows}</tbody></table>`
      + (n > 1 ? `<details class="myBkBuys"><summary>${esc(t('Each purchase'))} (${n})</summary><ul>${buys}</ul></details>` : '')
      + `</div>`;
  }

  // every Basket as one, plus a ranking of your Baskets by gain (All together view)
  function allCard(list, p, meta) {
    const items = list.filter(b => !b.hidden);
    if (!items.length) return '';
    const c = combine(items, p, BASE), sym = unitSym(c.unit, meta), base = c.unit.base, m = x => money(x, base, sym);
    // each Basket ranked in the same unit as the total above (KOIN when you paid with different tokens)
    const gs = groups(items).map(gr => ({ gr, c: combine(gr.items, p, c.unit.base === 'koin' ? 'koin' : BASE) }));
    const ranked = gs.filter(x => x.c.gain != null).sort((a, b) => b.c.gain - a.c.gain);
    const top = Math.max(...ranked.map(x => Math.abs(x.c.gain)), 0.0001);
    const gainAbs = c.cost != null && c.worth != null ? c.worth + c.sold - c.cost : null;
    const board = ranked.map((x, i) => `<li><span class="myBkRank">${i === 0 && ranked.length > 1 && x.c.gain > 0 ? '🏆' : i + 1}</span><span class="myBkRName">${esc(x.gr.key)}${x.gr.closed ? ` <small class="mute">${esc(t('sold out'))}</small>` : ''}</span>`
      + `<span class="myBkBarW"><span class="myBkBar ${x.c.gain < 0 ? 'down' : 'up'}" style="width:${Math.max(2, Math.abs(x.c.gain) / top * 100).toFixed(1)}%"></span></span><b class="${cls(x.c.gain)}">${pct(x.c.gain)}</b></li>`).join('');
    return `<div class="myBkCard myBkAll"><div class="myBkTop"><b>${esc(t('All your Baskets together'))}</b><span class="myBkTag">${gs.length} ${esc(gs.length === 1 ? t('Basket') : t('Baskets'))} · ${items.length} ${esc(items.length === 1 ? t('purchase') : t('purchases'))}</span></div>`
      + `<div class="myBkHero"><div><small class="mute">${esc(t('Worth now'))}</small><b>${m(c.worth)}</b></div><div><small class="mute">${esc(gainAbs != null && gainAbs < 0 ? t('Down') : t('Up'))}</small><b class="${cls(c.gain)}">${pct(c.gain)}</b></div></div>`
      + `<small class="mute">${esc(t('paid'))} ${m(c.cost)}${c.sold > 0 ? ` · ${esc(t('Sold so far'))}: ${m(c.sold)}` : ''} · ${esc(gainAbs != null && gainAbs < 0 ? t('loss') : t('gain'))} ${m(gainAbs == null ? null : Math.abs(gainAbs))}${c.unit.base === 'koin' && BASE === 'paid' ? ` · ${esc(t('in KOIN: paid with different tokens'))}` : ''}</small>`
      + mixBar(c)
      + (ranked.length ? `<h4 class="myBkSub">${esc(t('Best to worst'))}</h4><ol class="myBkBoard">${board}</ol>` : '')
      + `</div>`;
  }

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
    const hiddenN = VIEW === 'each' ? list.filter(b => b.hidden).length : groups(list).filter(x => x.hidden).length;
    if (!hiddenN) SHOW_HIDDEN = false;
    const gl = groups(list);
    if (VIEW !== 'basket' || gl.length < 2) PICK = null;
    let cards = [];
    if (VIEW === 'all') { const a = allCard(list, p, meta); if (a) cards.push(a); }
    else if (VIEW === 'each') cards = list.filter(b => SHOW_HIDDEN || !b.hidden).sort((a, b) => (!!a.closedAt - !!b.closedAt) || b.at - a.at).map(b => purchaseCard(b, p, meta));
    // a purchase hidden on its own stays out of its Basket's totals (as in All together) unless hidden ones are shown
    else cards = (SHOW_HIDDEN ? gl : groups(list.filter(b => !b.hidden))).sort((a, b) => (a.closed - b.closed) || b.items[0].at - a.items[0].at).map(x => groupCard(x, p, meta));
    if (pf && !PICK) {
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
    if (hb) { hb.hidden = !hiddenN || VIEW === 'all' || !!PICK; hb.textContent = SHOW_HIDDEN ? t('Hide hidden Baskets') : `${t('Show hidden Baskets')} (${hiddenN})`; }
    // Combine: only in By Basket, when there are two or more Baskets
    const cb = $('myBkCombine'), bar = $('myBkPickBar');
    if (cb) cb.hidden = VIEW !== 'basket' || gl.length < 2 || !!PICK;
    if (bar) {
      bar.hidden = !PICK;
      if (PICK) pickState(list);
    }
    document.querySelectorAll('#myBkBase button').forEach(x => x.setAttribute('aria-pressed', String(x.dataset.base === BASE)));
    document.querySelectorAll('#myBkView button').forEach(x => x.setAttribute('aria-pressed', String(x.dataset.view === VIEW)));
  }

  // the Combine button: two or more picked, a name, and not the name of a Basket that wasn't picked
  function pickState(list) {
    if (!PICK || !A() || !A().wallet) return;
    const nm = $('myBkPickName').value, taken = !!nm.trim() && nameTaken(list || read(A().wallet), [...PICK], nm);
    $('myBkPickGo').disabled = PICK.size < 2 || !nm.trim() || taken;
    $('myBkPickN').textContent = taken ? t('That name is used by another Basket') : `${PICK.size} ${t('picked')}`;
  }

  function init() {
    if (!$('myBk')) return;
    if (!A() || !E() || !A().KDX_DONE) return setTimeout(init, 400);
    const save = fn => { const w = A().wallet; if (!w) return; write(w, fn(read(w))); paint(); };
    $('myBkBase').onclick = e => { const b = e.target.closest('button[data-base]'); if (!b) return; BASE = b.dataset.base === 'usd' ? 'usd' : 'paid'; try { store().setItem('afp.myBasketsBase', BASE); } catch (x) {} paint(); };
    if ($('myBkView')) $('myBkView').onclick = e => { const b = e.target.closest('button[data-view]'); if (!b) return; VIEW = ['all', 'each'].includes(b.dataset.view) ? b.dataset.view : 'basket'; PICK = null; try { store().setItem('afp.myBasketsView', VIEW); } catch (x) {} paint(); };
    $('myBkList').onclick = e => {
      const b = e.target.closest('button[data-hide],button[data-hidegroup],button[data-split]'); if (!b) return;
      if (b.dataset.hide) save(l => setHidden(l, b.dataset.hide));
      else if (b.dataset.hidegroup) save(l => setGroupHidden(l, b.dataset.hidegroup));
      else save(l => split(l, b.dataset.split));
    };
    $('myBkList').onchange = e => { const c = e.target.closest('input[data-pick]'); if (!c || !PICK) return; if (c.checked) PICK.add(c.dataset.pick); else PICK.delete(c.dataset.pick); paint(); };
    if ($('myBkCombine')) $('myBkCombine').onclick = () => { PICK = new Set(); $('myBkPickName').value = ''; paint(); $('myBkPickName').focus(); };
    if ($('myBkPickName')) $('myBkPickName').oninput = () => pickState();
    if ($('myBkPickCancel')) $('myBkPickCancel').onclick = () => { PICK = null; paint(); };
    if ($('myBkPickGo')) $('myBkPickGo').onclick = () => { if (!PICK || PICK.size < 2) return; const nm = $('myBkPickName').value, ks = [...PICK]; PICK = null; save(l => setGroup(l, ks, nm)); };
    if ($('myBkShowHidden')) $('myBkShowHidden').onclick = () => { SHOW_HIDDEN = !SHOW_HIDDEN; paint(); };
    if (A().onRefresh) A().onRefresh.push(() => refresh());
    if (g.AFPBasketPerf && g.AFPBasketPerf.load) g.AFPBasketPerf.load().then(() => paint()).catch(() => {});
    setInterval(refresh, 60000);
    refresh();
  }
  if (g.AFP_VIEW === 'baskets') { if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init); else init(); }
})(typeof window !== 'undefined' ? window : globalThis);
