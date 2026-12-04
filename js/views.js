// The home page has four views: Pools (pools, swap, liquidity, stats), Rebalance (its own page: rebalance.html
// forwards to ./?view=rebalance), Sweep dust (its own page too: dust.html forwards to ./?view=dust, so it is not
// hidden under Rebalance) and Owner (owner.html forwards to ./?view=owner: the owner tools on their own, so the
// Pools page stays uncluttered). All share the wallet and the pool data, so they stay one page under the hood.
// The Owner view only hides other sections: the owner tools still show only for the owner's wallet (js/pools.js).
// Runs at the top of <body>, before the sections are drawn, so the hidden view never flashes.
(() => {
  let q; try { q = new URLSearchParams(location.search); } catch (e) { q = new URLSearchParams(''); }
  const view = q.get('view') === 'rebalance' || q.has('rb') ? 'rebalance' : q.get('view') === 'owner' ? 'owner' : q.get('view') === 'dust' ? 'dust' : 'pools';
  document.documentElement.dataset.view = view;
  const st = document.createElement('style');
  st.textContent = `
html[data-view=rebalance] #welcome,html[data-view=rebalance] #list,html[data-view=rebalance] #trade,html[data-view=rebalance] #stats,html[data-view=rebalance] #positions{display:none!important}
html[data-view=dust] #welcome,html[data-view=dust] #list,html[data-view=dust] #trade,html[data-view=dust] #stats,html[data-view=dust] #positions,html[data-view=dust] #rebalance,html[data-view=dust] #lookup,html[data-view=dust] #ownerBox{display:none!important}
html[data-view=pools] #rebalance{display:none!important}
html[data-view=rebalance] #dust{display:none!important}
html[data-view=owner] #welcome,html[data-view=owner] #list,html[data-view=owner] #stats,html[data-view=owner] #positions,html[data-view=owner] #rebalance,html[data-view=owner] #charts,html[data-view=owner] .swapCell,html[data-view=owner] .liqCell,html[data-view=owner] #dust{display:none!important}
html[data-view=pools] #ownerBox,html[data-view=rebalance] #ownerBox{display:none!important}
#ownerHint,#ownerLinkBox{display:none}
html[data-view=owner] #ownerHint{display:block}
html[data-view=owner] #ownerBox:not([hidden])~#ownerHint,html[data-view=owner] #hoAcceptBox:not([hidden])~#ownerHint{display:none}
html[data-view=pools] #ownerBox:not([hidden])~#ownerLinkBox{display:block}
html[data-view=pools] #dust{display:none!important}`;
  document.head.appendChild(st);
  window.AFP_VIEW = view;
  if (view === 'rebalance') document.title = 'Rebalance: one token into up to 10 · A Few Pools';
  if (view === 'dust') document.title = 'Sweep dust: sell small leftovers in one go · A Few Pools';
  if (view === 'owner') document.title = 'Owner · A Few Pools';
})();
