// Rebalance (idea #7): put one starting token into up to 10 target tokens at the percentages you choose, or pick a
// ready-made Basket. Every leg is priced after the legs before it have moved the pools they share (AFPSwapEngine in
// swap.js), so the plan you see is the plan that is sent. Koinos limits how much one transaction can do, so the legs
// go in as few transactions as fit (about 4 swaps each); you confirm once here, then sign each one in your wallet.
(() => {
  const $ = id => document.getElementById(id);
  const A = () => window.AFP, E = () => window.AFPSwapEngine;
  const esc = s => String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const MAX_TARGETS = 10;
  const SEGS_PER_TX = 4; // swaps per transaction: ~8 KOIN of mana and well inside Koinos's per-transaction limits
  // measured on mainnet (2026-12-03): approve + swap ~2.8 KOIN of mana, each further one ~1.5 KOIN; kept on the high side
  const manaFor = (segs, fee) => 1.5 + 1.8 * segs + 0.5 * (+fee || 0); // fee: true, or how many fee transfers
  const OFF = () => ((window.OFFICIAL_TOKENS || {}).koinos || []);
  const idOf = sym => (OFF().find(t => t.sym === sym) || {}).id;
  const isOff = id => OFF().some(t => t.id === id);
  // Ready-made mixes. Simple starting points, not advice: every Basket can be edited before anything is sent.
  const BASKETS = [
    { key: 'core', name: 'Koinos core', note: 'KOIN and VHP, the two native tokens', mix: [['KOIN', 60], ['VHP', 40]] },
    { key: 'dollar', name: 'Dollar stable', note: 'Both bridged dollars, half each', mix: [['vUSDT', 50], ['vUSDC', 50]] },
    { key: 'balanced', name: 'Balanced', note: 'KOIN, ETH and dollars', mix: [['KOIN', 40], ['vETH', 20], ['vUSDT', 20], ['vUSDC', 20]] },
    { key: 'producer', name: 'Producer', note: 'Mostly VHP, for block production', mix: [['VHP', 70], ['KOIN', 30]] },
    // RLE and KOINDX are on our official list since 2026-12-05 (js/official-tokens.js; both can be minted), so they are
    // named by their symbols.
    { key: 'alt', name: 'AltKoins', note: 'Koinos community tokens: higher risk', mix: [['UP', 50], ['RLE', 30], ['KOINDX', 20]] },
  ];
  let FROM = null, ROWS = [], PLAN = null, seq = 0, timer = null, BUSY = false;

  // ---------- inputs ----------
  const tok = id => E().tok(id);
  const dec = id => tok(id).dec;
  const pctBps = v => { const x = parseFloat(String(v).replace(',', '.')); return x > 0 && x <= 100 ? Math.round(x * 100) : 0; };
  const total = () => ROWS.reduce((s, r) => s + pctBps(r.pct), 0);
  // "Balance the rest": locked targets keep their %, the rest of 100% is shared evenly by the unlocked ones.
  // Returns the new rows (same order) or a plain-language reason it can't.
  function balanceRest(rows) {
    const free = rows.filter(r => !r.lock);
    if (!free.length) return { err: 'Every target is locked. Untick a lock so there is something to fill.' };
    const kept = rows.filter(r => r.lock).reduce((t, r) => t + pctBps(r.pct), 0);
    if (rows.some(r => r.lock && !pctBps(r.pct))) return { err: 'A locked target needs a percentage between 0.01 and 100. Fix it or untick its lock.' };
    const left = 10000 - kept;
    if (left < free.length) return { err: left < 0 ? `The locked targets already add up to ${kept / 100}%, more than 100%.` : `The locked targets leave ${left / 100}%, too little to share. Lower one or remove a target.` };
    const base = Math.floor(left / free.length); let k = 0;
    return { rows: rows.map(r => r.lock ? { ...r } : { ...r, pct: String((++k === free.length ? left - base * (free.length - 1) : base) / 100) }) };
  }
  function choices() {
    // official tokens first, then the rest of KoinDX's token list; never a token that isn't on a list (AB-003)
    const all = E().tokens().filter(t => t.listed);
    const off = OFF().map(o => all.find(t => t.id === o.id) || { id: o.id, sym: o.sym, dec: o.dec, listed: true });
    const rest = all.filter(t => !isOff(t.id)).sort((a, b) => a.sym.localeCompare(b.sym));
    // tokens this browser's user pasted by address: targets only, always with their safety card (never a middle hop)
    // (plus a token from a ready-made Basket that is off the lists, so its row can show it)
    const pasted = E().tokens().filter(t => !t.listed && !isOff(t.id) && (E().isCustom(t.id) || (REVIEWED.has(t.id) && ROWS.some(r => r.to === t.id))));
    return { off, rest, pasted };
  }
  // a target's name on every summary: an unlisted token also shows its address, since it can call itself anything
  const label = id => { const t = tok(id); return isOff(id) || t.listed ? t.sym : `${t.sym} (unlisted ${id.slice(0, 6)}…${id.slice(-4)})`; };
  const isPasted = id => !isOff(id) && !E().tok(id).listed && E().isCustom(id);
  function options(sel, { targets = true } = {}) {
    const { off, rest, pasted } = choices();
    const o = t => `<option value="${esc(t.id)}"${t.id === sel ? ' selected' : ''}>${esc(t.sym)}${isOff(t.id) ? '' : ' · ' + esc(t.id.slice(0, 5)) + '…'}</option>`;
    const p = targets ? pasted : [];
    return `<optgroup label="Official">${off.map(o).join('')}</optgroup>` + (rest.length ? `<optgroup label="Other KoinDX tokens">${rest.map(o).join('')}</optgroup>` : '')
      + (p.length ? `<optgroup label="Unlisted (check them)">${p.map(t => `<option value="${esc(t.id)}"${t.id === sel ? ' selected' : ''}>${esc(t.sym)} · unlisted · ${esc(t.id.slice(0, 6))}…${esc(t.id.slice(-4))}</option>`).join('')}</optgroup>` : '');
  }
  // a pasted target: look it up on chain and add it as a new row (or fill the last empty row)
  async function addAddress() {
    if (BUSY) return;
    if (ROWS.length >= MAX_TARGETS) return say(`Up to ${MAX_TARGETS} targets.`);
    const t = await E().addCustom($('rbAddr').value);
    if (BUSY) return; // a rebalance started while the token was being looked up: leave the locked panel alone
    if (ROWS.length >= MAX_TARGETS) return say(`Up to ${MAX_TARGETS} targets.`);
    if (ROWS.some(r => r.to === t.id)) return say(`${t.sym} is already a target.`);
    ROWS.push({ to: t.id, pct: '' }); $('rbAddr').value = '';
    clearBasket(); paintRows(); schedule();
    say(isOff(t.id) || t.listed ? `Added ${t.sym}.` : `Added ${t.sym} (${t.id}). It is not on a token list: read its safety card before you send.`);
  }
  // the safety card of every unlisted target, plus the "I checked" tick that sending needs
  const unlistedTargets = () => ROWS.map(r => r.to).filter(id => !isOff(id) && !E().tok(id).listed);
  let safetyKey = null;
  function paintSafety() {
    const ids = unlistedTargets(), box = $('rbSafety'); if (!box) return;
    if (ids.join() === safetyKey) return; // same tokens: keep the card and the user's tick as they are
    safetyKey = ids.join();
    let h = ''; try { h = ids.length ? E().safetyHtml(ids) : ''; } catch (e) { h = ''; }
    box.hidden = !ids.length;
    box.innerHTML = ids.length ? h + `<label class="rbOkL"><input type="checkbox" id="rbOk"> I checked ${ids.length > 1 ? 'these addresses' : 'this address'} myself and trust ${ids.length > 1 ? 'these contracts' : 'this contract'}. Anyone can create a token with any name, and an unlisted token's own code runs inside the transaction you sign: a malicious one could take other tokens from your wallet.</label>` : '';
    const ok = $('rbOk'); if (ok) ok.onchange = () => schedule();
  }
  // ---------- your own Baskets (this browser only) and share links (official tokens only) ----------
  const MINE_KEY = 'afp.rbBaskets', MAX_MINE = 10;
  const ADDR = /^1[1-9A-HJ-NP-Za-km-z]{25,40}$/;
  // a saved Basket is only used if it is well-formed: a name, 1-10 different token addresses, percentages summing to 100
  const validMix = mix => Array.isArray(mix) && mix.length >= 1 && mix.length <= MAX_TARGETS
    && mix.every(m => Array.isArray(m) && typeof m[0] === 'string' && ADDR.test(m[0]) && pctBps(m[1]) > 0)
    && new Set(mix.map(m => m[0])).size === mix.length && mix.reduce((t, m) => t + pctBps(m[1]), 0) === 10000;
  function mine() {
    let list = []; try { list = JSON.parse(localStorage.getItem(MINE_KEY) || '[]'); } catch (e) {}
    return (Array.isArray(list) ? list : []).filter(b => b && typeof b.name === 'string' && b.name.trim() && b.name.length <= 40 && validMix(b.mix)).slice(0, MAX_MINE);
  }
  const saveMine = list => { try { localStorage.setItem(MINE_KEY, JSON.stringify(list)); return true; } catch (e) { return false; } };
  // share link: ?rb=KOIN:60,VHP:40 (symbols of official tokens only, so a link can never pick a look-alike token)
  function parseShare(q) {
    if (typeof q !== 'string' || q.length > 300) return null;
    const parts = q.split(','), rows = [];
    for (const p of parts) {
      const m = /^([A-Za-z0-9]{1,12}):(\d{1,3}(?:\.\d{1,2})?)$/.exec(p.trim()); if (!m) return null;
      const id = idOf(m[1]); if (!id || !pctBps(m[2])) return null;
      rows.push({ to: id, pct: m[2] });
    }
    if (!rows.length || rows.length > MAX_TARGETS || new Set(rows.map(r => r.to)).size !== rows.length) return null;
    return rows.reduce((t, r) => t + pctBps(r.pct), 0) === 10000 ? rows : null;
  }
  function shareLink(rows) {
    if (!rows.length || rows.some(r => !isOff(r.to))) return '';
    const q = rows.map(r => `${OFF().find(t => t.id === r.to).sym}:${pctBps(r.pct) / 100}`).join(',');
    return `${location.origin}${location.pathname.replace(/index\.html$/, '')}?view=rebalance&rb=${encodeURIComponent(q).replace(/%3A/g, ':').replace(/%2C/g, ',')}#rebalance`;
  }
  // A Basket entry is an official symbol ('KOIN') or a token pinned by address ({ sym, id }) that must be on KoinDX's list
  // right now (never a raw unlisted token, AB-003). A ready-made Basket missing any token is not shown at all.
  // A token we checked ourselves ({ reviewed: true }) may be off the lists, but must be known from a KoinDX pool (so it
  // has a route) and still shows its safety card and needs the "I checked" tick, like a pasted token.
  const known = id => E().tokens().find(t => t.id === id);
  const basketId = e => {
    if (typeof e === 'string') return idOf(e);
    if (!e || !ADDR.test(e.id) || isOff(e.id)) return undefined;
    const t = known(e.id);
    // the symbol must match too, so a wrong address can't show some other token under this Basket's name
    return t && t.sym === e.sym && (t.listed || e.reviewed === true) ? e.id : undefined;
  };
  const REVIEWED = new Set(BASKETS.flatMap(b => b.mix.map(([e]) => e && e.reviewed === true ? e.id : null)).filter(Boolean));
  const readyRows = b => { const rows = b.mix.map(([e, pct]) => ({ to: basketId(e), pct: String(pct) })); return rows.every(r => r.to) ? rows : []; };
  // Baskets from other places (js/baskets.js: sponsored Baskets and the ones saved in the wallet, read from the Baskets
  // contract). Their tokens can be anything a wallet stored, so one is shown only when EVERY token is official or on
  // KoinDX's list right now (AB-003): no pasted or reviewed exceptions for them.
  const SOURCES = [];
  const listedNow = () => new Set(E().tokens().filter(t => t.listed).map(t => t.id));
  const outside = () => { const ok = listedNow(); return SOURCES.flatMap(f => { try { return f() || []; } catch (e) { return []; } })
    .filter(b => b && /^[sw]\d+$/.test(b.key) && typeof b.name === 'string' && Array.isArray(b.rows) && b.rows.length && b.rows.length <= MAX_TARGETS
      && b.rows.every(r => isOff(r.to) || ok.has(r.to)) && b.rows.reduce((t, r) => t + pctBps(r.pct), 0) === 10000); };
  const allBaskets = () => [...BASKETS.map(b => ({ ...b, kind: 'ours', rows: readyRows(b) })).filter(b => b.rows.length),
    ...outside(),
    ...mine().map((b, i) => ({ key: 'm' + i, name: b.name, mine: true, kind: 'mine', rows: b.mix.map(([id, pct]) => ({ to: id, pct: String(pct) })) }))];
  // browsing: with up to 100 sponsored Baskets plus your own, the grid shows 12 at a time with tabs, a search, a token
  // filter and a sort. Nothing here sends anything: picking a Basket only fills the targets.
  const BROWSE = { tab: 'all', q: '', tok: '', sort: 'default', shown: 12 };
  const symOf = id => { const listed = listedNow();
    // a token that is neither official nor on a list is shown as "unlisted", never by a name it gave itself
    return (OFF().find(t => t.id === id) || {}).sym || (listed.has(id) ? tok(id).sym : (isPasted(id) || REVIEWED.has(id) ? tok(id).sym + ' (unlisted)' : 'unlisted ' + id.slice(0, 5) + '…')); };
  const shareOf = (b, id) => { const r = b.rows.find(x => x.to === id); return r ? pctBps(r.pct) : 0; };
  // "Best last 30 days" (Baskets page, js/basket-perf.js): a Basket with no figure goes last
  const perf30 = b => { const x = window.AFPBasketPerf ? window.AFPBasketPerf.perf(b.rows, 30) : null; return x == null ? -1e9 : x; };
  function browse(list) {
    const q = BROWSE.q.trim().toLowerCase();
    let out = list.filter(b => BROWSE.tab === 'all' || b.kind === BROWSE.tab || (BROWSE.tab === 'mine' && b.kind === 'wallet'));
    if (BROWSE.tok) out = out.filter(b => shareOf(b, BROWSE.tok) > 0);
    if (q) out = out.filter(b => b.name.toLowerCase().includes(q) || b.rows.some(r => symOf(r.to).toLowerCase().includes(q)));
    const by = { newest: (a, b) => (b.start || 0) - (a.start || 0), timeLeft: (a, b) => (b.end || 0) - (a.end || 0), fewest: (a, b) => a.rows.length - b.rows.length, share: (a, b) => shareOf(b, BROWSE.tok) - shareOf(a, BROWSE.tok),
      best30: (a, b) => perf30(b) - perf30(a) }[BROWSE.sort];
    return by ? out.map((b, i) => [b, i]).sort((x, y) => by(x[0], y[0]) || x[1] - y[1]).map(x => x[0]) : out;
  }
  // The Baskets page (?view=baskets) shows this grid on its own as a shop window: tapping a Basket opens the Rebalance
  // view with ?bk=<key>, which fills that Basket in once it is shown (sponsored and wallet ones load a moment later).
  const SHOP = window.AFP_VIEW === 'baskets';
  const KEY_OK = /^[a-z0-9]{1,20}$/i;
  let WANT = null;
  function wanted() {
    if (!WANT || !allBaskets().some(b => b.key === WANT)) return;
    const gone = useBasket(WANT);
    if (!gone) say('Basket filled in from the Baskets page. Enter how much you start with, then check the review. Nothing is sent until you confirm.');
    const g = document.querySelector('#rebalance .rbGrid'); if (g && g.scrollIntoView) g.scrollIntoView({ block: 'start' });
  }
  // how the mix did (7 and 30 days vs holding KOIN): only numbers and fixed text, shown on the Baskets page only
  const perfLine = b => (SHOP && window.AFPBasketPerf ? window.AFPBasketPerf.html(b.rows) : '');
  const NOTE = { mine: 'Your Basket (saved in this browser)', wallet: 'Your Basket (saved in your wallet)' };
  function paintBaskets() {
    const all = allBaskets(), list = browse(all), on = (document.querySelector('#rbBaskets button.on') || {}).dataset;
    if ($('rbTokF')) {
      const ids = [...new Set(all.flatMap(b => b.rows.map(r => r.to)))].sort((a, b) => symOf(a).localeCompare(symOf(b)));
      if (BROWSE.tok && !ids.includes(BROWSE.tok)) BROWSE.tok = '';
      $('rbTokF').innerHTML = '<option value="">Any token</option>' + ids.map(id => `<option value="${esc(id)}"${id === BROWSE.tok ? ' selected' : ''}>${esc(symOf(id))}</option>`).join('');
      $('rbSortF').querySelector('[value=share]').disabled = !BROWSE.tok;
      if (!BROWSE.tok && BROWSE.sort === 'share') { BROWSE.sort = 'default'; $('rbSortF').value = 'default'; }
      document.querySelectorAll('#rbTabs button').forEach(x => x.setAttribute('aria-pressed', String(x.dataset.tab === BROWSE.tab)));
    }
    const shown = list.slice(0, BROWSE.shown);
    $('rbBaskets').innerHTML = shown.map(b => `<div class="rbB"><button type="button" data-b="${esc(b.key)}"${on && on.b === b.key ? ' class="on"' : ''}><b>${esc(b.name)}</b><small>${b.rows.map(r => `${esc(symOf(r.to))} ${pctBps(r.pct) / 100}%`).join(' · ')}</small><small class="mute">${esc(NOTE[b.kind] || b.note || '')}</small>${perfLine(b)}<small class="bkBuy">Buy this Basket</small></button>${b.mine || b.onDelete ? `<button type="button" class="rbBDel" data-del="${esc(b.key)}" aria-label="Delete ${esc(b.name)}">×</button>` : ''}</div>`).join('')
      || '<p class="status small">No Basket matches. Clear the search or pick another tab.</p>';
    if ($('rbMoreB')) { $('rbMoreB').hidden = list.length <= BROWSE.shown; $('rbMoreB').textContent = `Show more (${list.length - shown.length} more)`; }
    wanted();
  }
  function useBasket(key) {
    const b = allBaskets().find(x => x.key === key); if (!b) return;
    WANT = null; // picking a Basket replaces one still waiting from the Baskets page
    // a saved Basket can only hold tokens that are still on a token list (AB-003)
    const ok = new Set(E().tokens().filter(t => t.listed).map(t => t.id));
    // ...or that this user pasted themselves in this browser (shown with its safety card and the "I checked" tick)
    // ...or that a ready-made Basket names and we checked (REVIEWED, still with its safety card and tick)
    ROWS = b.rows.filter(r => r.to && (isOff(r.to) || ok.has(r.to) || (b.kind === 'mine' && isPasted(r.to)) || (b.kind === 'ours' && REVIEWED.has(r.to) && known(r.to)))).map(r => ({ ...r }));
    document.querySelectorAll('#rbBaskets button[data-b]').forEach(x => x.classList.toggle('on', x.dataset.b === key));
    // the picked Basket's name goes in the name box, so "Sponsor this mix" and "Save to my wallet" use it straight away
    // (Carl 2026-12-04: sponsoring a saved Basket asked for a name again)
    // only for your own Baskets (this browser or your wallet): a copy of ours or of someone else's starts unnamed
    setAutoName(b.kind === 'mine' || b.kind === 'wallet' ? String(b.name || '').slice(0, 40) : '');
    paintRows(); schedule();
    const gone = b.rows.length - ROWS.length;
    say(gone ? `${gone} token${gone > 1 ? 's' : ''} in this Basket ${gone > 1 ? 'are' : 'is'} no longer on a token list and ${gone > 1 ? 'were' : 'was'} left out. Adjust the percentages before sending.` : '');
    return gone;
  }
  function saveCurrent() {
    const why = problems(); if (why) return say(why + '.');
    const name = ($('rbName').value || '').trim().slice(0, 40); if (!name) return say('Give your Basket a name first.');
    const before = mine(), list = before.filter(b => b.name !== name), replaced = list.length < before.length;
    if (list.length >= MAX_MINE) return say(`You can keep up to ${MAX_MINE} Baskets. Delete one first.`);
    list.push({ name, mix: ROWS.map(r => [r.to, pctBps(r.pct) / 100]) });
    if (!saveMine(list)) return say('This browser would not save it (private mode?).');
    paintBaskets(); // the name stays in the box, so this mix can be sponsored or saved to the wallet right after
    document.querySelectorAll('#rbBaskets button[data-b]').forEach(x => x.classList.toggle('on', x.dataset.b === 'm' + (list.length - 1)));
    say(`${replaced ? 'Replaced' : 'Saved'} "${name}" in this browser.`);
  }
  async function copyShare() {
    const url = shareLink(ROWS);
    if (!url) return say('Share links can only hold official tokens (so a link can never swap you into a look-alike).');
    try { await navigator.clipboard.writeText(url); say('Link copied. Anyone who opens it sees this mix; nothing is sent until they confirm.'); }
    catch (e) { say('Copy this link: ' + url); }
  }
  const say = t => { $('rbNote').textContent = t; };

  // ---------- how your wallet compares with this mix ----------
  function paintRows() {
    $('rbRows').innerHTML = ROWS.map((r, i) => `<div class="rbRow" data-i="${i}">
      <select class="rbTok" aria-label="Target token ${i + 1}">${options(r.to)}</select>
      <span class="rbPctW"><input class="rbPct" inputmode="decimal" aria-label="Percent for target ${i + 1}" value="${esc(r.pct)}" placeholder="0">%</span>
      <label class="rbLock" title="Locked: Balance the rest leaves this % alone"><input type="checkbox" class="rbLockBox" aria-label="Lock the percent for target ${i + 1}"${r.lock ? ' checked' : ''}>🔒<span>Lock</span></label>
      <button type="button" class="rbDel" aria-label="Remove target ${i + 1}">×</button></div>`).join('');
    $('rbAdd').disabled = ROWS.length >= MAX_TARGETS;
    paintTotal();
  }
  function paintTotal() {
    const t = total();
    $('rbTotal').textContent = `Total ${t / 100}%`;
    $('rbTotal').className = 'rbTotal ' + (t === 10000 ? 'ok' : 'bad');
  }
  function problems() {
    if (!ROWS.length) return 'Add a target token or pick a Basket';
    const ids = ROWS.map(r => r.to);
    if (new Set(ids).size !== ids.length) return 'Each token can only be listed once';
    if (ROWS.some(r => !pctBps(r.pct))) return 'Give every target a percentage';
    if (total() !== 10000) return `Percentages must add up to 100% (now ${total() / 100}%)`;
    if (unlistedTargets().length && !($('rbOk') && $('rbOk').checked)) return 'Tick "I checked" under the unlisted token first';
    return '';
  }

  // ---------- the plan ----------
  // legs in the order they are sent: the start token's own share is kept, not swapped
  function legsFor(amt) {
    const t = total(); let given = 0n;
    return ROWS.map((r, i) => {
      const a = i === ROWS.length - 1 ? amt - given : amt * BigInt(pctBps(r.pct)) / BigInt(t);
      given += a; return { to: r.to, pct: pctBps(r.pct), amt: a };
    });
  }
  function batches(plan) {
    const out = []; let cur = [], n = 0;
    for (const l of plan) {
      if (!l.r) continue;
      const s = E().segCount(l.r);
      if (cur.length && n + s > SEGS_PER_TX) { out.push(cur); cur = []; n = 0; }
      cur.push(l); n += s;
    }
    if (cur.length) out.push(cur);
    return out;
  }
  const manaOf = b => manaFor(b.reduce((n, l) => n + E().segCount(l.r), 0), new Set(b.filter(l => l.r.fee).map(l => (l.r.fee.after ? '>' : '<') + l.r.fee.token)).size);
  // the fee per token: in the start token, or (start token not KOIN, VHP, UP, vETH, vUSDT or vUSDC) out of what a leg gets
  const feeText = legs => { const m = new Map(); for (const l of legs) if (l.r && l.r.fee) m.set(l.r.fee.token, (m.get(l.r.fee.token) || 0n) + l.r.fee.feeIn); return [...m].map(([t, v]) => `${fmtAmt(v, t)} ${tok(t).sym}`).join(' + '); };
  const impactOf = l => {
    const r = l.r; if (!r || !r.spot) return 0;
    const exec = A().fromRaw(r.out, dec(l.to)) / A().fromRaw(l.amt, dec(FROM)), spot = r.spot * 10 ** (dec(FROM) - dec(l.to));
    return Math.max(0, (1 - exec / spot) * 100);
  };
  const fmtAmt = (raw, id) => A().fmt(A().fromRaw(raw, dec(id)), 6);
  // display only: worth in the visitor's unit, KOIN or USD (A().val, js/koin-value.js)
  const usdOf = (id, raw) => { try { const t = tok(id), T = A().T[t.sym]; if (!T || T.id !== id) return 0; return A().val(t.sym, A().fromRaw(raw, t.dec)); } catch (e) { return 0; } };

  function schedule() { clearTimeout(timer); PLAN = null; paintSafety(); paintTotal(); paintGo(); timer = setTimeout(quote, 450); }
  async function quote() {
    if (FROM) { try { await E().sureDec(FROM); } catch (e) { console.warn('decimals', e); } }
    const my = ++seq, why = problems(), amt = FROM ? A().toRaw($('rbIn').value || '0', dec(FROM)) : 0n;
    if (why || !(amt > 0n)) { $('rbPlan').innerHTML = ''; $('rbSum').innerHTML = ''; paintGo(why || 'Enter an amount'); return; }
    $('rbSum').innerHTML = '<span class="mute">Pricing every leg…</span>';
    try {
      const plan = await E().planLegs(FROM, legsFor(amt));
      if (my !== seq) return;
      PLAN = { amt, from: FROM, legs: plan, batches: batches(plan) };
      paintPlan();
    } catch (e) { if (my === seq) { $('rbSum').textContent = 'Could not price this right now: ' + (e && e.message || e); paintGo('Try again in a moment'); } }
  }
  function paintPlan() {
    const P = PLAN, k = 10000n - A().slipBps();
    let usdIn = usdOf(P.from, P.amt), usdOut = 0, priced = !!usdIn;
    const rows = P.legs.map(l => {
      const t = tok(l.to);
      if (l.keep) { const u = usdOf(l.to, l.amt); usdOut += u; priced = priced && !!u; return `<tr><td><b>${esc(label(l.to))}</b></td><td>${l.pct / 100}%</td><td>${fmtAmt(l.amt, P.from)}</td><td colspan="3" class="mute">Kept as is, no swap</td></tr>`; }
      if (!l.r) { priced = false; return `<tr><td><b>${esc(label(l.to))}</b></td><td>${l.pct / 100}%</td><td>${fmtAmt(l.amt, P.from)}</td><td colspan="3" class="warn">No route for this amount right now</td></tr>`; }
      const u = usdOf(l.to, l.r.out); usdOut += u; priced = priced && !!u;
      const imp = impactOf(l);
      const route = l.r.parts.map(p => E().routeText(p.route)).join(' + '); // routeText is already escaped (symbols) with the tags removed
      return `<tr><td><b>${esc(label(l.to))}</b></td><td>${l.pct / 100}%</td><td>${fmtAmt(l.amt, P.from)}</td><td>${fmtAmt(l.r.out, l.to)}<small class="mute"> at least ${fmtAmt(l.r.out * k / 10000n, l.to)}</small></td><td class="${imp > 5 ? 'warn' : ''}">${A().fmt(imp, 2)}%</td><td class="rbRoute">${route}</td></tr>`;
    }).join('');
    $('rbPlan').innerHTML = `<table><thead><tr><th>Token</th><th>Share</th><th>You put in</th><th>You get about</th><th>Price impact</th><th>Route</th></tr></thead><tbody>${rows}</tbody></table>`;
    const nTx = P.batches.length, mana = P.batches.reduce((s, b) => s + manaOf(b), 0), have = A().W && A().W.address ? A().W.mana : null;
    const lines = [
      ['Transactions', nTx ? `${nTx} (you sign ${nTx === 1 ? 'once' : nTx + ' times'})` : 'none'],
      ['Mana it may use', `about ${A().fmt(mana, 1)} KOIN${have != null ? ` (you have ${A().fmt(have, 1)})` : ''}`],
      ['Aggregator fee', feeText(P.legs) ? `${esc(feeText(P.legs))} (0.1% of the legs that use no A Few Pools pool)` : 'Waived'],
      ['Slippage limit', `${Number(A().slipBps()) / 100}% per swap`],
    ];
    if (priced && usdIn) lines.push(['Value in → out', `${A().money(usdIn)} → about ${A().money(usdOut)}`]);
    $('rbSum').innerHTML = lines.map(([a, b]) => `<span>${a}</span><b>${b}</b>`).join('');
    const warn = [];
    if (have != null && mana > have) warn.push(`This wallet has about ${A().fmt(have, 1)} KOIN of mana and the plan may use ${A().fmt(mana, 1)}. Mana comes from the KOIN you hold and refills over about 5 days.`);
    if (have != null && P.from === idOf('KOIN') && A().fromRaw(P.amt, 8) + mana > have) warn.push('Koinos uses KOIN as mana, and KOIN used as mana can\'t be swapped until it refills. Leave about the mana amount above unspent (the Max button does this).');
    if (P.legs.some(l => !l.keep && !l.r)) warn.push('One or more tokens have no route for this amount right now. Remove them or try a smaller amount.');
    $('rbWarn').hidden = !warn.length; $('rbWarn').textContent = warn.join(' ');
    paintGo(P.legs.some(l => !l.keep && !l.r) ? 'A token has no route' : nTx ? '' : 'Nothing to swap');
  }
  function paintGo(why) {
    const b = $('rbGo');
    if (BUSY) { b.disabled = true; return; }
    if (why === undefined) why = PLAN ? '' : 'Pricing…';
    b.disabled = !!why;
    b.textContent = why || (PLAN && PLAN.batches.length > 1 ? `Rebalance (${PLAN.batches.length} transactions)` : 'Rebalance');
  }

  // ---------- send ----------
  const k = () => 10000n - A().slipBps();
  async function go() {
    if (!(await A().ensureConnected())) return;
    const from = FROM; // fixed for the whole run: the inputs are locked while sending, and nothing below reads FROM again
    const why = problems(); if (why) throw new Error(why);
    await E().sureDec(from); // decimals from the token's own contract, never only from KoinDX's list (AB-044)
    // and every target's own name and decimals, before anything is planned or signed: a copycat or an unreadable token must
    // stop here, not after the first of several transactions went out
    for (const id of new Set(ROWS.map(r => r.to))) if (id !== from) await E().sureDec(id);
    const amt = A().toRaw($('rbIn').value || '0', dec(from)); if (!(amt > 0n)) throw new Error('Enter an amount.');
    const bal = await E().balance(from);
    if (bal != null && amt > bal) throw new Error(`You have ${fmtAmt(bal, from)} ${tok(from).sym}; that is less than this amount.`);
    // fresh prices right before the review (as the swap box does)
    E().fresh(); await A().loadPools();
    const legs = await E().planLegs(from, legsFor(amt));
    if (legs.some(l => !l.keep && !l.r)) throw new Error('A token has no route for this amount right now.');
    const bs = batches(legs); if (!bs.length) throw new Error('Nothing to swap: every target is the token you start with.');
    PLAN = { amt, from: from, legs, batches: bs }; paintPlan();
    const rows = [['You put in', `${fmtAmt(amt, from)} ${tok(from).sym}`]];
    for (const l of legs) rows.push([`${label(l.to)} (${l.pct / 100}%)`, l.keep ? `${fmtAmt(l.amt, from)} kept` : `about ${fmtAmt(l.r.out, l.to)}, at least ${fmtAmt(l.r.out * k() / 10000n, l.to)}`]);
    rows.push(['Aggregator fee', feeText(legs) ? `${feeText(legs)} (0.1%)` : 'Waived', feeText(legs) ? '' : 'up']);
    rows.push(['Transactions to sign', String(bs.length)], ['Mana it may use', `about ${A().fmt(bs.reduce((s, b) => s + manaOf(b), 0), 1)} KOIN`]);
    const ok = await A().review({
      title: `Rebalance ${fmtAmt(amt, from)} ${tok(from).sym} into ${legs.length} tokens`,
      intro: (bs.length > 1 ? `${bs.length} transactions, sent one after another; sign each in your wallet. Each one is priced again just before it is sent, and stops if prices moved past your slippage limit since now. ` : 'One transaction. ')
        + 'Each pool is approved for exactly what it takes, and every swap has a minimum: if a price moves past it, that transaction cancels and nothing in it is traded. The 0.1% aggregator fee applies only to legs that use no A Few Pools pool.',
      rows,
    });
    if (!ok) return;
    const K = k(); // the slippage you confirmed with
    for (const l of legs) if (l.r) l.floor = l.r.out * K / 10000n;
    BUSY = true; lock(true); paintGo();
    const done = []; let last = null;
    // My Baskets (js/my-baskets.js): balances just before, so the record holds what really arrived. Display only:
    // a failed read leaves that token out of the record and never stops the rebalance.
    const before = await trackStart(legs), sentLegs = [];
    try {
      for (const [i, b0] of bs.entries()) {
        let b = b0;
        if (i > 0) {
          // re-price this transaction's legs on the pools as they are now (the earlier transactions moved them)
          E().fresh(); await A().loadPools();
          const re = await E().planLegs(from, b0.map(l => ({ to: l.to, pct: l.pct, amt: l.amt })));
          for (const [j, l] of re.entries()) {
            if (!l.r || l.r.out < b0[j].r.out * K / 10000n) throw new Error(`Prices moved more than your slippage limit since you confirmed, so ${tok(l.to).sym} and the rest were not sent.`);
            if (l.r.fee && !b0[j].r.fee) throw new Error(`The best route for ${tok(l.to).sym} changed since you confirmed and would now pay the 0.1% aggregator fee, so it and the rest were not sent. Press Rebalance again to see the new plan.`);
            l.floor = b0[j].r.out * K / 10000n; // never accept less than the "at least" you confirmed
          }
          b = re;
        }
        $('rbStatus').textContent = `Transaction ${i + 1} of ${bs.length}: check your wallet… Please don't use the swap box until this finishes.`;
        const { ops } = await E().batchOps(b);
        const res = last = await A().send(ops, `Rebalance ${i + 1}/${bs.length}: ${tok(from).sym} → ${b.map(l => tok(l.to).sym).join(', ')}`, { rcMax: Math.ceil(manaOf(b) * 2 * 1e8), manaNeed: manaOf(b) });
        sentLegs.push(...b);
        if (i < bs.length - 1 && !(res && res.confirmed)) throw new Error(`Transaction ${i + 1} was sent but is not confirmed yet, so the next one was not sent (it would be priced on old pools). Check "Your activity", then press Rebalance again for the rest.`);
        done.push(...b.map(l => tok(l.to).sym));
      }
      if (last && last.confirmed) { $('rbStatus').textContent = 'Rebalance done. Your new balances are in the wallet panel.'; A().toast('Rebalance done', 'ok'); }
      else $('rbStatus').textContent = 'All transactions were sent; the last one is not confirmed yet. Check "Your activity" in a minute.';
    } catch (e) {
      $('rbStatus').textContent = done.length ? `Stopped. Already done: ${done.join(', ')}. ${e && e.message || e}` : String(e && e.message || e);
      throw e;
    } finally {
      BUSY = false; lock(false); schedule();
      trackEnd(from, amt, legs, sentLegs, before); // not awaited: it waits for the balances to arrive by itself
    }
  }
  // ---------- My Baskets: what this rebalance bought, kept in this browser (js/my-baskets.js) ----------
  async function trackStart(legs) {
    const out = {};
    if (!window.AFPMyBaskets) return out;
    // at most 4 seconds in all (the node can be slow): a token not read in time is just left out of the record
    const ids = [...new Set(legs.filter(l => !l.keep).map(l => l.to))];
    const give = new Promise(r => setTimeout(r, 4000, 'late'));
    await Promise.all(ids.map(async id => { try { const v = await Promise.race([E().balance(id, { fresh: true }), give]); out[id] = v === 'late' ? null : v; } catch (e) { out[id] = null; } }));
    return out;
  }
  async function trackEnd(from, amt, all, sent, before) {
    try {
      if (!window.AFPMyBaskets || !sent.length) return;
      // the kept leg (the token you start with) counts when everything was sent; swapped legs wait for their tokens
      const legs = [...sent.filter(l => !l.keep && before[l.to] != null), ...(sent.length === all.filter(l => !l.keep).length ? all.filter(l => l.keep) : [])];
      if (!legs.length) return;
      const after = {};
      for (let i = 0; i < 13; i++) { // up to about 2 minutes for the last transaction to land
        for (const l of legs) if (!l.keep) { try { after[l.to] = await E().balance(l.to, { fresh: true }); } catch (e) { after[l.to] = null; } }
        if (legs.every(l => l.keep || (after[l.to] != null && after[l.to] > before[l.to]))) break;
        await new Promise(r => setTimeout(r, 10000));
      }
      const picked = document.querySelector('#rbBaskets button.on b');
      const name = (picked && picked.textContent) || ($('rbName') && $('rbName').value.trim()) || 'My mix';
      // a token bought on several legs counts its arrival once, on its first leg
      const seen = new Set();
      window.AFPMyBaskets.record({ name, from, fromSym: tok(from).sym, fromDec: dec(from),
        legs: legs.map(l => { const first = !seen.has(l.to); seen.add(l.to);
          return { to: l.to, sym: tok(l.to).sym, dec: dec(l.to), spent: String(l.amt), before: String(first ? before[l.to] ?? 0n : 0n), after: String(first ? after[l.to] ?? 0n : 0n) }; }) });
    } catch (e) { console.warn('my baskets', e); }
  }

  // while a rebalance is sending, nothing on this panel can change what the next transaction does
  const lock = on => { document.querySelectorAll('#rebalance input, #rebalance select, #rebalance button').forEach(x => { if (x.id !== 'rbGo') x.disabled = on; }); if (!on) $('rbAdd').disabled = ROWS.length >= MAX_TARGETS; };
  // ---------- wiring ----------
  async function setFrom(id) { FROM = id; $('rbFrom').innerHTML = options(id, { targets: false }); await paintBal(); schedule(); }
  async function paintBal() {
    const b = FROM && A().W && A().W.address ? await E().balance(FROM) : null;
    $('rbBal').textContent = b != null ? `Balance: ${fmtAmt(b, FROM)} ${tok(FROM).sym}` : '';
  }
  // ---------- percentage buttons and locks ----------
  let restMsg = '';   // the last refusal "Balance the rest" wrote, so a later success clears only that one
  function typePct(i, v) { const r = ROWS[i]; if (!r) return false; r.pct = v; r.lock = !!pctBps(v); clearBasket(); schedule(); return r.lock; }
  function setLock(i, on) { if (ROWS[i]) ROWS[i].lock = !!on; }
  function splitEven() { const n = ROWS.length; if (!n) return; const base = Math.floor(10000 / n); ROWS.forEach((r, i) => { r.pct = String((i === n - 1 ? 10000 - base * (n - 1) : base) / 100); r.lock = false; }); clearBasket(); paintRows(); schedule(); }
  function restClick() {
    const b = balanceRest(ROWS);
    if (b.err) { restMsg = b.err; return say(b.err); }
    ROWS = b.rows; if (restMsg && $('rbNote').textContent === restMsg) say(''); restMsg = '';
    clearBasket(); paintRows(); schedule();
  }
  // KoinDX's token list can arrive a moment after this panel starts: show a Basket of listed tokens once it is in
  function basketsLater(n) {
    if (n >= 120 || BASKETS.every(b => readyRows(b).length)) return;
    setTimeout(() => {
      if (!BASKETS.every(b => readyRows(b).length)) return basketsLater(n + 1);
      const on = document.querySelector('#rbBaskets button.on'), key = on && on.dataset.b;
      paintBaskets(); if (key) document.querySelectorAll('#rbBaskets button[data-b]').forEach(x => x.classList.toggle('on', x.dataset.b === key));
    }, 500);
  }
  function init() {
    if (!$('rebalance')) return;
    if (!window.AFP || !window.AFPSwapEngine || !window.OFFICIAL_TOKENS || !A().KDX_DONE) return setTimeout(init, 200);
    paintBaskets(); basketsLater(0);
    $('rbBaskets').onclick = e => {
      const d = e.target.closest('button[data-del]');
      if (d) {
        const x = allBaskets().find(b => b.key === d.dataset.del);
        if (x && x.onDelete) return A().guarded(x.onDelete)();
        if (/^m\d+$/.test(d.dataset.del)) { const i = +d.dataset.del.slice(1), list = mine(); list.splice(i, 1); saveMine(list); paintBaskets(); }
        return;
      }
      const b = e.target.closest('button[data-b]'); if (!b) return;
      if (SHOP) { if (KEY_OK.test(b.dataset.b)) location.href = './?view=rebalance&bk=' + b.dataset.b + '#rebalance'; return; }
      useBasket(b.dataset.b);
    };
    $('rbSave').onclick = saveCurrent;
    if ($('rbTabs')) {
      $('rbTabs').onclick = e => { const t = e.target.closest('button[data-tab]'); if (!t) return; BROWSE.tab = t.dataset.tab; BROWSE.shown = 12; paintBaskets(); };
      $('rbQ').oninput = () => { BROWSE.q = $('rbQ').value.slice(0, 40); BROWSE.shown = 12; paintBaskets(); };
      $('rbTokF').onchange = () => { BROWSE.tok = $('rbTokF').value; BROWSE.shown = 12; if (BROWSE.tok) { BROWSE.sort = 'share'; $('rbSortF').value = 'share'; } paintBaskets(); };
      $('rbSortF').onchange = () => { BROWSE.sort = $('rbSortF').value; paintBaskets(); };
      $('rbMoreB').onclick = () => { BROWSE.shown += 12; paintBaskets(); };
    }
    $('rbAddrGo').onclick = A().guarded(addAddress);
    $('rbAddr').onkeydown = e => { if (e.key === 'Enter') { e.preventDefault(); $('rbAddrGo').click(); } };
    $('rbShare').onclick = copyShare;
    if (typeof addEventListener === 'function') addEventListener('afp:unit', () => { if (PLAN && PLAN.legs) { try { paintPlan(); } catch (e) {} } });
    $('rbRows').addEventListener('change', e => { const row = e.target.closest('.rbRow'); if (!row) return; const i = +row.dataset.i; if (e.target.classList.contains('rbTok')) { ROWS[i].to = e.target.value; clearBasket(); schedule(); } if (e.target.classList.contains('rbLockBox')) setLock(i, e.target.checked); });
    $('rbRows').addEventListener('input', e => { const row = e.target.closest('.rbRow'); if (!row || !e.target.classList.contains('rbPct')) return; const on = typePct(+row.dataset.i, e.target.value); const box = row.querySelector('.rbLockBox'); if (box) box.checked = on; });
    $('rbRows').addEventListener('click', e => { const row = e.target.closest('.rbRow'); if (!row || !e.target.classList.contains('rbDel')) return; ROWS.splice(+row.dataset.i, 1); clearBasket(); paintRows(); schedule(); });
    $('rbAdd').onclick = () => { if (ROWS.length >= MAX_TARGETS) return; const used = new Set(ROWS.map(r => r.to)); const next = OFF().find(t => !used.has(t.id)) || choices().rest.find(t => !used.has(t.id)); ROWS.push({ to: next ? next.id : idOf('KOIN'), pct: '' }); clearBasket(); paintRows(); schedule(); };
    $('rbEven').onclick = splitEven;
    $('rbRest').onclick = restClick;
    $('rbFrom').onchange = e => setFrom(e.target.value);
    $('rbIn').oninput = schedule;
    $('rbMax').onclick = async () => {
      const b = await E().balance(FROM); if (b == null) return;
      let x = b;
      if (FROM === idOf('KOIN')) {
        // KOIN used as mana can't move, so keep the plan's mana unspent (each target counted as one swap, plus 1 KOIN)
        const n = ROWS.filter(r => r.to !== FROM).length, nTx = Math.ceil(n / SEGS_PER_TX);
        const keep = A().toRaw(String(Math.ceil(nTx * manaFor(0, true) + 1.8 * n + 1)), 8);
        const m = A().toRaw(String(Math.max(0, Number(A().W.mana) || 0)), 8) - keep;
        if (m < x) x = m > 0n ? m : 0n;
      }
      $('rbIn').value = A().rawStr(x, dec(FROM)); schedule();
    };
    $('rbGo').onclick = A().guarded(go);
    if (A().onRefresh) A().onRefresh.push(() => { paintBal(); });
    setFrom(idOf('KOIN'));
    let shared = null; try { shared = parseShare(new URLSearchParams(location.search).get('rb')); } catch (e) {}
    let bk = null; try { bk = new URLSearchParams(location.search).get('bk'); } catch (e) {}
    if (shared) { ROWS = shared; paintRows(); schedule(); say('Mix from a shared link. Check it, then enter your amount. Nothing is sent until you confirm.'); }
    else if (!SHOP && bk && KEY_OK.test(bk)) {
      WANT = bk; wanted();
      if (WANT) { say('Loading the Basket you picked…'); setTimeout(() => { if (WANT) { WANT = null; if (!ROWS.length) useBasket('balanced'); say('That Basket is not shown any more (its weeks may have ended), so the Balanced Basket is filled in instead. Pick another one above if you like.'); } }, 30000); }
    }
    else if (!SHOP) useBasket('balanced');
  }
  // for js/baskets.js: add a source of Baskets, repaint, and read the current mix (to save or sponsor it)
  window.AFPRebalance = {
    addSource: f => { if (typeof f === 'function') SOURCES.push(f); if ($('rbBaskets') && window.AFPSwapEngine && A() && A().KDX_DONE) paintBaskets(); },
    repaint: () => { if ($('rbBaskets') && window.AFPSwapEngine && A() && A().KDX_DONE) paintBaskets(); },
    mix: () => ROWS.map(r => ({ to: r.to, bps: pctBps(r.pct) })),
    problems: () => problems(), name: () => ($('rbName').value || '').trim().slice(0, 40), say: t => say(t),
    tradable: id => isOff(id) || listedNow().has(id), symOf: id => symOf(id),
  };
  // the name the page filled in for a picked Basket; editing the mix clears it again, so an edited mix is never
  // saved over (or sponsored as) the original by accident. A name you typed yourself stays.
  let AUTO_NAME = null;
  function setAutoName(n) { const box = $('rbName'); if (!box) return; if (n || box.value === AUTO_NAME) box.value = n; AUTO_NAME = n || null; }
  const clearBasket = () => { WANT = null; setAutoName(''); document.querySelectorAll('#rbBaskets button[data-b]').forEach(x => x.classList.remove('on')); };
  // test hooks only (AB-039: never on the live site)
  if (window.AFP_TEST === true) window.AFPRebalanceTest = { BASKETS, BROWSE, browse, allBaskets: () => allBaskets(), paintBaskets: () => paintBaskets(), manaFor, pctBps, batchesOf: plan => batches(plan), set: (from, rows) => { FROM = from; ROWS = rows; }, legsFor: a => legsFor(a), problems: () => problems(), go: () => go(), paintSafety: () => paintSafety(), label: id => label(id), addAddress: () => addAddress(), options: (s, o) => options(s, o), parseShare, shareLink, mine, useBasket: k => useBasket(k), saveCurrent: () => saveCurrent(), validMix, rows: () => ROWS, readyRows, balanceRest, typePct, setLock, splitEven, restClick };
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init); else init();
})();
