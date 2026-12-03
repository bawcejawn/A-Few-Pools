// rebalance.html is the Rebalance page's address; the page itself is the home page's Rebalance view.
// Keeps a share link's ?rb= (the page only accepts official tokens in it).
(() => {
  let rb = null; try { rb = new URLSearchParams(location.search).get('rb'); } catch (e) {}
  location.replace('./?view=rebalance' + (rb ? '&rb=' + encodeURIComponent(rb).replace(/%3A/g, ':').replace(/%2C/g, ',') : '') + '#rebalance');
})();
