// The home page has two views: Pools (pools, swap, liquidity, stats) and Rebalance (its own page: rebalance.html
// forwards to ./?view=rebalance; it also holds Sweep dust). Both share the wallet and the pool data, so they stay one page under the hood.
// Runs at the top of <body>, before the sections are drawn, so the hidden view never flashes.
(() => {
  let q; try { q = new URLSearchParams(location.search); } catch (e) { q = new URLSearchParams(''); }
  const view = q.get('view') === 'rebalance' || q.has('rb') ? 'rebalance' : 'pools';
  document.documentElement.dataset.view = view;
  const st = document.createElement('style');
  st.textContent = `
html[data-view=rebalance] #welcome,html[data-view=rebalance] #list,html[data-view=rebalance] #trade,html[data-view=rebalance] #stats,html[data-view=rebalance] #positions{display:none!important}
html[data-view=pools] #rebalance{display:none!important}
html[data-view=pools] #dust{display:none!important}`;
  document.head.appendChild(st);
  window.AFP_VIEW = view;
  if (view === 'rebalance') document.title = 'Rebalance: one token into up to 10 · A Few Pools';
})();
