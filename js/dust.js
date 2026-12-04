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
  const fmtAmt = (raw, id) => A().fmt(A().fromRaw(raw, tok(id).dec), 6);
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
  const autoPick = (f, limit) => f.id !== idOf('KOIN') && f.amt > 0n && f.usd != null && f.usd > 0 && f.usd < limit;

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
      if (my !== scanSeq) return;
    }
    found.sort((a, b) => (a.usd == null) - (b.usd == null) || (a.usd || 0) - (b.usd || 0));
    FOUND = found; const lim = limitUsd();
    PICK = new Set(found.filter(f => autoPick(f, lim)).slice(0, MAX_PICK).map(f => f.id));
    paintList(); schedule();
  }
  function paintList() {
    if (!FOUND.length) { $('dsList').innerHTML = '<p class="status">No other listed tokens in this wallet.</p>'; return; }
    const KOIN = idOf('KOIN');
    $('dsList').innerHTML = `<table><thead><tr><th></th><th>Token</th><th>You hold</th><th>Sells</th><th>Worth ≈</th></tr></thead><tbody>${FOUND.map(f => {
      const off = !(f.amt > 0n);
      const note = f.id === KOIN ? (off ? 'kept for mana' : `all but ${A().MANA_KEEP || 5} KOIN + mana`) : '';
      return `<tr><td><input type="checkbox" class="dsPick" data-id="${esc(f.id)}" aria-label="Sell ${esc(tok(f.id).sym)}"${PICK.has(f.id) ? ' checked' : ''}${off ? ' disabled' : ''}></td>
        <td><b>${esc(tok(f.id).sym)}</b>${OFF().some(t => t.id === f.id) ? '' : `<small class="mute"> ${esc(f.id.slice(0, 5))}…</small>`}</td>
        <td>${fmtAmt(f.bal, f.id)}</td><td>${off ? `<span class="mute">${esc(note)}</span>` : fmtAmt(f.amt, f.id) + (note ? `<small class="mute"> (${esc(note)})</small>` : '')}</td>
        <td>${f.usd == null ? '<span class="mute">no price</span>' : '$' + A().fmt(f.usd, 2)}</td></tr>`;
    }).join('')}</tbody></table>`;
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
  // plain text (the confirm box escapes it itself); paintPlan escapes it for the page
  function feeText(legs) {
    const m = new Map(); for (const l of legs) if (l.r && l.r.fee) m.set(l.r.fee.token, (m.get(l.r.fee.token) || 0n) + l.r.fee.feeIn);
    return m.size ? [...m].map(([id, a]) => `${fmtAmt(a, id)} ${tok(id).sym}`).join(', ') + ' (0.1% of the sales that use no A Few Pools pool)' : 'Waived';
  }
  function paintPlan() {
    const P = PLAN, k = 10000n - A().slipBps();
    let out = 0n;
    const rows = P.legs.map(l => {
      const s = esc(tok(l.from).sym);
      if (!l.r) return `<tr><td><b>${s}</b></td><td>${fmtAmt(l.amt, l.from)}</td><td colspan="2" class="warn">No route for this amount right now</td></tr>`;
      out += l.r.out;
      return `<tr><td><b>${s}</b></td><td>${fmtAmt(l.amt, l.from)}</td><td>${fmtAmt(l.r.out, P.target)}<small class="mute"> at least ${fmtAmt(l.r.out * k / 10000n, P.target)}</small></td><td class="rbRoute">${l.r.parts.map(p => E().routeText(p.route)).join(' + ')}</td></tr>`;
    }).join('');
    $('dsPlan').innerHTML = `<table><thead><tr><th>You sell</th><th>Amount</th><th>You get about (${esc(tok(P.target).sym)})</th><th>Route</th></tr></thead><tbody>${rows}</tbody></table>`;
    const nTx = P.batches.length, mana = P.batches.reduce((s, b) => s + manaOf(b), 0), have = A().W && A().W.address ? A().W.mana : null;
    $('dsSum').innerHTML = [
      ['You get in total', `about ${fmtAmt(out, P.target)} ${esc(tok(P.target).sym)}`],
      ['Transactions', nTx ? `${nTx} (you sign ${nTx === 1 ? 'once' : nTx + ' times'})` : 'none'],
      ['Mana it may use', `about ${A().fmt(mana, 1)} KOIN${have != null ? ` (you have ${A().fmt(have, 1)})` : ''}`],
      ['Aggregator fee', esc(feeText(P.legs))],
      ['Slippage limit', `${Number(A().slipBps()) / 100}% per swap`],
    ].map(([a, b]) => `<span>${a}</span><b>${b}</b>`).join('');
    const warn = [];
    if (have != null && mana > have) warn.push(`This wallet has about ${A().fmt(have, 1)} KOIN of mana and the sweep may use ${A().fmt(mana, 1)}. Tick fewer tokens, or wait for mana to refill (about 5 days).`);
    if (P.legs.some(l => !l.r)) warn.push('Some tokens have no route right now. Untick them to continue.');
    $('dsWarn').hidden = !warn.length; $('dsWarn').textContent = warn.join(' ');
    paintGo(P.legs.some(l => !l.r) ? 'A token has no route' : nTx ? '' : 'Nothing to sell');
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
    if (legs.some(l => !l.r)) throw new Error(`${legs.filter(l => !l.r).map(l => tok(l.from).sym).join(', ')}: no route for this amount right now. Untick it and try again.`);
    const bs = batches(legs);
    PLAN = { target, legs, batches: bs }; paintPlan();
    const K = 10000n - A().slipBps();
    const rows = legs.map(l => [`${tok(l.from).sym} ${fmtAmt(l.amt, l.from)}`, `about ${fmtAmt(l.r.out, target)} ${tok(target).sym}, at least ${fmtAmt(l.r.out * K / 10000n, target)}`]);
    const total = legs.reduce((s, l) => s + l.r.out, 0n);
    rows.push(['You get in total', `about ${fmtAmt(total, target)} ${tok(target).sym}`]);
    rows.push(['Aggregator fee', feeText(legs)]);
    rows.push(['Transactions to sign', String(bs.length)], ['Mana it may use', `about ${A().fmt(bs.reduce((s, b) => s + manaOf(b), 0), 1)} KOIN`]);
    const ok = await A().review({
      title: `Sell ${legs.length} token${legs.length > 1 ? 's' : ''} into ${tok(target).sym}`,
      intro: (bs.length > 1 ? `${bs.length} transactions, sent one after another; sign each in your wallet. Each one is priced again just before it is sent, and stops if prices moved past your slippage limit since now. ` : 'One transaction. ')
        + 'Each pool is approved for exactly what it takes, and every swap has a minimum: if a price moves past it, that transaction cancels and nothing in it is traded. The 0.1% aggregator fee applies only to sales that use no A Few Pools pool.',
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
  function init() {
    if (!$('dust')) return;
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
      $('dsNote').textContent = ''; schedule();
    });
    $('dsGo').onclick = A().guarded(go);
    paintGo('Find your small balances first');
  }
  // test hooks only (AB-039: never on the live site)
  if (window.AFP_TEST === true) window.AFPDustTest = { TARGETS, MAX_PICK, manaFor, candidates, koinSellable, autoPick, batchesOf: p => batches(p), problems: () => problems(), go: () => go(), scan: () => scan(), quoteNow: () => quote(), set: (target, found, pick) => { TARGET = target; FOUND = found; PICK = new Set(pick); }, legsFor: () => legsFor(), pick: () => [...PICK] };
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init); else init();
})();
