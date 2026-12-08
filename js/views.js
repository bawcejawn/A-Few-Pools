// The home page has six views (Roadmap too: roadmap.html forwards to ./?view=roadmap, so its thumbs use the site's
// wallet; js/roadmap-votes.js): Pools (pools, swap, liquidity, stats), Rebalance (its own page: rebalance.html
// forwards to ./?view=rebalance), Baskets (baskets.html forwards to ./?view=baskets: the Basket shop window, which
// shows the Rebalance browse grid on its own; Buy opens the Rebalance view with that Basket filled in; its styles are
// in css/views.css), Sweep dust (its own page too: dust.html forwards to ./?view=dust, so it is not
// hidden under Rebalance) and Owner (owner.html forwards to ./?view=owner: the owner tools on their own, so the
// Pools page stays uncluttered). All share the wallet and the pool data, so they stay one page under the hood.
// KoinCity stakes (koincity.html forwards to ./?view=koincity) shows only #koincity: the connected wallet's KoinCity
// stakes and locks with Unstake and Claim (js/koincity.js). Launch a pair (launch.html forwards to ./?view=launch) shows
// only #launch: the token check, the request link and the first deposit with its lock (js/launch.js). The Owner view only hides other sections: the owner tools still show only for the owner's wallet (js/pools.js).
// Runs at the top of <body>, before the sections are drawn, so the hidden view never flashes.
(() => {
  let q; try { q = new URLSearchParams(location.search); } catch (e) { q = new URLSearchParams(''); }
  const view = q.get('view') === 'rebalance' || q.has('rb') ? 'rebalance' : q.get('view') === 'owner' ? 'owner' : q.get('view') === 'dust' ? 'dust' : q.get('view') === 'baskets' ? 'baskets' : q.get('view') === 'roadmap' ? 'roadmap' : q.get('view') === 'koincity' ? 'koincity' : q.get('view') === 'launch' ? 'launch' : 'pools';
  document.documentElement.dataset.view = view;
  const st = document.createElement('style');
  st.textContent = `
html[data-view=rebalance] #welcome,html[data-view=rebalance] #list,html[data-view=rebalance] #trade,html[data-view=rebalance] #stats,html[data-view=rebalance] #positions{display:none!important}
html[data-view=dust] #welcome,html[data-view=dust] #list,html[data-view=dust] #trade,html[data-view=dust] #stats,html[data-view=dust] #positions,html[data-view=dust] #rebalance,html[data-view=dust] #lookup,html[data-view=dust] #ownerBox{display:none!important}
html[data-view=pools] #rebalance{display:none!important}
html[data-view=baskets] #welcome,html[data-view=baskets] #list,html[data-view=baskets] #trade,html[data-view=baskets] #stats,html[data-view=baskets] #positions,html[data-view=baskets] #dust,html[data-view=baskets] #lookup,html[data-view=baskets] #ownerBox{display:none!important}
html[data-view=roadmap] #welcome,html[data-view=roadmap] #list,html[data-view=roadmap] #trade,html[data-view=roadmap] #stats,html[data-view=roadmap] #positions,html[data-view=roadmap] #rebalance,html[data-view=roadmap] #dust,html[data-view=roadmap] #lookup,html[data-view=roadmap] #ownerBox{display:none!important}
html[data-view=rebalance] #dust{display:none!important}
html[data-view=owner] #welcome,html[data-view=owner] #list,html[data-view=owner] #stats,html[data-view=owner] #positions,html[data-view=owner] #rebalance,html[data-view=owner] #charts,html[data-view=owner] .swapCell,html[data-view=owner] .liqCell,html[data-view=owner] #dust{display:none!important}
html[data-view=pools] #ownerBox,html[data-view=rebalance] #ownerBox{display:none!important}
#ownerHint,#ownerLinkBox{display:none}
html[data-view=owner] #ownerHint{display:block}
html[data-view=owner] #ownerBox:not([hidden])~#ownerHint,html[data-view=owner] #hoAcceptBox:not([hidden])~#ownerHint{display:none}
html[data-view=pools] #ownerBox:not([hidden])~#ownerLinkBox{display:block}
html[data-view=pools] #dust{display:none!important}
html[data-view=koincity] .sec:not(#koincity),html[data-view=koincity] #notDeployed,html[data-view=koincity] .foot{display:none!important}
html:not([data-view=koincity]) #koincity{display:none!important}
html[data-view=launch] .sec:not(#launch),html[data-view=launch] #notDeployed{display:none!important}
html:not([data-view=launch]) #launch{display:none!important}
html:not([data-view=pools]) #howPools{display:none!important}`;
  document.head.appendChild(st);
  window.AFP_VIEW = view;
  if (view === 'rebalance') document.title = 'Rebalance: one token into up to 10 · A Few Pools';
  if (view === 'baskets') document.title = 'Baskets: ready-made token mixes, bought in one go · A Few Pools';
  if (view === 'roadmap') document.title = 'Roadmap: what we have built and what is next · A Few Pools';
  if (view === 'dust') document.title = 'Sweep dust: sell small leftovers in one go · A Few Pools';
  if (view === 'owner') document.title = 'Owner · A Few Pools';
  if (view === 'launch') document.title = 'Launch a pair: open a pool for your token · A Few Pools';
  if (view === 'koincity') document.title = 'KoinCity stakes: unstake and claim · A Few Pools';
})();
