// Safety card for tokens that are not on the official A Few Pools list (idea #29), and the copycat / scam block.
// Pure function, no network: the swap box passes what it already knows (lists, pools it found).
// Browser: window.AFPSafety. Node (tests): module.exports.
(function (root) {
  const THIN_USD = 100;    // deepest pool below this: a few dollars can move the price a lot
  const usd = x => (x >= 1000 ? '$' + Math.round(x).toLocaleString('en-US') : '$' + (x >= 1 ? x.toFixed(0) : x.toFixed(2)));
  // Known scam or honeypot token addresses on Koinos: never offered, never routed, never swapped (pay, get or middle).
  // Add an address here with a short reason, in a pull request Carl merges. Empty until one is confirmed.
  const BLOCKED = Object.freeze({});
  // a symbol as people read it: case, spaces, dots and dashes ignored, and the look-alikes 0/O and 1/l/I made the same
  // Cyrillic and Greek capitals and small letters that look like Latin ones ("КОIN" with a Cyrillic К and О) are read as
  // the Latin letter first, and full-width letters are folded by NFKC, so those copies are caught too
  const CONF = { 'а': 'a', 'в': 'b', 'е': 'e', 'к': 'k', 'м': 'm', 'н': 'h', 'о': 'o', 'р': 'p', 'с': 'c', 'т': 't', 'у': 'y', 'х': 'x', 'і': 'i', 'ј': 'j', 'ѕ': 's',
    'α': 'a', 'β': 'b', 'ε': 'e', 'ζ': 'z', 'η': 'h', 'ι': 'i', 'κ': 'k', 'μ': 'm', 'ν': 'n', 'ο': 'o', 'ρ': 'p', 'τ': 't', 'υ': 'y', 'χ': 'x', 'ı': 'i' };
  const look = s => String(s || '').normalize('NFKC').toLowerCase().replace(/./gu, c => CONF[c] || c)
    .replace(/[^a-z0-9]/g, '').replace(/0/g, 'o').replace(/[1l]/g, 'i');
  // Why a token must never be traded, or null. t = {sym, id, official, listed}; trusted = [{sym, id}] the official
  // tokens and KoinDX's token list. A token on neither list that reads like a trusted token's symbol (a fake "KOIN",
  // "vUSDT", "V H P") is a copycat: real projects don't reuse another token's name, scams do.
  function blockReason(t, trusted) {
    if (!t) return null;
    const id = String(t.id || '');
    if (Object.prototype.hasOwnProperty.call(BLOCKED, id)) return `Blocked: ${BLOCKED[id]}`;
    if (t.official || t.listed) return null;
    const k = look(t.sym); if (!k) return null;
    const real = (trusted || []).find(x => x && String(x.id) !== id && look(x.sym) === k);
    return real ? `Blocked: this is not the real ${String(real.sym)}. It copies the name of a listed token (the real one is ${String(real.id)}).` : null;
  }
  // t = {sym, id, official, listed, blocked}; pools = [{usd}] pools that hold this token. Returns null for official tokens.
  function card(t, pools) {
    if (t && t.blocked) return { sym: String(t.sym || ''), id: String(t.id || ''), level: 'blocked', lines: [{ bad: true, text: String(t.blocked) }, { bad: true, text: 'A Few Pools will not swap it, route through it or sell it.' }] };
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
  const api = { card, blockReason, look, BLOCKED, THIN_USD };
  if (typeof module !== 'undefined' && module.exports) module.exports = api; else root.AFPSafety = api;
})(typeof window !== 'undefined' ? window : globalThis);
