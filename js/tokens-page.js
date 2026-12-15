// Tokens page: the token finder (js/token-finder.js) on top, then the official list (js/official-tokens.js) with
// copy buttons and explorer links. Read only: nothing here signs or sends. Every name from KoinDX is escaped.
(() => {
  const $ = id => document.getElementById(id);
  const O = window.OFFICIAL_TOKENS;
  const F = window.AFPFinder, S = window.AFPSafety;
  const esc = s => String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const EXP = { koinos: a => `https://koinosscan.com/address/${a}`, ethereum: a => `https://etherscan.io/token/${a}`, solana: a => `https://solscan.io/token/${a}` };
  const NET = { koinos: 'Koinos', ethereum: 'Ethereum', solana: 'Solana' };
  const acts = (net, id) => `<div class="acts"><button type="button" data-copy="${esc(id)}">Copy</button><a href="${EXP[net](id)}" target="_blank" rel="noopener">${net === 'koinos' ? 'KoinosScan' : net === 'ethereum' ? 'Etherscan' : 'Solscan'}</a></div>`;
  const buy = (net, id) => { const u = net === 'koinos' && O.buyLink ? O.buyLink(id) : ''; return u ? `<a class="buyBtn" href="${esc(u)}">Buy</a>` : ''; };
  const row = (net, t, i) => `<tr><td><div class="sym">${esc(t.sym)}</div><div class="nm">${esc(t.name)}</div>${buy(net, t.id)}</td>
    <td><div class="addr">${esc(t.id)}</div>${acts(net, t.id)}${t.note ? `<div class="note">${esc(t.note)}</div>` : ''}</td></tr>`;
  $('tK').innerHTML = O.koinos.map((t, i) => row('koinos', t, i)).join('');
  $('tE').innerHTML = O.ethereum.map((t, i) => row('ethereum', t, i)).join('');
  $('tC').innerHTML = O.contracts.map(c => `<tr><td><div class="nm" style="color:var(--ink)">${esc(c.name)}</div></td><td><div class="addr">${esc(c.id)}</div>${acts(c.net, c.id).replace('/token/', '/address/')}</td><td class="hideS">${NET[c.net]}</td></tr>`).join('');
  $('tN').innerHTML = O.notThese.map(c => `<li><b>${esc(c.short)}</b> (${NET[c.net]}): <span class="addr">${esc(c.id)}</span> — <span>${esc(c.note)}</span></li>`).join('');
  document.addEventListener('click', e => {
    const b = e.target.closest('[data-copy]'); if (!b) return;
    navigator.clipboard.writeText(b.dataset.copy).then(() => { b.textContent = 'Copied ✓'; setTimeout(() => { b.textContent = 'Copy'; }, 1500); }, () => {});
  });
  if (!F) return;

  // ---------- the finder ----------
  const D = { list: [], pairs: [], ours: null };
  let T = new Map(), OPEN = '', SHOW = 12, kdxFailed = false, loading = 3;
  const rebuild = () => { T = F.build({ official: O.koinos, notThese: O.notThese, list: D.list, pairs: D.pairs, ours: D.ours, safety: S }); render(); };
  const sym = id => { const t = T.get(id); return t ? t.sym : id.slice(0, 6) + '…'; };
  const BADGE = { official: '✓ Official', listed: 'On KoinDX list', unlisted: 'Not on any list', lookalike: 'Look-alike', blocked: 'Copy of a real token' };
  const badge = t => `<span class="bdg b-${t.status}">${BADGE[t.status]}</span>`;
  // KOIN | USD (the visitor's choice, js/koin-value.js). KOIN values come from pool reserves only (t.koin, pool koin).
  const KV = window.KoinValue, inK = () => !!(KV && KV.get() === 'KOIN');
  const kfmt = x => (x >= 100 ? Math.round(x).toLocaleString('en-US') : x >= 1 ? x.toFixed(2) : x.toPrecision(3));
  const kDepth = x => (x >= 1 ? Math.round(x).toLocaleString('en-US') + ' KOIN' : x > 0 ? '< 1 KOIN' : '—');
  const noRoute = KV ? ` title="${esc(KV.NO_ROUTE)}"` : '';

  function safety(t) {
    if (t.status === 'official') return `<ul class="safe"><li class="ok">This is the address A Few Pools uses for ${esc(t.sym)}.</li>${t.note ? `<li>${esc(t.note)}</li>` : ''}</ul>`;
    if (t.status === 'lookalike') {
      const real = t.real && T.get(t.real);
      return `<ul class="safe"><li class="bad"><b>Look-alike:</b> <span>${esc(t.lookalike)}</span></li>${real ? `<li>The real one is <button type="button" class="fMore" data-open="${esc(real.id)}">${esc(real.sym)}</button>.</li>` : ''}</ul>`;
    }
    const c = S && S.card ? S.card({ sym: t.sym, id: t.id, official: false, listed: t.listed, blocked: t.blocked }, t.pools) : null;
    if (!c) return '<ul class="safe"><li class="bad">The token safety check did not load. Reload the page.</li></ul>';
    // the card's last line is about pools: the numbers above already say it, so only a thin pool's warning stays
    let lines = c.lines;
    if (c.level !== 'blocked' && t.pools.some(p => p.usd > 0)) lines = lines.slice(0, -1).concat(t.liq < (S.THIN_USD || 100) ? [{ bad: true, text: 'Very thin: small trades move the price a lot.' }] : []);
    return `<ul class="safe">${lines.map(l => `<li class="${l.bad ? 'bad' : 'ok'}">${esc(l.text)}</li>`).join('')}</ul>`;
  }
  function card(t) {
    const bad = t.status === 'blocked' || t.status === 'lookalike', price = bad ? 0 : t.price; // no price for a copy: it is not a reason to buy
    const k = inK(), each = bad ? 0 : t.koin || 0; // KOIN per token, from pool reserves
    const rows = k ? t.pools.slice().sort((x, y) => y.koin - x.koin) : t.pools;
    const pools = rows.slice(0, 8).map(p => `<tr><td translate="no">${esc(t.sym)}/${esc(sym(p.other))}</td><td>${esc(p.venue)}</td><td>${k ? kDepth(p.koin) : F.depth(p.usd)}</td></tr>`).join('');
    const isKoin = t.id === O.koinos[0].id;
    const fx = k
      ? `<div><b${each || isKoin || bad ? '' : noRoute}>${isKoin ? '1 KOIN' : each ? kfmt(each) + ' KOIN' : '—'}</b><span>Price (KOIN)</span></div>${price ? `<div><b>${F.usd(price)}</b><span>Price (USD)</span></div>` : ''}<div><b>${t.koinLiq ? kDepth(t.koinLiq) : '—'}</b><span>Deepest pool</span></div>`
      : `<div><b>${price ? F.usd(price) : '—'}</b><span>Price (USD)</span></div>${each && !isKoin ? `<div><b>${kfmt(each)}</b><span>KOIN each</span></div>` : ''}<div><b>${t.liq ? F.depth(t.liq) : '—'}</b><span>Deepest pool</span></div>`;
    const links = F.tradeLinks(t, O.koinos);
    const share = `tokens.html?token=${encodeURIComponent(t.id)}`;
    const btns = bad ? ''
      : links ? `<a class="go" href="${esc(links.buy)}">Buy ${esc(t.sym)}</a><a href="${esc(links.sell)}">Sell ${esc(t.sym)}</a>`
      : `<a class="go" href="./">Open the swap</a>`;
    return `<div class="fCard" id="fc-${esc(t.id)}">
      <h3><span translate="no">${esc(t.sym)}</span> ${badge(t)}</h3>${t.name ? `<div class="nm"${t.official ? '' : ' translate="no"'}>${esc(t.name)}</div>` : ''}
      <div class="addr" style="margin-top:6px">${esc(t.id)}</div>${acts('koinos', t.id)}
      <div class="fx">${fx}<div><b>${t.pools.length}</b><span>Pools</span></div></div>
      ${safety(t)}
      ${pools ? `<table class="pl"><tbody>${pools}</tbody></table>${t.pools.length > 8 ? `<p class="note">Showing the 8 deepest of ${t.pools.length} pools.</p>` : ''}` : '<p class="note">No pool trades it yet.</p>'}
      ${!links && btns ? `<p class="note">The swap pre-fills official tokens only. In the swap, tap the token button and paste this address (Copy above).</p>` : ''}
      <div class="fBtns">${btns}<button type="button" data-copy="${esc(location.origin + location.pathname.replace(/[^/]*$/, '') + share)}">Copy link to this token</button></div>
    </div>`;
  }
  if (typeof addEventListener === 'function') addEventListener('afp:unit', () => render());
  function render() {
    const q = $('tq').value, r = F.search(T, q, S && S.look);
    let msg;
    if (r.exact && !r.items.length) msg = `Not found in any pool or token list. A Few Pools has not checked this address. <a href="${EXP.koinos(esc(q.trim()))}" target="_blank" rel="noopener">Look it up on KoinosScan</a>.`;
    else if (q.trim() && !r.items.length) msg = 'No token matches. Try the symbol (like KOIN) or paste the address.';
    else if (loading) msg = 'Loading prices and pools…';
    else if (kdxFailed) msg = 'KoinDX did not answer, so only A Few Pools prices are shown. Reload to try again.';
    else msg = q.trim() ? (r.items.length === 1 ? '1 token found.' : `${r.items.length} tokens found.`) : 'Official tokens first, then the most traded.';
    $('fStat').innerHTML = msg;
    const items = r.items.slice(0, q.trim() ? 40 : SHOW);
    if (items.length === 1 && q.trim()) OPEN = items[0].id;
    $('fList').innerHTML = items.map(t => {
      const open = t.id === OPEN;
      return `<button type="button" class="fRow" data-id="${esc(t.id)}" aria-expanded="${open}">
        <span><span class="fs" translate="no">${esc(t.sym)}</span>${badge(t)}<span class="fn" style="display:block"${t.official ? '' : ' translate="no"'}>${esc(t.name || t.id)}</span></span>
        <span><span class="fp" style="display:block">${t.status === 'blocked' || t.status === 'lookalike' ? '—' : inK() ? (t.id === O.koinos[0].id ? '1 KOIN' : t.koin ? kfmt(t.koin) + ' KOIN' : '—') : t.price ? F.usd(t.price) : '—'}</span><span class="fd" style="display:block">${t.pools.length ? `Pools: ${t.pools.length}` : 'No pools'}</span></span>
      </button>${open ? card(t) : ''}`;
    }).join('');
    $('fMore').hidden = !!q.trim() || r.items.length <= SHOW;
  }
  const setUrl = id => { try { const u = new URL(location.href); if (id) u.searchParams.set('token', id); else u.searchParams.delete('token'); history.replaceState(null, '', u.href); } catch (e) {} };
  $('fList').addEventListener('click', e => {
    const o = e.target.closest('[data-open]');
    if (o) { OPEN = o.dataset.open; $('tq').value = ''; setUrl(OPEN); render(); const c = document.getElementById('fc-' + OPEN); if (c) c.scrollIntoView({ block: 'nearest' }); return; }
    const b = e.target.closest('.fRow'); if (!b) return;
    OPEN = OPEN === b.dataset.id ? '' : b.dataset.id; setUrl(OPEN); render();
  });
  let timer;
  $('tq').addEventListener('input', () => { clearTimeout(timer); timer = setTimeout(() => { OPEN = ''; render(); }, 120); });
  $('fMore').addEventListener('click', () => { SHOW += 24; render(); });
  // ?token=<address> (shared link) or ?q=<text>
  try {
    const p = new URLSearchParams(location.search), tk = p.get('token'), q = p.get('q');
    if (tk && F.isAddr(tk)) { $('tq').value = tk; OPEN = tk; } else if (q) $('tq').value = String(q).slice(0, 60);
  } catch (e) {}
  rebuild();

  // ---------- data (each part re-draws the list when it arrives) ----------
  const done = () => { loading--; rebuild(); };
  // KoinDX's pool list from this browser's last visit to the Pools page (2 days at most), so prices show at once
  try { const c = JSON.parse(localStorage.getItem('afp-kdx-pairs') || 'null'); if (c && Array.isArray(c.pairs) && Date.now() - c.at < 2 * 864e5) { D.pairs = c.pairs; rebuild(); } } catch (e) {}
  (async () => {
    try {
      const page = async pg => { const r = await fetch(`https://api.koindx.com/v2/pairs?pageSize=100&page=${pg}`); if (!r.ok) throw new Error('KoinDX ' + r.status); return (await r.json()).result || []; };
      const all = []; let more = true;
      for (const x of await Promise.all([1, 2, 3].map(pg => page(pg)))) { if (!more) break; all.push(...x); if (x.length < 100) more = false; }
      for (let pg = 4; more && pg < 12; pg++) { const x = await page(pg); all.push(...x); if (x.length < 100) more = false; }
      D.pairs = all;
    } catch (e) { if (!D.pairs.length) kdxFailed = true; }
    done();
  })();
  (async () => {
    try { const j = await (await fetch('https://tokens.koindx.com/mainnet.json')).json(); D.list = Array.isArray(j && j.tokens) ? j.tokens : []; } catch (e) {}
    done();
  })();
  (async () => {
    try { D.ours = await (await fetch('https://data.afewpools.com/stats/summary.json?t=' + Math.floor(Date.now() / 600e3))).json(); } catch (e) {}
    done();
    // any other token that has an A Few Pools pool (new pools appear here automatically)
    const extra = [...T.values()].filter(t => !t.official && t.pools.some(p => p.venue === 'A Few Pools'));
    if (extra.length) $('tExtra').innerHTML = `<p class="note" style="margin-top:12px">Also in an A Few Pools pool: ${extra.map(t => `<b translate="no">${esc(t.sym)}</b> <span class="addr">${esc(t.id)}</span>`).join(', ')}. Not yet on the official list above; check the address before trading.</p>`;
  })();
})();
