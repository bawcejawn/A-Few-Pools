// Cross-chain monitor: bridged KOIN (vKOIN) on Ethereum, Base and Solana vs native KOIN on KoinDX.
// Prices for information only. The Vortex bridge is paused since 2026-12-12 after a hack and koinos.io says not to buy
// vKOIN, so this never suggests buying, bridging or a possible gain.
(() => {
  const $ = id => document.getElementById(id);
  const K = () => window.KW;
  const POOLS = [
    { net: 'eth', chain: 'Ethereum', dex: 'Uniswap v4', addr: '0xd833a3afa936ca389966a9ed3a3d9abf7ec45c11b0d575aaaf6ca4d354687da6', fee: 1 },
    { net: 'eth', chain: 'Ethereum', dex: 'Uniswap v3', addr: '0xe447e81e2d7e7ca63a25ac0ee9de835dc6aae79a', fee: 1 },
    { net: 'eth', chain: 'Ethereum', dex: 'Uniswap v4', addr: '0xf3fb8ddbfb8845eb5caf0c7951a7bfc31826f6569ed4408a4d249b4de01b4fb4', fee: 1 },
    { net: 'base', chain: 'Base', dex: 'Uniswap v4', addr: '0x67e2b4bf9917e1ab76bff55dbe125d27858c04bfe77da71b8721d526059859c3', fee: 1 },
    { net: 'solana', chain: 'Solana', dex: 'Raydium', addr: '2kbZSkxa3M7VAWMnZDqBNarkFFBYUyskeavXnq1oK3gT', fee: 1 },
  ];
  const WARNING = "<b>Don't buy vKOIN and don't use the Vortex bridge.</b> The bridge was hacked on December 10, 2026 and is paused, so vKOIN can't be turned into KOIN.";
  let data = [], at = 0, err = null;
  async function load() {
    err = null;
    try {
      const byNet = {};
      for (const p of POOLS) (byNet[p.net] ||= []).push(p.addr);
      const results = {};
      await Promise.all(Object.entries(byNet).map(async ([net, addrs]) => {
        const r = await (await fetch(`https://api.geckoterminal.com/api/v2/networks/${net}/pools/multi/${addrs.join(',')}`)).json();
        for (const d of r.data || []) results[d.attributes.address.toLowerCase()] = d.attributes;
      }));
      data = POOLS.map(p => {
        const a = results[p.addr.toLowerCase()];
        if (!a) return { ...p, missing: true };
        const vFirst = /^vKOIN/i.test(a.name || '');
        return { ...p, name: a.name, price: +(vFirst ? a.base_token_price_usd : a.quote_token_price_usd), liq: +a.reserve_in_usd || 0, vol: +(a.volume_usd && a.volume_usd.h24) || 0 };
      });
      at = Date.now();
    } catch (e) { console.error(e); err = 'Could not load bridged prices right now. Retrying in 2 minutes.'; }
    render();
  }

  function render() {
    const k = K(); if (!k) return;
    $('xHeadline').innerHTML = WARNING;
    const native = window.KC.koinUsd;
    $('xNative').textContent = native ? `$${native.toFixed(5)}` : '—';
    $('xStatus').textContent = err || (at ? `Updated ${new Date(at).toLocaleTimeString()} · refreshes every 2 minutes` : 'Loading…');
    if (!native || !data.length) { $('xBody').innerHTML = ''; return; }
    $('xBody').innerHTML = data.map(p => {
      if (p.missing) return `<tr><td>${k.esc(p.chain)}</td><td>${k.esc(p.dex)}</td><td colspan="4" class="mute">No data</td></tr>`;
      const gap = (p.price / native - 1) * 100;
      const url = `https://www.geckoterminal.com/${p.net}/pools/${p.addr}`;
      return `<tr><td>${k.esc(p.chain)}</td><td><a href="${url}" target="_blank" rel="noopener">${k.esc(p.name || p.dex)}</a></td>
        <td>$${p.price.toFixed(5)}</td><td class="${gap >= 0 ? 'up' : 'down'}">${gap >= 0 ? '+' : ''}${gap.toFixed(2)}%</td>
        <td>$${k.fmt(p.liq, 0)}</td><td>$${k.fmt(p.vol, 0)}</td></tr>`;
    }).join('');
  }

  document.addEventListener('DOMContentLoaded', () => {
    window.KC.hooks.push(render);
    load();
    setInterval(() => { if (!document.hidden) load(); }, 120000);
  });
})();
