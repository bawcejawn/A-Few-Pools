// Tokens page: the official list (js/official-tokens.js), with copy buttons and explorer links.
(() => {
  const $ = id => document.getElementById(id);
  const O = window.OFFICIAL_TOKENS;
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
  $('tN').innerHTML = O.notThese.map(c => `<li><b>${esc(c.short)}</b> on ${NET[c.net]}: <span class="addr">${esc(c.id)}</span> — ${esc(c.note)}</li>`).join('');
  document.addEventListener('click', e => {
    const b = e.target.closest('[data-copy]'); if (!b) return;
    navigator.clipboard.writeText(b.dataset.copy).then(() => { b.textContent = 'Copied ✓'; setTimeout(() => { b.textContent = 'Copy'; }, 1500); }, () => {});
  });
  // any other token that has an A Few Pools pool (new pools appear here automatically)
  (async () => {
    try {
      // stats/pool-tokens.json comes from the daily pool-stats job (scripts/pool-stats.mjs poolTokens)
      const idx = await (await fetch('https://raw.githubusercontent.com/bawcejawn/A-Few-Pools/stats/pool-tokens.json?t=' + Math.floor(Date.now() / 600e3))).json();
      const extra = idx.filter(x => !O.isOfficial('koinos', x.token));
      if (extra.length) $('tExtra').innerHTML = `<p class="note" style="margin-top:12px">Also in an A Few Pools pool: ${extra.map(x => `<b>${esc(x.symbol)}</b> <span class="addr">${esc(x.token)}</span>`).join(', ')}. Not yet on the official list above; check the address before trading.</p>`;
    } catch (e) {}
  })();
})();
