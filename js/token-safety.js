// Safety card for tokens that are not on the official A Few Pools list (idea #29).
// Pure function, no network: the swap box passes what it already knows (lists, pools it found).
// Browser: window.AFPSafety. Node (tests): module.exports.
(function (root) {
  const THIN_USD = 100;    // deepest pool below this: a few dollars can move the price a lot
  const usd = x => (x >= 1000 ? '$' + Math.round(x).toLocaleString('en-US') : '$' + (x >= 1 ? x.toFixed(0) : x.toFixed(2)));
  // t = {sym, id, official, listed}; pools = [{usd}] pools that hold this token. Returns null for official tokens.
  function card(t, pools) {
    if (!t || t.official) return null;
    const depths = (pools || []).map(p => +p.usd || 0).filter(x => x > 0).sort((a, b) => b - a);
    const deepest = depths[0] || 0;
    const lines = [];
    lines.push({ bad: true, text: 'Not on the official A Few Pools token list (Tokens page).' });
    lines.push(t.listed ? { bad: false, text: "On KoinDX's token list." } : { bad: true, text: "Not on KoinDX's token list either. Anyone can make a token with any name, and its own code runs during your swap." });
    lines.push(depths.length
      ? { bad: deepest < THIN_USD, text: `${depths.length} pool${depths.length > 1 ? 's' : ''}; the deepest holds about ${usd(deepest)}${deepest < THIN_USD ? ': very thin, small trades move the price a lot' : ''}.` }
      : { bad: true, text: 'No pool with more than a few dollars in it (or none with a known value).' });
    const level = !t.listed && deepest < THIN_USD ? 'danger' : 'caution';
    return { sym: String(t.sym || ''), id: String(t.id || ''), level, lines };
  }
  const api = { card, THIN_USD };
  if (typeof module !== 'undefined' && module.exports) module.exports = api; else root.AFPSafety = api;
})(typeof window !== 'undefined' ? window : globalThis);
