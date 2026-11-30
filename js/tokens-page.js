// Tokens page: the official list, each token re-read from its chain (symbol + decimals must match).
(() => {
  const $ = id => document.getElementById(id);
  const O = window.OFFICIAL_TOKENS;
  const esc = s => String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const EXP = { koinos: a => `https://koinosscan.com/address/${a}`, ethereum: a => `https://etherscan.io/token/${a}`, solana: a => `https://solscan.io/token/${a}` };
  const NET = { koinos: 'Koinos', ethereum: 'Ethereum', solana: 'Solana' };
  const acts = (net, id) => `<div class="acts"><button type="button" data-copy="${esc(id)}">Copy</button><a href="${EXP[net](id)}" target="_blank" rel="noopener">${net === 'koinos' ? 'KoinosScan' : net === 'ethereum' ? 'Etherscan' : 'Solscan'}</a></div>`;
  const row = (net, t, i) => `<tr><td><div class="sym">${esc(t.sym)}</div><div class="nm">${esc(t.name)}</div></td>
    <td><div class="addr">${esc(t.id)}</div>${acts(net, t.id)}${t.note ? `<div class="note">${esc(t.note)}</div>` : ''}</td>
    <td class="hideS"><span class="chk wait" id="c-${net}-${i}">checking…</span></td></tr>`;
  $('tK').innerHTML = O.koinos.map((t, i) => row('koinos', t, i)).join('');
  $('tE').innerHTML = O.ethereum.map((t, i) => row('ethereum', t, i)).join('');
  $('tC').innerHTML = O.contracts.map(c => `<tr><td><div class="nm" style="color:var(--ink)">${esc(c.name)}</div></td><td><div class="addr">${esc(c.id)}</div>${acts(c.net, c.id).replace('/token/', '/address/')}</td><td class="hideS">${NET[c.net]}</td></tr>`).join('');
  $('tN').innerHTML = O.notThese.map(c => `<li><b>${esc(c.short)}</b> on ${NET[c.net]}: <span class="addr">${esc(c.id)}</span> — ${esc(c.note)}</li>`).join('');
  document.addEventListener('click', e => {
    const b = e.target.closest('[data-copy]'); if (!b) return;
    navigator.clipboard.writeText(b.dataset.copy).then(() => { b.textContent = 'Copied ✓'; setTimeout(() => { b.textContent = 'Copy'; }, 1500); }, () => {});
  });
  const mark = (id, ok, why) => { const el = $(id); if (!el) return; el.className = 'chk ' + (ok ? 'ok' : 'bad'); el.textContent = ok ? '✓ matches the chain' : '✗ ' + why; };

  // Koinos: symbol + decimals from the token contract. One token at a time (public nodes turn away bursts),
  // each tried up to 3 times, alternating between two nodes.
  (async () => {
    const nodes = [(window.POOLS_CONFIG || {}).rpc || 'https://api.koinos.io', 'https://api.koinosblocks.com'];
    const sleep = ms => new Promise(r => setTimeout(r, ms));
    for (let i = 0; i < O.koinos.length; i++) {
      const t = O.koinos[i];
      let done = false;
      for (let attempt = 0; attempt < 3 && !done; attempt++) {
        try {
          const provider = new Provider([nodes[attempt % 2]]);
          const c = new Contract({ id: t.id, abi: utils.tokenAbi, provider });
          const s1 = await c.functions.symbol(), d1 = await c.functions.decimals();
          const sym = s1.result && s1.result.value, dec = d1.result && +d1.result.value;
          const symOk = String(sym || '').toLowerCase() === t.sym.toLowerCase() || (t.sym === 'KOIN' && /koin/i.test(sym));
          mark(`c-koinos-${i}`, symOk && dec === t.dec, `chain says ${sym} / ${dec} decimals`);
          done = true;
        } catch (e) { await sleep(800 * (attempt + 1)); }
      }
      if (!done) { const el = $(`c-koinos-${i}`); if (el) el.textContent = 'could not check right now (reload to try again)'; }
    }
  })();
  // Ethereum: symbol() + decimals() through a public node
  (async () => {
    const call = async (to, data) => { const r = await fetch('https://ethereum-rpc.publicnode.com', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'eth_call', params: [{ to, data }, 'latest'] }) }); return (await r.json()).result; };
    const str = hex => { try { const b = hex.slice(2); const len = parseInt(b.slice(64, 128), 16); return decodeURIComponent(b.slice(128, 128 + len * 2).replace(/(..)/g, '%$1')); } catch (e) { return ''; } };
    await Promise.all(O.ethereum.map(async (t, i) => {
      try {
        const [s, d] = await Promise.all([call(t.id, '0x95d89b41'), call(t.id, '0x313ce567')]);
        const sym = str(s), dec = parseInt(d, 16);
        const want = t.native ? 'WETH' : t.sym;
        mark(`c-ethereum-${i}`, sym.toLowerCase() === want.toLowerCase() && dec === t.dec, `chain says ${sym} / ${dec} decimals`);
      } catch (e) { const el = $(`c-ethereum-${i}`); if (el) el.textContent = 'could not check right now'; }
    }));
  })();
  // any other token that has an A Few Pools pool (new pools appear here automatically)
  (async () => {
    try {
      const idx = await (await fetch('https://raw.githubusercontent.com/bawcejawn/A-Few-Pools/stats/holders-index.json?t=' + Math.floor(Date.now() / 600e3))).json();
      const extra = idx.filter(x => !O.isOfficial('koinos', x.token));
      if (extra.length) $('tExtra').innerHTML = `<p class="note" style="margin-top:12px">Also in an A Few Pools pool: ${extra.map(x => `<b>${esc(x.symbol)}</b> <span class="addr">${esc(x.token)}</span>`).join(', ')}. Not yet on the official list above; check the address before trading.</p>`;
    } catch (e) {}
  })();
})();
