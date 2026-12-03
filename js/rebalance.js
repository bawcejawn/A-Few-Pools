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
  const manaFor = (segs, fee) => 1.5 + 1.8 * segs + (fee ? 0.5 : 0);
  const OFF = () => ((window.OFFICIAL_TOKENS || {}).koinos || []);
  const idOf = sym => (OFF().find(t => t.sym === sym) || {}).id;
  const isOff = id => OFF().some(t => t.id === id);
  // Ready-made mixes. Simple starting points, not advice: every Basket can be edited before anything is sent.
  const BASKETS = [
    { key: 'core', name: 'Koinos core', note: 'KOIN and VHP, the two native tokens', mix: [['KOIN', 60], ['VHP', 40]] },
    { key: 'dollar', name: 'Dollar stable', note: 'Both bridged dollars, half each', mix: [['vUSDT', 50], ['vUSDC', 50]] },
    { key: 'balanced', name: 'Balanced', note: 'KOIN, ETH and dollars', mix: [['KOIN', 40], ['vETH', 20], ['vUSDT', 20], ['vUSDC', 20]] },
    { key: 'producer', name: 'Producer', note: 'Mostly VHP, for block production', mix: [['VHP', 70], ['KOIN', 30]] },
  ];
  let FROM = null, ROWS = [], PLAN = null, seq = 0, timer = null, BUSY = false;

  // ---------- inputs ----------
  const tok = id => E().tok(id);
  const dec = id => tok(id).dec;
  const pctBps = v => { const x = parseFloat(String(v).replace(',', '.')); return x > 0 && x <= 100 ? Math.round(x * 100) : 0; };
  const total = () => ROWS.reduce((s, r) => s + pctBps(r.pct), 0);
  function choices() {
    // official tokens first, then the rest of KoinDX's token list; never a token that isn't on a list (AB-003)
    const all = E().tokens().filter(t => t.listed);
    const off = OFF().map(o => all.find(t => t.id === o.id) || { id: o.id, sym: o.sym, dec: o.dec, listed: true });
    const rest = all.filter(t => !isOff(t.id)).sort((a, b) => a.sym.localeCompare(b.sym));
    return { off, rest };
  }
  function options(sel) {
    const { off, rest } = choices();
    const o = t => `<option value="${esc(t.id)}"${t.id === sel ? ' selected' : ''}>${esc(t.sym)}${isOff(t.id) ? '' : ' · ' + esc(t.id.slice(0, 5)) + '…'}</option>`;
    return `<optgroup label="Official">${off.map(o).join('')}</optgroup>` + (rest.length ? `<optgroup label="Other KoinDX tokens">${rest.map(o).join('')}</optgroup>` : '');
  }
  function useBasket(key) {
    const b = BASKETS.find(x => x.key === key); if (!b) return;
    ROWS = b.mix.map(([sym, pct]) => ({ to: idOf(sym), pct: String(pct) })).filter(r => r.to);
    document.querySelectorAll('#rbBaskets button').forEach(x => x.classList.toggle('on', x.dataset.b === key));
    paintRows(); schedule();
  }
  function paintRows() {
    $('rbRows').innerHTML = ROWS.map((r, i) => `<div class="rbRow" data-i="${i}">
      <select class="rbTok" aria-label="Target token ${i + 1}">${options(r.to)}</select>
      <span class="rbPctW"><input class="rbPct" inputmode="decimal" aria-label="Percent for target ${i + 1}" value="${esc(r.pct)}" placeholder="0">%</span>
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
  const manaOf = b => manaFor(b.reduce((n, l) => n + E().segCount(l.r), 0), b.some(l => l.r.fee));
  const impactOf = l => {
    const r = l.r; if (!r || !r.spot) return 0;
    const exec = A().fromRaw(r.out, dec(l.to)) / A().fromRaw(l.amt, dec(FROM)), spot = r.spot * 10 ** (dec(FROM) - dec(l.to));
    return Math.max(0, (1 - exec / spot) * 100);
  };
  const fmtAmt = (raw, id) => A().fmt(A().fromRaw(raw, dec(id)), 6);
  const usdOf = (id, raw) => { try { const t = tok(id), T = A().T[t.sym]; if (!T || T.id !== id) return 0; return A().fromRaw(raw, t.dec) * A().pxOf(t.sym); } catch (e) { return 0; } };

  function schedule() { clearTimeout(timer); PLAN = null; paintTotal(); paintGo(); timer = setTimeout(quote, 450); }
  async function quote() {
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
    let usdIn = usdOf(P.from, P.amt), usdOut = 0, priced = !!usdIn, fee = 0n;
    const rows = P.legs.map(l => {
      const t = tok(l.to);
      if (l.keep) { const u = usdOf(l.to, l.amt); usdOut += u; priced = priced && !!u; return `<tr><td><b>${esc(t.sym)}</b></td><td>${l.pct / 100}%</td><td>${fmtAmt(l.amt, P.from)}</td><td colspan="3" class="mute">Kept as is, no swap</td></tr>`; }
      if (!l.r) { priced = false; return `<tr><td><b>${esc(t.sym)}</b></td><td>${l.pct / 100}%</td><td>${fmtAmt(l.amt, P.from)}</td><td colspan="3" class="warn">No route for this amount right now</td></tr>`; }
      if (l.r.fee) fee += l.r.fee.feeIn;
      const u = usdOf(l.to, l.r.out); usdOut += u; priced = priced && !!u;
      const imp = impactOf(l);
      const route = l.r.parts.map(p => E().routeText(p.route)).join(' + '); // routeText is already escaped (symbols) with the tags removed
      return `<tr><td><b>${esc(t.sym)}</b></td><td>${l.pct / 100}%</td><td>${fmtAmt(l.amt, P.from)}</td><td>${fmtAmt(l.r.out, l.to)}<small class="mute"> at least ${fmtAmt(l.r.out * k / 10000n, l.to)}</small></td><td class="${imp > 5 ? 'warn' : ''}">${A().fmt(imp, 2)}%</td><td class="rbRoute">${route}</td></tr>`;
    }).join('');
    $('rbPlan').innerHTML = `<table><thead><tr><th>Token</th><th>Share</th><th>You put in</th><th>You get about</th><th>Price impact</th><th>Route</th></tr></thead><tbody>${rows}</tbody></table>`;
    const nTx = P.batches.length, mana = P.batches.reduce((s, b) => s + manaOf(b), 0), have = A().W && A().W.address ? A().W.mana : null;
    const lines = [
      ['Transactions', nTx ? `${nTx} (you sign ${nTx === 1 ? 'once' : nTx + ' times'})` : 'none'],
      ['Mana it may use', `about ${A().fmt(mana, 1)} KOIN${have != null ? ` (you have ${A().fmt(have, 1)})` : ''}`],
      ['Aggregator fee', fee > 0n ? `${fmtAmt(fee, P.from)} ${esc(tok(P.from).sym)} (0.1% of the legs that use no A Few Pools pool)` : 'Waived'],
      ['Slippage limit', `${Number(A().slipBps()) / 100}% per swap`],
    ];
    if (priced && usdIn) lines.push(['Value in → out', `$${A().fmt(usdIn, 2)} → about $${A().fmt(usdOut, 2)}`]);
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
    const amt = A().toRaw($('rbIn').value || '0', dec(from)); if (!(amt > 0n)) throw new Error('Enter an amount.');
    const bal = await E().balance(from);
    if (bal != null && amt > bal) throw new Error(`You have ${fmtAmt(bal, from)} ${tok(from).sym}; that is less than this amount.`);
    // fresh prices right before the review (as the swap box does)
    E().fresh(); await A().loadPools();
    const legs = await E().planLegs(from, legsFor(amt));
    if (legs.some(l => !l.keep && !l.r)) throw new Error('A token has no route for this amount right now.');
    const bs = batches(legs); if (!bs.length) throw new Error('Nothing to swap: every target is the token you start with.');
    PLAN = { amt, from: from, legs, batches: bs }; paintPlan();
    const fee = legs.reduce((s, l) => s + (l.r && l.r.fee ? l.r.fee.feeIn : 0n), 0n);
    const rows = [['You put in', `${fmtAmt(amt, from)} ${tok(from).sym}`]];
    for (const l of legs) rows.push([`${tok(l.to).sym} (${l.pct / 100}%)`, l.keep ? `${fmtAmt(l.amt, from)} kept` : `about ${fmtAmt(l.r.out, l.to)}, at least ${fmtAmt(l.r.out * k() / 10000n, l.to)}`]);
    rows.push(['Aggregator fee', fee > 0n ? `${fmtAmt(fee, from)} ${tok(from).sym} (0.1%)` : 'Waived', fee > 0n ? '' : 'up']);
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
        const res = last = await A().send(ops, `Rebalance ${i + 1}/${bs.length}: ${tok(from).sym} → ${b.map(l => tok(l.to).sym).join(', ')}`, { rcMax: Math.ceil(manaOf(b) * 2 * 1e8) });
        done.push(...b.map(l => tok(l.to).sym));
        if (i < bs.length - 1 && !(res && res.confirmed)) throw new Error(`Transaction ${i + 1} was sent but is not confirmed yet, so the next one was not sent (it would be priced on old pools). Check "Your activity", then press Rebalance again for the rest.`);
      }
      if (last && last.confirmed) { $('rbStatus').textContent = 'Rebalance done. Your new balances are in the wallet panel.'; A().toast('Rebalance done', 'ok'); }
      else $('rbStatus').textContent = 'All transactions were sent; the last one is not confirmed yet. Check "Your activity" in a minute.';
    } catch (e) {
      $('rbStatus').textContent = done.length ? `Stopped. Already done: ${done.join(', ')}. ${e && e.message || e}` : String(e && e.message || e);
      throw e;
    } finally { BUSY = false; lock(false); schedule(); }
  }

  // while a rebalance is sending, nothing on this panel can change what the next transaction does
  const lock = on => { document.querySelectorAll('#rebalance input, #rebalance select, #rebalance button').forEach(x => { if (x.id !== 'rbGo') x.disabled = on; }); if (!on) $('rbAdd').disabled = ROWS.length >= MAX_TARGETS; };
  // ---------- wiring ----------
  async function setFrom(id) { FROM = id; $('rbFrom').innerHTML = options(id); await paintBal(); schedule(); }
  async function paintBal() {
    const b = FROM && A().W && A().W.address ? await E().balance(FROM) : null;
    $('rbBal').textContent = b != null ? `Balance: ${fmtAmt(b, FROM)} ${tok(FROM).sym}` : '';
  }
  const CSS = `
.rbBaskets{display:grid;grid-template-columns:repeat(auto-fit,minmax(170px,1fr));gap:8px;margin-bottom:14px}
.rbBaskets button{font:inherit;text-align:left;padding:10px 12px;border-radius:10px;border:1px solid var(--line,#2c323e);background:#151820;color:var(--ink,#e8eaee);cursor:pointer;display:flex;flex-direction:column;gap:3px}
.rbBaskets button:hover{border-color:#566079}.rbBaskets button.on{border-color:#3ecf8e;background:#13211b}
.rbBaskets small{font-size:12.5px;color:var(--ink,#e8eaee)}.rbBaskets small.mute{color:var(--mute,#8a909c)}
.rbGrid{display:grid;grid-template-columns:minmax(0,1fr) minmax(0,1fr);gap:18px}
@media(max-width:760px){.rbGrid{grid-template-columns:minmax(0,1fr)}}
.rbHead{display:flex;justify-content:space-between;align-items:center;margin:12px 0 6px}
.rbTotal{font-size:13px;font-weight:600}.rbTotal.ok{color:#3ecf8e}.rbTotal.bad{color:#f0b429}
.rbRow{display:flex;gap:8px;align-items:center;margin-bottom:6px}
.rbRow select{flex:1;min-width:0;font:inherit;font-size:16px;padding:8px;border-radius:8px;background:#0f1115;color:var(--ink,#e8eaee);border:1px solid var(--line,#2c323e)}
.rbPctW{display:flex;align-items:center;gap:4px;color:var(--mute,#8a909c)}
.rbPct{width:72px;font:inherit;font-size:16px;padding:8px;border-radius:8px;background:#0f1115;color:var(--ink,#e8eaee);border:1px solid var(--line,#2c323e);text-align:right}
.rbDel{font:inherit;font-size:18px;line-height:1;width:34px;height:34px;border-radius:8px;border:1px solid var(--line,#2c323e);background:none;color:var(--mute,#8a909c);cursor:pointer}
.rbBtns{display:flex;gap:8px;margin-top:8px;flex-wrap:wrap}
.rbPlan{margin-top:14px}.rbPlan table{width:100%}.rbPlan small{display:block}.rbRoute{font-size:12.5px;color:var(--mute,#8a909c)}`;
  function init() {
    if (!$('rebalance')) return;
    if (!window.AFP || !window.AFPSwapEngine || !window.OFFICIAL_TOKENS || !A().KDX_DONE) return setTimeout(init, 200);
    if (!$('rbCss')) { const st = document.createElement('style'); st.id = 'rbCss'; st.textContent = CSS; document.head.appendChild(st); }
    $('rbBaskets').innerHTML = BASKETS.map(b => `<button type="button" data-b="${b.key}"><b>${esc(b.name)}</b><small>${b.mix.map(([s, p]) => `${esc(s)} ${p}%`).join(' · ')}</small><small class="mute">${esc(b.note)}</small></button>`).join('');
    $('rbBaskets').onclick = e => { const b = e.target.closest('button[data-b]'); if (b) useBasket(b.dataset.b); };
    $('rbRows').addEventListener('change', e => { const row = e.target.closest('.rbRow'); if (!row) return; const i = +row.dataset.i; if (e.target.classList.contains('rbTok')) { ROWS[i].to = e.target.value; clearBasket(); schedule(); } });
    $('rbRows').addEventListener('input', e => { const row = e.target.closest('.rbRow'); if (!row || !e.target.classList.contains('rbPct')) return; ROWS[+row.dataset.i].pct = e.target.value; clearBasket(); schedule(); });
    $('rbRows').addEventListener('click', e => { const row = e.target.closest('.rbRow'); if (!row || !e.target.classList.contains('rbDel')) return; ROWS.splice(+row.dataset.i, 1); clearBasket(); paintRows(); schedule(); });
    $('rbAdd').onclick = () => { if (ROWS.length >= MAX_TARGETS) return; const used = new Set(ROWS.map(r => r.to)); const next = OFF().find(t => !used.has(t.id)) || choices().rest.find(t => !used.has(t.id)); ROWS.push({ to: next ? next.id : idOf('KOIN'), pct: '' }); clearBasket(); paintRows(); schedule(); };
    $('rbEven').onclick = () => { const n = ROWS.length; if (!n) return; const base = Math.floor(10000 / n); ROWS.forEach((r, i) => { r.pct = String((i === n - 1 ? 10000 - base * (n - 1) : base) / 100); }); clearBasket(); paintRows(); schedule(); };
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
      $('rbIn').value = String(A().fromRaw(x, dec(FROM))); schedule();
    };
    $('rbGo').onclick = A().guarded(go);
    if (A().onRefresh) A().onRefresh.push(() => { paintBal(); });
    setFrom(idOf('KOIN'));
    useBasket('balanced');
  }
  const clearBasket = () => document.querySelectorAll('#rbBaskets button').forEach(x => x.classList.remove('on'));
  // test hooks only (AB-039: never on the live site)
  if (window.AFP_TEST === true) window.AFPRebalanceTest = { BASKETS, manaFor, pctBps, batchesOf: plan => batches(plan), set: (from, rows) => { FROM = from; ROWS = rows; }, legsFor: a => legsFor(a), problems: () => problems(), go: () => go() };
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init); else init();
})();
