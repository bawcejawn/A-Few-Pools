// Sweep dust (idea #8): sell the small leftover balances in your wallet into one token (KOIN, vUSDT, vUSDC, vETH or UP)
// in one go. Built on the Rebalance engine (AFPSwapEngine in swap.js): every sale is priced after the sales before it
// have moved the pools they share, each has its own minimum, and they go in as few transactions as fit (about 4 swaps
// each). Only tokens on the official list or KoinDX's token list are offered (an unlisted token's own code would run
// inside the transaction you sign), and the router never passes through an unlisted token. The 0.1% aggregator fee
// follows the swap box's rule: only on a sale that uses no A Few Pools pool. Selling a token other than KOIN, VHP, UP,
// vETH, vUSDT or vUSDC (most dust), it is taken out of the token you sweep into, after the swaps, so no small piles of
// other tokens reach the operator's wallet.
(() => {
  const $ = id => document.getElementById(id);
  const A = () => window.AFP, E = () => window.AFPSwapEngine;
  const esc = s => String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const TARGETS = ['KOIN', 'vUSDT', 'vUSDC', 'vETH', 'UP'];
  const MAX_PICK = 20;        // tokens per sweep: 5 transactions at most
  const SEGS_PER_TX = 4;      // same as Rebalance
  const DEFAULT_LIMIT = 10;   // dollars: a balance worth less than this is ticked for you
  // measured on mainnet (2026-12-03): approve + swap ~2.8 KOIN of mana, each further one ~1.5; each fee transfer ~0.5
  const manaFor = (segs, feeTokens) => 1.5 + 1.8 * segs + 0.5 * feeTokens;
  const OFF = () => ((window.OFFICIAL_TOKENS || {}).koinos || []);
  const idOf = sym => (OFF().find(t => t.sym === sym) || {}).id;
  const tok = id => E().tok(id);
  // amounts for people: 2 decimals from 100 up, 4 from 1 up, up to 6 below 1 (no long tails of digits)
  const places = x => (x >= 100 ? 2 : x >= 1 ? 4 : 6);
  const nice = (raw, id) => { const x = A().fromRaw(raw, tok(id).dec); return A().fmt(x, places(x)); };
  // an "at least" figure: cut down (never rounded up) to the places shown, so it is never more than the minimums sent
  const niceFloor = (raw, id) => {
    const d = tok(id).dec, x = A().fromRaw(raw, d), keep = Math.min(d, places(x)), unit = 10n ** BigInt(d - keep);
    return A().fmt(A().fromRaw(raw / unit * unit, d), keep);
  };
  const keepRaw = () => A().toRaw(String(A().MANA_KEEP || 5), 8);
  let TARGET = null, FOUND = [], PICK = new Set(), PLAN = null, seq = 0, scanSeq = 0, timer = null, BUSY = false;

  // ---------- which tokens can be swept ----------
  // official tokens and KoinDX-listed tokens only, never the target itself
  function candidates(target) {
    const ids = new Set(OFF().map(t => t.id));
    for (const t of E().tokens()) if (E().allowListed(t.id)) ids.add(t.id);
    ids.delete(target);
    return [...ids].filter(id => E().allowListed(id));
  }
  // KOIN is also mana: never sell the 5 KOIN every Max keeps, nor the mana this sweep may use. Counted from the smaller
  // of the KOIN balance and the mana (manaRaw: read fresh at send time; else the wallet panel's figure).
  function koinSellable(bal, n, manaRaw) {
    const mana = manaRaw != null ? BigInt(manaRaw) : A().toRaw(String(Math.max(0, Number(A().W && A().W.mana) || 0)), 8);
    const est = A().toRaw(String(Math.ceil(Math.ceil(Math.max(1, n) / SEGS_PER_TX) * manaFor(0, SEGS_PER_TX) + 1.8 * Math.max(1, n))), 8);
    const x = (bal < mana ? bal : mana) - keepRaw() - est;
    return x > 0n ? x : 0n;
  }
  const limitUsd = () => { const v = parseFloat(String($('dsLimit').value).replace(',', '.')); return v > 0 ? v : DEFAULT_LIMIT; };
  // rough USD worth: what it would sell for in KOIN right now (last known reserves, no chain reads) times KOIN's price
  async function worth(id, amt) {
    const KOIN = idOf('KOIN'); let koin = id === KOIN ? amt : 0n;
    if (id !== KOIN) { try { const [l] = await E().planLegs(id, [{ to: KOIN, amt }], { rough: true }); koin = l.r ? l.r.out : 0n; } catch (e) { koin = 0n; } }
    const px = (() => { try { return A().pxOf('KOIN') || 0; } catch (e) { return 0; } })();
    return { koin, usd: px ? A().fromRaw(koin, 8) * px : null };
  }
  // ticked for you: has a price, is worth less than the limit, and is not KOIN (selling KOIN is always your own choice)
  const autoPick = (f, limit) => !f.why && f.id !== idOf('KOIN') && f.amt > 0n && f.usd != null && f.usd > 0 && f.usd < limit;

  async function scan() {
    if (BUSY) return;
    if (!(await A().ensureConnected())) return;
    const my = ++scanSeq, target = TARGET, KOIN = idOf('KOIN');
    $('dsList').innerHTML = '<p class="status">Reading your balances…</p>'; PLAN = null; paintGo('Reading your balances…');
    const ids = candidates(target), found = [];
    for (let i = 0; i < ids.length; i += 6) {
      const part = await Promise.all(ids.slice(i, i + 6).map(async id => ({ id, bal: await E().balance(id, { fresh: true }) })));
      if (my !== scanSeq) return;
      for (const x of part) if (x.bal != null && BigInt(x.bal) > 0n) found.push({ id: x.id, bal: BigInt(x.bal) });
    }
    for (const f of found) {
      f.amt = f.id === KOIN ? koinSellable(f.bal, 1) : f.bal;
      Object.assign(f, f.amt > 0n ? await worth(f.id, f.amt) : { koin: 0n, usd: null });
      // no way to sell it into the target at all: say why on its row. Only reasons that don't depend on the amount or on
      // live prices (no pool, tiny pools, unlisted hop, too far), so a token the live quote could sell is never locked out
      f.why = '';
      if (f.amt > 0n) { try { const w = E().whyNoRoute(f.id, target, f.amt); const [l] = await E().planLegs(f.id, [{ to: target, amt: f.amt }], { rough: true }); if (!l.r && ['none', 'tiny', 'unlisted', 'far'].includes(w.code)) f.why = w.text; } catch (e) {} }
      if (my !== scanSeq) return;
    }
    found.sort((a, b) => (!!a.why - !!b.why) || (a.usd == null) - (b.usd == null) || (a.usd || 0) - (b.usd || 0)); // sellable first, smallest first
    FOUND = found; const lim = limitUsd();
    PICK = new Set(found.filter(f => autoPick(f, lim)).slice(0, MAX_PICK).map(f => f.id));
    paintList(); schedule();
  }
  // one row per token: tick box, name and what you hold, then the dollar worth on the right (wraps, never overlaps)
  function paintList() {
    if (!FOUND.length) { $('dsList').innerHTML = '<p class="status">No other listed tokens in this wallet.</p>'; return; }
    const KOIN = idOf('KOIN');
    $('dsList').innerHTML = `<h3 class="dsH">Your balances <span>${PICK.size} of ${FOUND.length} ticked</span></h3><div class="dsRows">${FOUND.map(f => {
      const off = !(f.amt > 0n) || !!f.why, sym = esc(tok(f.id).sym);
      const addr = OFF().some(t => t.id === f.id) ? '' : ` <span class="dsAddr">${esc(f.id.slice(0, 5))}…</span>`;
      const sub = f.id === KOIN
        ? (off ? 'You hold ' + nice(f.bal, f.id) + ' · all kept for mana' : `Sells ${nice(f.amt, f.id)} of ${nice(f.bal, f.id)} (keeps ${A().MANA_KEEP || 5} KOIN + mana)`)
        : 'You hold ' + nice(f.bal, f.id) + (f.why ? `. Can't be sold: ${f.why[0].toLowerCase() + f.why.slice(1)}` : '');
      return `<label class="dsRow dsPickRow${off ? ' off' : ''}"><input type="checkbox" class="dsPick" data-id="${esc(f.id)}" aria-label="Sell ${sym}"${PICK.has(f.id) ? ' checked' : ''}${off ? ' disabled' : ''}>
        <span class="dsL"><span class="dsName"><b>${sym}</b>${addr}</span><span class="dsSub">${esc(sub)}</span></span>
        <span class="dsR"><b>${f.why ? 'can\'t sell' : f.usd == null ? 'no price' : '$' + A().fmt(f.usd, 2)}</b></span></label>`;
    }).join('')}</div>`;
  }

  // ---------- the plan ----------
  const legsFor = () => FOUND.filter(f => PICK.has(f.id) && f.amt > 0n).map(f => ({ from: f.id, to: TARGET, amt: f.amt }));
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
  const manaOf = b => manaFor(b.reduce((n, l) => n + E().segCount(l.r), 0), new Set(b.filter(l => l.r.fee).map(l => l.r.fee.token)).size);
  function problems() {
    if (!TARGET) return 'Pick what to sell into';
    if (!PICK.size) return FOUND.length ? 'Tick the tokens to sell' : 'Find your small balances first';
    if (PICK.size > MAX_PICK) return `Up to ${MAX_PICK} tokens at a time`;
    if (PICK.has(TARGET)) return 'The token you sell into cannot also be sold';
    if ([...PICK].some(id => !E().allowListed(id))) return 'Only official and KoinDX-listed tokens can be swept';
    return '';
  }
  // seq goes up here too, so a quote still running for an older choice (another target, other ticks) is dropped
  function schedule() { clearTimeout(timer); seq++; PLAN = null; paintGo(); timer = setTimeout(quote, 400); }
  async function quote() {
    const my = ++seq, why = problems(), target = TARGET;
    if (why) { $('dsPlan').innerHTML = ''; $('dsSum').innerHTML = ''; paintGo(why); return; }
    $('dsSum').innerHTML = '<span class="mute">Pricing every sale…</span>';
    try {
      const legs = await E().planLegs(null, legsFor());
      if (my !== seq || target !== TARGET) return;
      PLAN = { target, legs, batches: batches(legs) };
      paintPlan();
    } catch (e) { if (my === seq) { $('dsSum').textContent = 'Could not price this right now: ' + (e && e.message || e); paintGo('Try again in a moment'); } }
  }
  // the 0.1% fee, per token sold (plain text: the confirm box escapes it itself; the page escapes it)
  function feeText(legs) {
    const m = new Map(); for (const l of legs) if (l.r && l.r.fee) m.set(l.r.fee.token, (m.get(l.r.fee.token) || 0n) + l.r.fee.feeIn);
    return m.size ? [...m].map(([id, a]) => `${nice(a, id)} ${tok(id).sym}`).join(', ') : '';
  }
  // the same fee counted in the token you get: taken from it (fee.after: selling a token that is not KOIN, VHP, UP,
  // vETH, vUSDT or vUSDC), or what the fee amount sold would have given (each leg's own price)
  const feeInTarget = legs => legs.reduce((s, l) => s + (!l.r || !l.r.fee ? 0n : l.r.fee.after ? l.r.fee.feeIn : l.amt > l.r.fee.feeIn ? l.r.out * l.r.fee.feeIn / (l.amt - l.r.fee.feeIn) : 0n), 0n);
  // where the fee is paid from, in words (all legs of a sweep share one target)
  const feeFrom = legs => { const ls = legs.filter(l => l.r && l.r.fee), a = ls.filter(l => l.r.fee.after).length; return a === ls.length ? 'taken from what you get' : a ? 'paid in KOIN, VHP, UP, vETH, vUSDT or vUSDC sold, otherwise taken from what you get' : 'paid in the tokens sold'; };
  const why = l => { try { return E().whyNoRoute(l.from, l.to, l.amt).text; } catch (e) { return 'No pool could price it just now.'; } };
  function paintPlan() {
    const P = PLAN, k = 10000n - A().slipBps(), T = esc(tok(P.target).sym);
    let out = 0n, least = 0n; // least: the sum of each sale's own minimum, the figure that is enforced
    const rows = P.legs.map(l => {
      const s = esc(tok(l.from).sym);
      if (!l.r) return `<div class="dsRow dsNo"><span class="dsL"><b>${s}</b><span class="dsSub">Sell ${nice(l.amt, l.from)}</span></span><span class="dsR"><b>Can't be sold</b></span><span class="dsRoute">${esc(why(l))} Untick it to sell the rest.</span></div>`;
      out += l.r.out; least += l.r.out * k / 10000n;
      return `<div class="dsRow"><span class="dsL"><b>${s}</b><span class="dsSub">Sell ${nice(l.amt, l.from)}</span></span>
        <span class="dsR"><b>≈ ${nice(l.r.out, P.target)} ${T}</b><span class="dsSub">at least ${niceFloor(l.r.out * k / 10000n, P.target)}</span></span>
        <span class="dsRoute">Route: ${l.r.parts.map(p => E().routeText(p.route)).join(' + ')}</span></div>`;
    }).join('');
    $('dsPlan').innerHTML = `<h3 class="dsH">What each sale gives you</h3><div class="dsRows">${rows}</div>`;
    const nTx = P.batches.length, mana = P.batches.reduce((s, b) => s + manaOf(b), 0), have = A().W && A().W.address ? A().W.mana : null;
    const feeT = feeInTarget(P.legs), fees = feeText(P.legs);
    $('dsSum').innerHTML = `<div class="dsBig"><span>You'll get about</span><b>${nice(out, P.target)} ${T}</b>
      <span class="dsSub">At least ${niceFloor(least, P.target)} ${T} if prices move by your ${Number(A().slipBps()) / 100}% slippage limit. Pool fees and our fee are already taken off.</span></div>
      <ul class="dsFacts">
        <li><span>You sell</span><b>${P.legs.length} token${P.legs.length > 1 ? 's' : ''}</b></li>
        <li><span>You sign</span><b>${nTx} transaction${nTx === 1 ? '' : 's'}</b></li>
        <li><span>Mana used</span><b>about ${A().fmt(mana, 1)} KOIN${have != null ? ` of your ${A().fmt(have, 1)}` : ''}</b></li>
        <li><span>Our 0.1% fee</span><b>${fees ? `about ${nice(feeT, P.target)} ${T}` : 'none (uses our pools)'}</b></li>
      </ul>`;
    const warn = [];
    if (have != null && mana > have) warn.push(`This wallet has about ${A().fmt(have, 1)} KOIN of mana and the sweep may use ${A().fmt(mana, 1)}. Tick fewer tokens, or wait for mana to refill (about 5 days).`);
    const stuck = P.legs.filter(l => !l.r);
    if (stuck.length) warn.push(`${stuck.map(l => tok(l.from).sym).join(', ')} can't be sold (the reason is under each one below). Untick ${stuck.length > 1 ? 'them' : 'it'} to sell the rest.`);
    $('dsWarn').hidden = !warn.length; $('dsWarn').textContent = warn.join(' ');
    paintGo(stuck.length ? `Untick ${stuck.length > 1 ? stuck.length + ' tokens that' : 'the token that'} can't be sold` : nTx ? '' : 'Nothing to sell');
  }
  function paintGo(why) {
    const b = $('dsGo'); if (BUSY) { b.disabled = true; return; }
    if (why === undefined) why = PLAN ? '' : 'Pricing…';
    b.disabled = !!why;
    b.textContent = why || `Sell ${PLAN.legs.length} token${PLAN.legs.length > 1 ? 's' : ''} into ${tok(PLAN.target).sym}${PLAN.batches.length > 1 ? ` (${PLAN.batches.length} transactions)` : ''}`;
  }

  // ---------- send ----------
  async function go() {
    if (!(await A().ensureConnected())) return;
    const target = TARGET; // fixed for the whole run: the panel is locked while sending
    const why = problems(); if (why) throw new Error(why);
    const KOIN = idOf('KOIN'), picked = FOUND.filter(f => PICK.has(f.id));
    // whole balances, read again now (never an old figure), KOIN still keeping its mana
    // mana read from the chain now, not the wallet panel's last figure (KOIN may have moved since)
    let manaNow = null;
    if (picked.some(f => f.id === KOIN)) {
      try { manaNow = BigInt(await A().provider.getAccountRc(A().W.address)); } catch (e) { throw new Error('Could not read your mana. Try again.'); }
    }
    const want = [];
    for (const f of picked) {
      const b = await E().balance(f.id, { fresh: true }); if (b == null) throw new Error(`Could not read your ${tok(f.id).sym} balance. Try again.`);
      const amt = f.id === KOIN ? koinSellable(BigInt(b), picked.length, manaNow) : BigInt(b);
      if (amt > 0n) want.push({ from: f.id, to: target, amt });
    }
    if (!want.length) throw new Error('Nothing left to sell: these balances are empty now.');
    E().fresh(); await A().loadPools();
    const legs = await E().planLegs(null, want);
    if (legs.some(l => !l.r)) throw new Error(legs.filter(l => !l.r).map(l => `${tok(l.from).sym} can't be sold: ${why(l)}`).join(' ') + ' Untick it and try again.');
    const bs = batches(legs);
    PLAN = { target, legs, batches: bs }; paintPlan();
    const K = 10000n - A().slipBps();
    // the total first, then one short line per token, then the costs
    const T = tok(target).sym, total = legs.reduce((s, l) => s + l.r.out, 0n), fees = feeText(legs);
    const least = legs.reduce((s, l) => s + l.r.out * K / 10000n, 0n); // each sale's own minimum, added up
    const rows = [['You get about', `${nice(total, target)} ${T} (at least ${niceFloor(least, target)})`, 'up']];
    for (const l of legs) rows.push([`Sell ${nice(l.amt, l.from)} ${tok(l.from).sym}`, `≈ ${nice(l.r.out, target)} ${T}`]);
    rows.push(['Our 0.1% fee', fees ? `about ${nice(feeInTarget(legs), target)} ${T}, ${feeFrom(legs)} (${fees})` : 'none (uses our pools)']);
    rows.push(['You sign', `${bs.length} transaction${bs.length === 1 ? '' : 's'}`], ['Mana used', `about ${A().fmt(bs.reduce((s, b) => s + manaOf(b), 0), 1)} KOIN`]);
    const ok = await A().review({
      title: `Sell ${legs.length} token${legs.length > 1 ? 's' : ''} into ${tok(target).sym}`,
      intro: (bs.length > 1 ? `You sign ${bs.length} transactions, one after another. Each is priced again just before it is sent. ` : 'You sign one transaction. ')
        + 'Every swap has a minimum: if a price moves past it, that transaction cancels and nothing in it is traded.',
      rows,
    });
    if (!ok) return;
    for (const l of legs) l.floor = l.r.out * K / 10000n;
    BUSY = true; lock(true); paintGo();
    const done = []; let last = null;
    try {
      for (const [i, b0] of bs.entries()) {
        let b = b0;
        if (i > 0) {
          // re-price this transaction's sales on the pools as they are now (the earlier transactions moved them)
          E().fresh(); await A().loadPools();
          const re = await E().planLegs(null, b0.map(l => ({ from: l.from, to: l.to, amt: l.amt })));
          for (const [j, l] of re.entries()) {
            if (!l.r || l.r.out < b0[j].floor) throw new Error(`Prices moved more than your slippage limit since you confirmed, so ${tok(l.from).sym} and the rest were not sold.`);
            if (l.r.fee && !b0[j].r.fee) throw new Error(`The best route for ${tok(l.from).sym} changed since you confirmed and would now pay the 0.1% aggregator fee, so it and the rest were not sold. Press the button again to see the new plan.`);
            l.floor = b0[j].floor; // never accept less than the "at least" you confirmed
          }
          b = re;
        }
        $('dsStatus').textContent = `Transaction ${i + 1} of ${bs.length}: check your wallet… Please don't use the swap box until this finishes.`;
        const { ops } = await E().batchOps(b);
        const res = last = await A().send(ops, `Sweep ${i + 1}/${bs.length}: ${b.map(l => tok(l.from).sym).join(', ')} → ${tok(target).sym}`, { rcMax: Math.ceil(manaOf(b) * 2 * 1e8) });
        done.push(...b.map(l => tok(l.from).sym));
        if (i < bs.length - 1 && !(res && res.confirmed)) throw new Error(`Transaction ${i + 1} was sent but is not confirmed yet, so the next one was not sent (it would be priced on old pools). Check "Your activity", then find your balances again for the rest.`);
      }
      if (last && last.confirmed) { $('dsStatus').textContent = `Done. Sold ${done.join(', ')} into ${tok(target).sym}.`; A().toast('Dust sweep done', 'ok'); }
      else $('dsStatus').textContent = 'All transactions were sent; the last one is not confirmed yet. Check "Your activity" in a minute.';
    } catch (e) {
      $('dsStatus').textContent = done.length ? `Stopped. Already sold: ${done.join(', ')}. ${e && e.message || e}` : String(e && e.message || e);
      throw e;
    } finally { BUSY = false; lock(false); FOUND = []; PICK = new Set(); $('dsList').innerHTML = '<p class="status">Press "Find my small balances" to see what is left.</p>'; schedule(); }
  }
  const lock = on => document.querySelectorAll('#dust input, #dust select, #dust button').forEach(x => { if (x.id !== 'dsGo') x.disabled = on; });

  // ---------- wiring ----------
  const scanSafe = () => scan().catch(e => { $('dsNote').textContent = 'Could not read your balances: ' + (e && e.message || e); });
  function setTarget(id) { TARGET = id; FOUND = FOUND.filter(f => f.id !== id); PICK.delete(id); if (FOUND.length) scanSafe(); else schedule(); }
  const CSS = `
#dust .rbGrid{align-items:start}
.dsBig{background:#1a1830;border:1px solid #3a3366;border-radius:12px;padding:14px 16px;margin-bottom:12px}
.dsBig>span:first-child{display:block;font-size:15px;color:var(--mute)}
.dsBig>b{display:block;font-size:30px;font-weight:700;line-height:1.25;overflow-wrap:anywhere;color:#fff}
.dsBig .dsSub{display:block;margin-top:6px}
.dsFacts{list-style:none;margin:0 0 12px;padding:0;display:grid;gap:6px}
.dsFacts li{display:flex;flex-wrap:wrap;justify-content:space-between;gap:2px 12px;font-size:16px}
.dsFacts li span{color:var(--mute)}.dsFacts li b{font-weight:500;text-align:right;overflow-wrap:anywhere;min-width:0}
.dsH{display:flex;flex-wrap:wrap;align-items:baseline;gap:4px 12px;font-size:18px;margin:18px 0 8px}.dsH span{font-size:15px;font-weight:400;color:var(--mute)}
.dsRows{display:grid;gap:8px}
.dsRow{display:grid;grid-template-columns:minmax(0,1fr) auto;gap:4px 14px;align-items:center;padding:10px 14px;border:1px solid var(--line);border-radius:10px;background:#11141b}
.dsPickRow{grid-template-columns:auto minmax(0,1fr) auto;cursor:pointer}.dsPickRow input{width:20px;height:20px;margin:0;accent-color:var(--brand,#7c5cff)}
.dsPickRow.off{opacity:.7;cursor:default}
.dsL,.dsR{display:flex;flex-direction:column;min-width:0}.dsR{text-align:right}
.dsL b,.dsR b{font-size:17px;font-weight:600;overflow-wrap:anywhere}
.dsSub{font-size:15px;color:var(--mute);overflow-wrap:anywhere}
.dsName{overflow-wrap:anywhere}.dsAddr{font-size:14px;color:var(--mute)}
#dsLimit{width:140px;font:inherit;font-size:17px;padding:8px 10px;border-radius:10px;border:1px solid #2a3040;background:#0f1218;color:var(--ink);min-height:44px}
#dsLimit:focus-visible{outline:2px solid var(--acc)}
.dsNo{border-color:#5a3a1e;background:#1d1610}.dsNo .dsR b{color:#ffcf99}.dsNo .dsRoute{color:#ffcf99}
.dsRoute{grid-column:1/-1;font-size:14px;color:var(--mute);overflow-wrap:anywhere;border-top:1px solid var(--line);padding-top:6px;margin-top:2px}
@media(max-width:480px){.dsBig>b{font-size:26px}.dsRow{padding:10px 12px}}`;
  function init() {
    if (!$('dust')) return;
    if (!$('dsCss')) { const st = document.createElement('style'); st.id = 'dsCss'; st.textContent = CSS; document.head.appendChild(st); }
    if (!window.AFP || !window.AFPSwapEngine || !window.OFFICIAL_TOKENS || !A().KDX_DONE) return setTimeout(init, 200);
    $('dsTo').innerHTML = TARGETS.map(s => idOf(s) ? `<option value="${esc(idOf(s))}">${esc(s)}</option>` : '').join('');
    $('dsLimit').value = String(DEFAULT_LIMIT);
    TARGET = idOf('KOIN');
    $('dsTo').onchange = e => { if (!BUSY) setTarget(e.target.value); };
    $('dsLimit').oninput = () => { if (BUSY || !FOUND.length) return; const lim = limitUsd(); PICK = new Set(FOUND.filter(f => autoPick(f, lim)).slice(0, MAX_PICK).map(f => f.id)); paintList(); schedule(); };
    $('dsScan').onclick = A().guarded(scan);
    $('dsList').addEventListener('change', e => {
      if (BUSY || !e.target.classList.contains('dsPick')) return;
      const id = e.target.dataset.id;
      if (e.target.checked) { if (PICK.size >= MAX_PICK) { e.target.checked = false; $('dsNote').textContent = `Up to ${MAX_PICK} tokens at a time.`; return; } PICK.add(id); } else PICK.delete(id);
      $('dsNote').textContent = ''; const h = document.querySelector('#dsList .dsH span'); if (h) h.textContent = `${PICK.size} of ${FOUND.length} ticked`; schedule();
    });
    $('dsGo').onclick = A().guarded(go);
    paintGo('Find your small balances first');
  }
  // test hooks only (AB-039: never on the live site)
  if (window.AFP_TEST === true) window.AFPDustTest = { TARGETS, MAX_PICK, manaFor, candidates, koinSellable, autoPick, batchesOf: p => batches(p), problems: () => problems(), go: () => go(), scan: () => scan(), quoteNow: () => quote(), niceFloor: (r, id) => niceFloor(r, id), set: (target, found, pick) => { TARGET = target; FOUND = found; PICK = new Set(pick); }, legsFor: () => legsFor(), pick: () => [...PICK] };
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init); else init();
})();
