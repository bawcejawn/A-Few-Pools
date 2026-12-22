// Pools table: which rows show (Carl, 2026-12-06: "as more pools are added, only the top ones should be initially
// shown, then easy to sort and find pools, like the Baskets"). Pure: js/pools.js passes the sorted pools in.
// - Search: a symbol (part of it, any case) or a token's full address. A search looks through every pool.
// - Without a search, the first `top` rows show (js/launch-rules.js SETTINGS.topPools, 10); "Show all" lifts that.
// - Launch pools (any pair that is not two official tokens) holding less than half the launch minimum (AFPLaunch.openFloor,
//   counted in KOIN on the KOIN side, or by value) stay out of the list unless you hold shares in them, you search
//   for their token's address, or you ask for small pools too.
// - official = the official list plus the site's own configured tokens (js/pools-config.js tokens).
// - Tag per row: '' for official pairs and for pools A Few Pools opened (the lock column's tag says so), 'verified' (a token on the "Verified by A Few Pools" list), else 'launch'.
(function (root) {
  const isAddr = a => /^1[1-9A-HJ-NP-Za-km-z]{25,34}$/.test(String(a || ''));
  // pools: [{ A, B, idA, idB, koin (KOIN worth, number or null), mine (bool), owner (bool: opened by A Few Pools) }] already in table order
  // o: { query, showAll, showSmall, top, minKoin, official: [ids], verified: [ids] }
  function shape(pools, o) {
    const off = new Set(o.official || []), ver = new Set(o.verified || []);
    const q = String(o.query || '').trim();
    const byAddr = isAddr(q), ql = q.toLowerCase();
    const tagOf = p => (off.has(p.idA) && off.has(p.idB) ? '' : ver.has(p.idA) || ver.has(p.idB) ? 'verified' : p.owner ? '' : 'launch');
    const match = p => !q || (byAddr ? p.idA === q || p.idB === q : p.A.toLowerCase().includes(ql) || p.B.toLowerCase().includes(ql) || `${p.A}/${p.B}`.toLowerCase().includes(ql.replace(/\s+/g, '')));
    let small = 0;
    const kept = [];
    for (const p of pools) {
      if (!match(p)) continue;
      const tag = tagOf(p);
      const tiny = tag && !(p.koin >= (o.minKoin || 0)) && !p.mine && !p.owner && !byAddr;
      if (tiny && !o.showSmall) { small++; continue; }
      kept.push({ p, tag });
    }
    const top = Math.max(1, o.top || 10);
    const limited = !q && !o.showAll && kept.length > top;
    return { rows: limited ? kept.slice(0, top) : kept, more: limited ? kept.length - top : 0, small, total: kept.length };
  }
  const api = { shape };
  if (typeof module !== 'undefined' && module.exports) module.exports = api; else root.AFPPoolsList = api;
})(typeof window !== 'undefined' ? window : globalThis);
