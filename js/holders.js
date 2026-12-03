// Token holders page (moved out of holders.html so the page can forbid inline scripts).
(() => {
  const RAW = 'https://raw.githubusercontent.com/bawcejawn/A-Few-Pools/stats/';
  const qs = new URLSearchParams(location.search);
  const CFG = window.POOLS_CONFIG || {};
  const $ = id => document.getElementById(id);
  const esc = s => String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const fmt = (x, d = 2) => (+x).toLocaleString(undefined, { maximumFractionDigits: d, minimumFractionDigits: 0 });
  const big = s => { try { return BigInt(s); } catch (e) { return 0n; } };
  const amount = (raw, dec) => Number(big(raw)) / 10 ** dec;
  const ago = iso => { const m = Math.round((Date.now() - new Date(iso)) / 60000); return m < 1 ? 'just now' : m < 60 ? m + ' min ago' : Math.round(m / 60) + ' h ago'; };
  const short = a => `${a.slice(0, 6)}…${a.slice(-4)}`;
  // amounts: whole numbers when large, more digits when small (vETH)
  const amt = x => fmt(x, x >= 1000 ? 0 : x >= 1 ? 2 : 6);

  let INDEX = [], TOKEN = '', DATA = null, rows = [];
  const LABELS = {};
  const baseLabels = () => { for (const k of Object.keys(LABELS)) delete LABELS[k]; LABELS['17sSArs9dkLDbDjt9Vj3vjKz3Uw3o7pvQJ'] = { kind: 'bot', text: 'A Few Pools bot' };
    // KoinCity contracts hold tokens for many users (staking pools and time locks are ids inside one contract each),
    // so they are not single holders. Addresses as used by koincity.com (March 2025 bundle).
    LABELS['1JpcbhG3PtPyDS8yumjoBC4EPHnN9tQVwQ'] = { kind: 'shared', text: 'KoinCity staking contract' };
    LABELS['1FT1D2jLKeeEFcfG5Zo7WKfYNHH9MMeK5N'] = { kind: 'shared', text: 'KoinCity token lock contract' }; };
  const lab = r => r.label || LABELS[r.a];
  const isPool = r => lab(r) && (lab(r).kind === 'pool' || lab(r).kind === 'own');
  const isShared = r => lab(r) && lab(r).kind === 'shared'; // staking / lock contracts: tokens of many users
  // "Buy" button for official tokens: opens the swap prefilled (js/official-tokens.js buyLink)
  const buyBtn = (id, S) => { const u = window.OFFICIAL_TOKENS && window.OFFICIAL_TOKENS.buyLink ? window.OFFICIAL_TOKENS.buyLink(id) : ''; return u ? `<span><a class="buyBtn" href="${esc(u)}">Buy ${esc(S)}</a></span>` : ''; };
  const sym = s => (s === 'koin' ? 'KOIN' : s);

  // KoinDX: every pair contract and its two tokens (fetched once)
  let KDX = null;
  async function koindxPools() {
    if (!KDX) {
      KDX = {};
      try {
        for (let pg = 1; pg < 12; pg++) {
          const j = await (await fetch(`https://api.koindx.com/v2/pairs?pageSize=100&page=${pg}`)).json();
          for (const p of j.result || []) KDX[p.id] = `${sym(p.token0.symbol)}/${sym(p.token1.symbol)}`;
          if (!j.result || j.result.length < 100) break;
        }
      } catch (e) { console.warn('koindx pairs', e); }
    }
    for (const [id, pair] of Object.entries(KDX)) LABELS[id] = { kind: 'pool', text: `KoinDX pool · ${pair}` };
  }
  // A Few Pools: one contract holds all its pools; list the ones with this token
  // A Few Pools keeps all its pools in one contract (like Uniswap v4 or Balancer). The contract's balance is
  // split back into one row per pool here, using each pool's own reserves, so the list reads like separate pools.
  let OWN = [];
  async function ownPools(tokenSym) {
    OWN = [];
    const C = (CFG.contract || '').trim(); if (!C || !window.Contract) return;
    LABELS[C] = { kind: 'own', text: 'A Few Pools contract' };
    try {
      const provider = new Provider([...new Set([CFG.rpc || 'https://api.koinos.io', 'https://api.koinosblocks.com'])]);
      const pool = new Contract({ id: C, abi: POOL_ABI, provider });
      const others = INDEX.filter(t => t.token !== TOKEN);
      await Promise.all(others.map(async t => {
        try {
          const r = (await pool.functions.get_pool({ token_a: TOKEN, token_b: t.token })).result;
          if (!r || !r.exists) return;
          const mineA = r.token_a === TOKEN;
          OWN.push({ pair: `${tokenSym}/${t.symbol}`, fee: (+r.fee_bps) / 100, reserve: big(mineA ? r.reserve_a : r.reserve_b), ownerFees: big(mineA ? r.owner_fees_a : r.owner_fees_b) });
        } catch (e) {}
      }));
      OWN.sort((x, y) => (y.reserve > x.reserve ? 1 : -1));
    } catch (e) {}
  }
  function splitOwnRows(dec, supply) {
    const C = (CFG.contract || '').trim();
    const i = rows.findIndex(r => r.a === C && !r.label);
    if (i < 0 || !OWN.length) return;
    const total = rows[i].amt;
    const out = OWN.map(p => ({ a: C, amt: amount(p.reserve, dec), label: { kind: 'own', text: `A Few Pools · ${p.pair} ${p.fee}%` } }));
    const rest = total - out.reduce((s, r) => s + r.amt, 0);
    // the operator's unclaimed fee share isn't listed publicly (the owner sees it on the pools page); it still counts as held by the pool contract
    if (rest > total * 1e-9 && rest > 0) out.push({ a: C, amt: rest, hidden: true, label: { kind: 'own', text: 'A Few Pools contract' } });
    rows.splice(i, 1, ...out.map(r => ({ ...r, pct: supply ? r.amt / supply * 100 : 0 })));
    rows.sort((x, y) => y.amt - x.amt);
    let k = 0; rows.forEach(r => { r.rank = r.hidden ? 0 : ++k; });
  }

  function render() {
    const q = $('q').value.trim().toLowerCase();
    const only = $('onlyPools').checked, hide = $('noPools').checked;
    const show = rows.filter(r => !r.hidden && (!only || isPool(r)) && (!hide || !isPool(r)) && (!q || r.a.toLowerCase().includes(q) || (lab(r) ? lab(r).text.toLowerCase().includes(q) : false)));
    const top = show.slice(0, 1000);
    const max = rows.length ? rows[0].pct : 1;
    $('rows').innerHTML = top.length ? top.map(r => `<tr><td>${r.rank}</td>
      <td class="addr"><a href="https://koinosscan.com/address/${esc(r.a)}" target="_blank" rel="noopener">${esc(r.a)}</a></td>
      <td class="what">${lab(r) ? `<span class="tag ${lab(r).kind}">${esc(lab(r).text)}</span>` : ''}</td>
      <td>${amt(r.amt)}</td><td>${r.pct.toFixed(r.pct < 0.01 ? 4 : 2)}%<span class="bar" style="width:${Math.max(2, Math.round(r.pct / (max || 1) * 80))}px"></span></td></tr>`).join('')
      : `<tr><td colspan="5" class="mute">${q || only ? 'No holder matches that.' : 'No holders yet.'}</td></tr>`;
    const listed = rows.length < DATA.holderCount ? ` (largest ${rows.length.toLocaleString()} listed)` : '';
    $('count').textContent = q || only || hide ? `${show.length.toLocaleString()} shown${listed}` : listed.trim();
  }

  // Donut: holders only (no liquidity pools). Top 7 + everyone else; shares are of the tokens held outside pools.
  const HUES = ['#338ced', '#e76624', '#00a888', '#d28e05', '#e24d8b', '#0aac23', '#9887ef'], REST = '#4a505c';
  function donut() {
    const S = DATA.symbol, dec = DATA.decimals;
    const held = amount(DATA.heldTotal || '0', dec) || rows.reduce((a, r) => a + r.amt, 0);
    const inPools = rows.filter(isPool).reduce((a, r) => a + r.amt, 0);
    const inShared = rows.filter(isShared).reduce((a, r) => a + r.amt, 0);
    const people = rows.filter(r => !isPool(r) && !isShared(r));
    const outside = held - inPools - inShared; // everything not in a pool or staking/lock contract, incl. holders past the listed top
    const nPeople = DATA.holderCount - new Set(rows.filter(r => isPool(r) || isShared(r)).map(r => r.a)).size;
    $('donutTitle').textContent = inShared > 0 ? `Who holds ${S}, leaving out liquidity pools and staking/lock contracts` : `Who holds ${S}, leaving out liquidity pools`;
    if (!(outside > 0)) { $('donut').innerHTML = ''; $('legend').innerHTML = ''; $('donutSub').textContent = ''; return; }
    const top = people.slice(0, 7);
    const parts = top.map((r, i) => ({ name: lab(r) ? lab(r).text : short(r.a), addr: r.a, amt: r.amt, color: HUES[i] }));
    const restAmt = outside - top.reduce((a, r) => a + r.amt, 0);
    if (restAmt > 0) parts.push({ name: `${Math.max(0, nPeople - top.length).toLocaleString()} other holders`, amt: restAmt, color: REST });
    $('donutSub').textContent = `${nPeople.toLocaleString()} holders keep ${amt(outside)} ${S} (${(outside / held * 100).toFixed(1)}% of the ${amt(held)} ${S} held); the other ${amt(inPools)} ${S} (${(inPools / held * 100).toFixed(1)}%) sits in liquidity pools${inShared > 0 ? ` and ${amt(inShared)} ${S} (${(inShared / held * 100).toFixed(1)}%) in staking and lock contracts` : ''}. Shares below are out of the ${amt(outside)} ${S} held directly.`;
    const cx = 110, cy = 110, R = 100, r0 = 64; let a0 = -Math.PI / 2;
    const pt = (rad, a) => [cx + rad * Math.cos(a), cy + rad * Math.sin(a)];
    const arc = (a1, a2) => {
      const bigArc = a2 - a1 > Math.PI ? 1 : 0, [x1, y1] = pt(R, a1), [x2, y2] = pt(R, a2), [x3, y3] = pt(r0, a2), [x4, y4] = pt(r0, a1);
      return `M${x1},${y1}A${R},${R} 0 ${bigArc} 1 ${x2},${y2}L${x3},${y3}A${r0},${r0} 0 ${bigArc} 0 ${x4},${y4}Z`;
    };
    const paths = parts.map((p, i) => {
      p.pct = p.amt / outside * 100;
      const a1 = a0, a2 = a0 + Math.max(p.amt / outside * 2 * Math.PI, 0.0001); a0 = a2;
      return `<path data-i="${i}" d="${arc(a1, Math.min(a2, a1 + 2 * Math.PI - 0.0001))}" fill="${p.color}" stroke="var(--panel)" stroke-width="2"><title>${esc(p.name)}: ${amt(p.amt)} ${esc(S)} (${p.pct.toFixed(1)}%)</title></path>`;
    }).join('');
    $('donut').innerHTML = paths + `<text x="110" y="104" text-anchor="middle" fill="var(--ink)" font-size="22" font-weight="700">${nPeople.toLocaleString()}</text><text x="110" y="124" text-anchor="middle" fill="var(--mute)" font-size="12">holders</text>`;
    $('legend').innerHTML = parts.map((p, i) => `<li data-i="${i}"><span class="sw" style="background:${p.color}"></span><span class="nm" title="${esc(p.addr || p.name)}">${esc(p.name)}</span><span class="amt">${amt(p.amt)} ${esc(S)}</span><span class="pc">${p.pct.toFixed(1)}%</span></li>`).join('');
    const hi = i => {
      $('donut').classList.toggle('hov', i != null);
      $('donut').querySelectorAll('path').forEach(el => el.classList.toggle('on', el.dataset.i === String(i)));
      $('legend').querySelectorAll('li').forEach(el => el.classList.toggle('on', el.dataset.i === String(i)));
    };
    for (const el of [...$('donut').querySelectorAll('path'), ...$('legend').querySelectorAll('li')]) { el.onmouseenter = () => hi(el.dataset.i); el.onmouseleave = () => hi(null); }
  }

  async function loadIndex() {
    try { INDEX = await (await fetch(RAW + 'holders-index.json?t=' + Date.now())).json(); } catch (e) { INDEX = []; }
    if (!INDEX.length) INDEX = [{ token: '17t977jJZ7DYKPQsjqtStbpvmde1DditXW', symbol: 'UP', complete: true }];
    const want = TOKEN || qs.get('token') || (INDEX.find(t => t.symbol === 'KOIN') || INDEX[0]).token;
    $('tok').innerHTML = INDEX.map(t => `<option value="${esc(t.token)}">${esc(t.symbol)}${t.complete ? '' : ' (partial)'}</option>`).join('');
    $('tok').value = INDEX.some(t => t.token === want) ? want : INDEX[0].token;
    $('tokNote').textContent = `${INDEX.length} tokens · every token in A Few Pools`;
  }

  async function load() {
    TOKEN = $('tok').value;
    baseLabels();
    try {
      const r = await fetch(`${RAW}holders-${encodeURIComponent(TOKEN)}.json?t=${Date.now()}`);
      if (!r.ok) throw new Error(r.status === 404 ? 'not built yet' : 'HTTP ' + r.status);
      DATA = await r.json();
    } catch (e) {
      $('stat').textContent = `The holder list for this token isn't ready yet (${e.message}). It's built by a job that runs every few hours; this page fills in once it's done.`;
      $('rows').innerHTML = '<tr><td colspan="5" class="mute">—</td></tr>'; $('donut').innerHTML = ''; $('legend').innerHTML = ''; $('donutSub').textContent = ''; $('building').hidden = true;
      return;
    }
    // stats-branch values are data: counts are forced to numbers before they reach the page
    if (DATA.holderCount != null) { DATA.holderCount = Number(DATA.holderCount); if (!isFinite(DATA.holderCount)) DATA.holderCount = null; }
    if (DATA.holderCount == null) { DATA.holderCount = DATA.holders.length; DATA.heldTotal = DATA.holders.reduce((s, h) => s + big(h.b), 0n).toString(); DATA.complete = true; }
    const dec = DATA.decimals, supply = amount(DATA.totalSupply, dec) || 0, S = DATA.symbol;
    rows = DATA.holders.map((h, i) => { const a = amount(h.b, dec); return { rank: i + 1, a: h.a, amt: a, pct: supply ? a / supply * 100 : 0 }; });
    document.title = `${S} holders · A Few Pools`;
    $('title').firstChild.textContent = `${S} holders`;
    const b = $('building');
    b.hidden = !!DATA.complete && DATA.source !== 'koinosscan';
    if (DATA.source === 'koinosscan') b.textContent = `Complete list of ${DATA.holderCount.toLocaleString()} ${S} holders from KoinosScan's public indexer (the 25 largest balances are re-checked on the chain each update). Updated ${new Date(DATA.updated).toLocaleString()}.`;
    if (!DATA.complete) b.textContent = DATA.activeSince ? `Partial list: every ${S} account active since ${new Date(DATA.activeSince).toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' })} (${Math.round(DATA.historyRead / DATA.historyTotal * 100)}% of ${DATA.historyTotal.toLocaleString()} history entries read). Accounts that haven't moved ${S} since then aren't listed yet; the list reaches further back every few hours.` : `Still building: ${Math.round(DATA.historyRead / DATA.historyTotal * 100)}% of ${S}'s ${DATA.historyTotal.toLocaleString()} history entries read. It grows every few hours until it's complete.`;
    const paint = () => {
      const inPools = rows.filter(isPool).reduce((a, r) => a + r.pct, 0), nPools = rows.filter(r => isPool(r) && !r.hidden).length;
      const top10 = rows.filter(r => !r.hidden).slice(0, 10).reduce((s, r) => s + r.pct, 0);
      const inShared = rows.filter(isShared).reduce((a, r) => a + r.pct, 0);
      $('stat').innerHTML = `<span><b>${DATA.holderCount.toLocaleString()}</b> holders</span><span>Supply <b>${amt(supply)}</b> ${esc(S)}</span>
        <span>Top 10 hold <b>${top10.toFixed(1)}%</b></span><span>In <b>${nPools}</b> liquidity pools: <b>${inPools.toFixed(1)}%</b></span>${inShared > 0 ? `<span>In staking &amp; locks: <b>${inShared.toFixed(1)}%</b></span>` : ''}<span>Updated <b>${ago(DATA.updated)}</b></span>${buyBtn(DATA.token, S)}
        <span>Token <a href="https://koinosscan.com/address/${esc(DATA.token)}" target="_blank" rel="noopener">${esc(short(DATA.token))}</a></span>`;
      render(); donut();
    };
    // show the list straight away, then again once pools are named (KoinDX's pair list takes a few seconds)
    paint();
    const me = TOKEN;
    await Promise.all([koindxPools(), ownPools(S)]);
    if (me === TOKEN) { splitOwnRows(dec, supply); paint(); }
  }

  $('q').addEventListener('input', render);
  $('onlyPools').addEventListener('change', () => { if ($('onlyPools').checked) $('noPools').checked = false; render(); });
  $('noPools').addEventListener('change', () => { if ($('noPools').checked) $('onlyPools').checked = false; render(); });
  $('tok').addEventListener('change', () => {
    const u = new URL(location.href); u.searchParams.set('token', $('tok').value); history.replaceState(null, '', u);
    $('q').value = ''; load();
  });
  loadIndex().then(load);
  setInterval(() => loadIndex().then(load), 10 * 60e3);
})();
