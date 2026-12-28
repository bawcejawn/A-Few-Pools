// Baskets on chain (contracts/baskets, address in POOLS_CONFIG.baskets): Baskets saved in your wallet, Sponsored Baskets,
// the sponsor form, your own waiting requests, and the owner's approve / refuse list. Reads come from the contract;
// every transaction is shown in the review box first and signed in your wallet. The Rebalance panel (js/rebalance.js)
// shows the Baskets: one only appears there when every token is official or on KoinDX's list (AB-003).
(() => {
  const CFG = Object.assign({}, window.POOLS_CONFIG || {}, window.POOLS_CONFIG_OVERRIDE || {});
  const ID = CFG.baskets;
  const $ = id => document.getElementById(id);
  const A = () => window.AFP, R = () => window.AFPRebalance;
  const esc = s => String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const MAX_SAVED = 10, PAGE = 25;
  const DAY = 86400000;
  let spScrolled = false;
  // unread: how many entries of a list could not be read (skipped, the rest still shows); failed: reads that gave nothing
  let C = null, S = { settings: null, sponsored: [], waiting: [], wallet: [], who: null, at: 0, unread: {}, failed: {} }, loading = null, queued = null;

  const vusdt = () => (((window.OFFICIAL_TOKENS || {}).koinos || []).find(t => t.sym === 'vUSDT') || {}).id;
  const money = v => A().fmt(A().fromRaw(BigInt(v || 0), 8), 2);
  const mixText = b => ((b && b.entries) || []).map(e => `${R() ? R().symOf(e.token) : String(e.token).slice(0, 6)} ${(Number(e.bps) || 0) / 100}%`).join(' · ');
  const rowsOf = b => (b && Array.isArray(b.entries) ? b.entries : []).map(e => ({ to: String(e.token), pct: String((Number(e.bps) || 0) / 100) }));
  // a read that never answers counts as failed after 15 seconds
  const READ_MS = 15000;
  const call = async (fn, args = {}) => {
    let t; const late = new Promise((_, no) => { t = setTimeout(() => no(Object.assign(new Error('the node did not answer in time'), { late: true })), READ_MS); });
    try { return (await Promise.race([C.functions[fn](args), late])).result || {}; } finally { clearTimeout(t); }
  };
  // every entry of a paged list (at most 100 entries, 25 per read). A page that can't be read is read again one entry at
  // a time, so an entry that can't be read is skipped and counted instead of hiding the rest.
  async function all(fn, had) { // had: how many entries the last good read had
    const out = [], seen = new Set(); let total = 1, unread = 0;
    const add = list => { for (const r of list) if (!seen.has(String(r.id))) { seen.add(String(r.id)); out.push(r); } };
    for (let off = 0; off < total && off < 200; off += PAGE) {
      let r = null;
      try { r = await call(fn, { offset: off, limit: PAGE }); } catch (e) { if (e.late) throw e; console.warn('baskets', fn, off, e); }
      if (r) { total = Number(r.total || 0); add(r.requests || []); if (!(r.requests || []).length) break; continue; }
      // past the end nothing is read but the count: if that fails too, the whole list can't be read
      total = Number((await call(fn, { offset: 1000000, limit: 1 })).total || 0);
      const places = []; for (let i = off; i < Math.min(total, off + PAGE); i++) places.push(i);
      for (let i = 0; i < places.length; i += 5) {
        const got = await Promise.allSettled(places.slice(i, i + 5).map(async n => { const one = () => call(fn, { offset: n, limit: 1 }); try { return await one(); } catch (e) { if (e.late) throw e; return one(); } }));
        for (const g of got) { if (g.status === 'fulfilled') add(g.value.requests || []); else if (g.reason && g.reason.late) throw g.reason; else unread++; }
      }
    }
    if (unread && !out.length && (unread > 1 || had)) throw new Error('no entry could be read'); // a busy node: keep the last good list
    return { list: out, unread };
  }
  // a forced load waits for a read already running, then reads again, so a review never shows a price older than now; all
  // that ask meanwhile share that one, so only one load ever runs (and S.who can't change under it)
  async function load(force) {
    if (!C) return;
    if (loading) {
      if (!force) return loading;
      return queued || (queued = loading.then(() => { queued = null; return load(true); }));
    }
    const who = A().wallet || null;
    if (!force && who === S.who && Date.now() - S.at < 60000) return;
    loading = (async () => {
      // four separate reads, each shown as soon as it is in: one that fails or is slow keeps what it showed before and
      // never hides or holds up the others
      if (who !== S.who) S = { ...S, wallet: [], who, at: 0 }; // never another wallet's Baskets
      S = { ...S, pending: { sponsored: !(S.listAt || {}).sponsored, waiting: !(S.listAt || {}).waiting } }; // nothing known yet
      const part = async (name, read, take) => {
        let v = null, failed = false;
        try { v = await read(); } catch (e) { console.warn('baskets', name, e); failed = true; }
        S = { ...S, ...(failed ? {} : take(v)), failed: { ...S.failed, [name]: failed }, pending: { ...S.pending, [name]: false } };
        try { paint(); } catch (e) { console.warn('baskets', 'paint', e); }
      };
      // a list with an unreadable entry takes many reads: every 10 minutes is enough unless the person just did something
      const list = (name, fn) => (!force && (S.unread || {})[name] && !(S.failed || {})[name] && Date.now() - ((S.listAt || {})[name] || 0) < 600000 ? null
        : part(name, () => all(fn, S[name].length), v => ({ [name]: v.list, unread: { ...S.unread, [name]: v.unread }, listAt: { ...S.listAt, [name]: Date.now() } })));
      await Promise.all([
        part('settings', () => call('get_settings'), v => ({ settings: v })),
        list('sponsored', 'get_sponsored'), list('waiting', 'get_waiting'),
        part('wallet', () => (who ? call('get_baskets', { value: who }) : Promise.resolve({})), v => ({ wallet: v.baskets || [] })),
      ]);
      S = { ...S, at: Date.now() };
    })().finally(() => { loading = null; });
    return loading;
  }
  // a request the site would never show (a token that is not official or on KoinDX's list: anyone can call the contract
  // directly): the owner list says so, and approving it is refused here, so its payment is not taken for nothing
  const shownOk = b => !!b && Array.isArray(b.entries) && b.entries.length > 0 && b.entries.every(e => R().tradable(String(e.token)));

  // ---------- what the Rebalance panel shows ----------
  function source() {
    const now = Date.now();
    const sp = S.sponsored.filter(r => r.basket && Number(r.end) > now).map(r => ({ key: 's' + String(r.id).replace(/\D/g, '').slice(0, 15), kind: 'sponsored', name: String(r.basket.name || '').slice(0, 40), start: Number(r.start), end: Number(r.end),
      note: `Sponsored · ${Math.max(1, Math.ceil((Number(r.end) - now) / DAY))} days left`, rows: rowsOf(r.basket) }));
    const w = S.who && S.who === A().wallet ? S.wallet.filter(x => x.basket).map(x => ({ key: 'w' + Number(x.slot), kind: 'wallet', name: String(x.basket.name || '').slice(0, 40), rows: rowsOf(x.basket), onDelete: () => del(Number(x.slot), String(x.basket.name || '')) })) : [];
    return [...sp, ...w];
  }

  // ---------- your mix -> a Basket the contract accepts ----------
  function current() {
    const why = R().problems(); if (why) throw new Error(why + '.');
    const name = R().name(); if (!name) throw new Error('Pick a Basket above, or type a name for your mix in the box next to "Save as my Basket".');
    if (new TextEncoder().encode(name).length > 40) throw new Error('Use a shorter name (40 letters at most).');
    const mix = R().mix();
    if (mix.some(m => !R().tradable(m.to))) throw new Error('Only official tokens and tokens on KoinDX\'s list can be saved or sponsored (others would never be shown).');
    if (mix.reduce((t, m) => t + m.bps, 0) !== 10000) throw new Error('The percentages must add up to exactly 100%.');
    return { name, entries: mix.map(m => ({ token: m.to, bps: m.bps })) };
  }

  async function saveWallet() {
    if (!(await A().ensureConnected())) return;
    const b = current();
    await load(true);
    if ((S.failed || {}).wallet || S.who !== A().wallet) throw new Error('Could not read the Baskets saved in your wallet, so nothing was sent. Try again in a moment.'); // else it could replace one of them
    const used = S.wallet.filter(x => x.basket);
    const same = used.find(x => x.basket.name === b.name);
    let slot = same ? Number(same.slot) : [...Array(MAX_SAVED).keys()].find(i => !used.some(x => Number(x.slot) === i));
    if (slot === undefined) throw new Error(`Your wallet already holds ${MAX_SAVED} Baskets. Delete one first (the × on it).`);
    const ok = await A().review({ title: same ? 'Replace a Basket in your wallet' : 'Save a Basket to your wallet', intro: 'Stored on chain for this wallet, so it shows on any device where you connect it. Uses a little mana; no fee and no tokens move.',
      rows: [['Name', String(b.name)], ['Mix', String(mixText(b))], ['Place', `${slot + 1} of ${MAX_SAVED}`]] });
    if (!ok) return;
    await A().send([await A().op(C, 'save_basket', { owner: A().wallet, slot, basket: b })], 'Save Basket ' + b.name);
    await load(true);
  }
  async function del(slot, name) {
    if (!(await A().ensureConnected())) return;
    if (!(await A().review({ title: 'Delete a Basket from your wallet', intro: 'Only removes the saved mix. No tokens move.', rows: [['Name', String(name)], ['Place', `${slot + 1} of ${MAX_SAVED}`]] }))) return;
    await A().send([await A().op(C, 'delete_basket', { owner: A().wallet, slot })], 'Delete Basket ' + name);
    await load(true);
  }

  // ---------- sponsoring ----------
  // The page approves EXACTLY price x weeks + request fee for the Baskets contract, read from the contract just before
  // the review, and passes the same total as max_pay: if the owner changes the price meanwhile, the chain refuses it.
  async function sponsor() {
    if (!(await A().ensureConnected())) return;
    await A().upgradeCheck('baskets'); // AB-099: no sponsor payment while a Baskets upgrade is announced
    const b = current();
    const weeks = Number($('bkWeeks').value); if (![1, 2, 4].includes(weeks)) throw new Error('Pick 1, 2 or 4 weeks.');
    await load(true);
    if ((S.failed || {}).settings) throw new Error('Could not read the price. Nothing was sent.');
    const st = S.settings || {};
    if (!st.pay_token || st.pay_token !== vusdt()) throw new Error('The Baskets contract does not take vUSDT right now. Nothing was sent.');
    const pay = BigInt(st.price_per_week || 0) * BigInt(weeks), fee = BigInt(st.request_fee || 0), total = pay + fee;
    if (!(pay > 0n)) throw new Error('Could not read the price. Nothing was sent.');
    const bal = await (async () => { try { return BigInt((await new Contract({ id: st.pay_token, abi: TOKEN_ABI, provider: A().provider }).functions.balance_of({ owner: A().wallet })).result?.value || 0); } catch (e) { return null; } })();
    if (bal !== null && bal < total) throw new Error(`You need ${money(total)} vUSDT for this (you have ${money(bal)}).`);
    const ok = await A().review({ title: 'Sponsor this mix', intro: 'The weekly price waits in the Baskets contract until A Few Pools decides. Approved: it is shown for the weeks you paid, from that moment. Refused, or withdrawn by you while it waits: the weekly price comes back. The request fee is not refunded.',
      rows: [['Name', String(b.name)], ['Mix', String(mixText(b))], ['Weeks', String(weeks)], ['Weekly price', `${money(st.price_per_week)} vUSDT × ${weeks} = ${money(pay)} vUSDT (refundable)`], ['Request fee', `${money(fee)} vUSDT (kept)`], ['Total now', `${money(total)} vUSDT`]] });
    if (!ok) return;
    A().addAbi(st.pay_token);
    const tc = new Contract({ id: st.pay_token, abi: TOKEN_ABI, provider: A().provider });
    await A().send([
      await A().op(tc, 'approve', { owner: A().wallet, spender: ID, value: total.toString() }),
      await A().op(C, 'request_sponsor', { sponsor: A().wallet, basket: b, weeks, max_pay: total.toString() }),
    ], 'Sponsor Basket ' + b.name);
    await load(true);
  }
  async function withdraw(id) {
    if (!(await A().ensureConnected())) return;
    const r = S.waiting.find(x => String(x.id) === String(id) && x.sponsor === A().wallet); if (!r) throw new Error('That request is no longer waiting.');
    if (!(await A().review({ title: 'Withdraw your sponsor request', intro: 'The weekly price comes back to this wallet. The request fee is not refunded.', rows: [['Name', String(r.basket.name)], ['Back to you', `${money(r.paid)} vUSDT`]] }))) return;
    await A().send([await A().op(C, 'withdraw_sponsor', { id: String(r.id) })], 'Withdraw sponsor request');
    await load(true);
  }
  async function decide(id, yes) {
    if (!(await A().ensureConnected())) return;
    if (A().wallet !== (S.settings || {}).owner) throw new Error('Only the owner wallet decides.');
    const r = S.waiting.find(x => String(x.id) === String(id)); if (!r) throw new Error('That request is no longer waiting.');
    if (yes && !shownOk(r.basket)) throw new Error('This Basket has a token that is not official or on KoinDX\'s list, so the site would never show it. Refuse it instead (the sponsor gets the weekly price back).');
    const ok = await A().review({ title: yes ? 'Approve a Sponsored Basket' : 'Refuse a Sponsored Basket',
      intro: yes ? `It is shown to everyone from now for ${r.weeks} week${r.weeks > 1 ? 's' : ''}; its payment goes to the fee wallet.` : 'Its weekly price goes back to the sponsor (the request fee stays).',
      rows: [['Name', String(r.basket.name)], ['Mix', String(mixText(r.basket))], ['Sponsor', String(r.sponsor)], ['Paid', `${money(r.paid)} vUSDT for ${r.weeks} week${r.weeks > 1 ? 's' : ''}`]],
      warn: yes ? 'Check the name and every token before approving: it is shown on the site with A Few Pools\' name on the page.' : '' });
    if (!ok) return;
    await A().send([await A().op(C, yes ? 'approve_sponsor' : 'refuse_sponsor', { id: String(r.id) })], (yes ? 'Approve' : 'Refuse') + ' Sponsored Basket');
    await load(true);
  }

  // ---------- painting ----------
  function paint() {
    if (!document) return; // the page was closed while a read was running (CI tears the test page down mid-read)
    if (R()) R().repaint();
    const who = A().wallet, st = S.settings || {}, unread = (S.unread || {}).waiting || 0, waitingAll = S.waiting.length + unread, spAll = S.sponsored.length + ((S.unread || {}).sponsored || 0);
    if ($('bkSaveW')) $('bkSaveW').hidden = !C;
    if ($('bkSponsor')) $('bkSponsor').hidden = !C || !st.owner;
    if ($('bkCost') && st.price_per_week) {
      const w = Number($('bkWeeks').value) || 1;
      const full = waitingAll >= 100;
      $('bkCost').textContent = `${money(BigInt(st.price_per_week) * BigInt(w))} vUSDT for ${w} week${w > 1 ? 's' : ''} (refunded if refused) + ${money(st.request_fee)} vUSDT request fee (kept). ${(S.failed || {}).sponsored || (S.pending || {}).sponsored ? '' : `${spAll} of ${Number(st.max_active) || 0} places in use.`}${full ? ' The waiting list is full right now: try later.' : ''}`;
    }
    // "Sponsor a Basket" on the Baskets page links to ./?view=rebalance#bkSponsor: the form shows once the contract is read
    if (!spScrolled && typeof location !== 'undefined' && location.hash === '#bkSponsor' && $('bkSponsor') && !$('bkSponsor').hidden) { spScrolled = true; $('bkSponsor').scrollIntoView({ block: 'start' }); }
    const minew = who ? S.waiting.filter(r => r.sponsor === who) : [];
    if ($('bkMine')) $('bkMine').innerHTML = minew.length ? '<table><tbody>' + minew.map(r => `<tr><td>${esc(r.basket.name)}</td><td>${esc(mixText(r.basket))}</td><td>waiting · ${money(r.paid)} vUSDT</td><td><button type="button" class="btn small" data-wd="${esc(r.id)}">Withdraw</button></td></tr>`).join('') + '</tbody></table>' : '';
    const owner = !!who && who === st.owner;
    if ($('bkOwner')) {
      $('bkOwner').hidden = !C || !owner;
      $('bkOwnerNow').textContent = `${(S.pending || {}).waiting ? '…' : waitingAll} waiting${unread ? ` (${unread} can't be read, so not listed)` : ''}${(S.failed || {}).waiting ? ' (the list could not be read just now)' : ''} · ${(S.pending || {}).sponsored ? '…' : spAll} of ${Number(st.max_active) || 0} shown now · price ${money(st.price_per_week)} vUSDT a week, request fee ${money(st.request_fee)}.`;
      $('bkWaitBody').innerHTML = S.waiting.length ? S.waiting.map(r => `<tr><td>${esc(r.basket.name)}<br><small class="mute">${esc(mixText(r.basket))}</small></td><td>${r.weeks} wk · ${money(r.paid)} vUSDT<br><small class="mute">${esc(A().short ? A().short(r.sponsor) : r.sponsor)}</small></td><td>${shownOk(r.basket) ? `<button type="button" class="btn small" data-ok="${esc(r.id)}">Approve</button> ` : '<small class="mute">Never shown (unlisted token): refuse it.</small><br>'}<button type="button" class="btn small" data-no="${esc(r.id)}">Refuse</button></td></tr>`).join('')
        : '<tr><td class="empty">' + ((S.pending || {}).waiting ? 'Loading…' : (S.failed || {}).waiting ? 'Could not read the waiting requests. Try again in a moment.' : unread ? 'No other requests waiting.' : 'No requests waiting.') + '</td></tr>';
    }
  }

  function init() {
    if (!ID || !window.BASKETS_ABI || !$('rebalance')) return;
    if (!window.AFP || !window.AFPRebalance || !window.OFFICIAL_TOKENS) return setTimeout(init, 300);
    C = new Contract({ id: ID, abi: JSON.parse(JSON.stringify(window.BASKETS_ABI)), provider: A().provider });
    R().addSource(source);
    $('bkSaveW').onclick = A().guarded(saveWallet);
    $('bkGo').onclick = A().guarded(sponsor);
    $('bkWeeks').onchange = paint;
    $('bkMine').onclick = e => { const b = e.target.closest('button[data-wd]'); if (b) A().guarded(withdraw)(b.dataset.wd); };
    $('bkWaitBody').onclick = e => { const b = e.target.closest('button[data-ok],button[data-no]'); if (b) A().guarded(decide)(b.dataset.ok || b.dataset.no, !!b.dataset.ok); };
    if (A().onRefresh) A().onRefresh.push(() => { if ((A().wallet || null) !== S.who) load(true); });
    setInterval(() => load(false), 60000);
    load(true);
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init); else init();
  if (window.AFP_TEST === true) window.AFPBasketsTest = { source, current, rowsOf, set: s => { S = Object.assign(S, s); }, get: () => S, sponsor: () => sponsor(), decide: (id, y) => decide(id, y), withdraw: id => withdraw(id), saveWallet: () => saveWallet(), load: f => load(f), paint: () => paint(), setC: c => { C = c; } };
})();
