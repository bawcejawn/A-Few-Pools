// Public summary of A Few Pools for listing sites and trackers (DefiLlama, GeckoTerminal, KoinosScan, ...).
// Pure functions only: scripts/pool-stats.mjs calls summarize() on its daily snapshot and writes stats/summary.json,
// served at https://raw.githubusercontent.com/bawcejawn/A-Few-Pools/stats/summary.json (no new GitHub runs).
// Prices come only from our own pools: vUSDT and vUSDC count as $1, KOIN from our KOIN/vUSDT + KOIN/vUSDC pools,
// every other token from its deepest pool with an already priced token (a priced side under $5 is ignored).
// It never reads keys, signs or sends anything.

const B58ID = /^1[1-9A-HJ-NP-Za-km-z]{25,34}$/;
export const MIN_PRICE_SIDE_USD = 5;

// raw integer string -> exact decimal string ("123456789", 8) -> "1.23456789"
export function units(raw, dec) {
  const s = String(BigInt(raw || 0));
  if (!dec) return s;
  const p = s.padStart(dec + 1, '0');
  const int = p.slice(0, -dec), frac = p.slice(-dec).replace(/0+$/, '');
  return frac ? `${int}.${frac}` : int;
}

// token list from the site's own files: pools-config.js tokens first, then js/official-tokens.js
export function tokensFrom(cfgText, officialText = '') {
  const out = new Map();
  for (const m of cfgText.matchAll(/\{ sym: '([^']+)', id: '([^']+)', dec: (\d+)/g)) if (B58ID.test(m[2])) out.set(m[2], { sym: m[1], dec: +m[3] });
  for (const m of officialText.matchAll(/\{ sym: '([^']+)', name: '[^']*', id: '([^']+)', dec: (\d+)/g)) if (B58ID.test(m[2]) && !out.has(m[2])) out.set(m[2], { sym: m[1], dec: +m[3] });
  return out;
}

const STABLE = new Set(['vUSDT', 'vUSDC']);
const round = (x, d) => (x == null || !isFinite(x) ? null : Math.round(x * 10 ** d) / 10 ** d);

// pools: rows as stats/pools.jsonl stores them ({ a, b, ra, rb, fee, shares });  tokens: Map id -> { sym, dec }
export function summarize({ pools, tokens, contract, at }) {
  const rows = (pools || []).filter(p => B58ID.test(p.a) && B58ID.test(p.b)).map(p => {
    const ta = tokens.get(p.a) || { sym: null, dec: 8 }, tb = tokens.get(p.b) || { sym: null, dec: 8 };
    return { p, ta, tb, xa: Number(units(p.ra, ta.dec)), xb: Number(units(p.rb, tb.dec)) };
  });
  const price = new Map(); // id -> USD
  for (const [id, t] of tokens) if (STABLE.has(t.sym)) price.set(id, 1);
  // KOIN: liquidity-weighted over our KOIN/stable pools
  const koin = [...tokens].find(([, t]) => t.sym === 'KOIN');
  if (koin) {
    let usd = 0, k = 0;
    for (const r of rows) {
      const [kSide, sSide, kAmt, sAmt] = r.p.a === koin[0] ? [r.p.a, r.p.b, r.xa, r.xb] : r.p.b === koin[0] ? [r.p.b, r.p.a, r.xb, r.xa] : [];
      if (!kSide || !STABLE.has((tokens.get(sSide) || {}).sym) || !(kAmt > 0) || !(sAmt >= MIN_PRICE_SIDE_USD)) continue;
      usd += sAmt; k += kAmt;
    }
    if (k > 0) price.set(koin[0], usd / k);
  }
  // everything else: deepest pool against a priced token, a few passes so vETH -> KOIN -> UP chains resolve
  for (let pass = 0; pass < 3; pass++) {
    const best = new Map(); // id -> { usd, px }
    for (const r of rows) {
      for (const [x, xAmt, y, yAmt] of [[r.p.a, r.xa, r.p.b, r.xb], [r.p.b, r.xb, r.p.a, r.xa]]) {
        if (price.has(x) || !price.has(y) || !(xAmt > 0)) continue;
        if (!tokens.has(x)) continue; // only tokens on our own lists get a price
        const side = yAmt * price.get(y);
        if (side < MIN_PRICE_SIDE_USD) continue;
        if (!best.has(x) || side > best.get(x).usd) best.set(x, { usd: side, px: side / xAmt });
      }
    }
    if (!best.size) break;
    for (const [x, b] of best) price.set(x, b.px);
  }
  let tvl = 0;
  const out = rows.map(({ p, ta, tb, xa, xb }) => {
    const va = price.has(p.a) ? xa * price.get(p.a) : null, vb = price.has(p.b) ? xb * price.get(p.b) : null;
    const usd = (va || 0) + (vb || 0);
    tvl += usd;
    return {
      pair: `${ta.sym || p.a}/${tb.sym || p.b}`,
      token_a: { symbol: ta.sym, id: p.a, amount: units(p.ra, ta.dec) },
      token_b: { symbol: tb.sym, id: p.b, amount: units(p.rb, tb.dec) },
      fee_percent: Number(p.fee || 0) / 100,
      usd: round(usd, 2),
      priced: va != null && vb != null ? 'both' : va != null || vb != null ? 'one side' : 'none',
    };
  }).sort((x, y) => (y.usd || 0) - (x.usd || 0));
  const prices = {};
  for (const [id, px] of price) prices[(tokens.get(id) || {}).sym || id] = round(px, 8);
  return {
    name: 'A Few Pools',
    site: 'https://afewpools.com',
    chain: 'koinos',
    contract,
    updated: at,
    tvl_usd: round(tvl, 2),
    prices_usd: prices,
    pools: out,
    method: 'Reserves read from the pool contract (get_pool) once a day. USD values use only these pools: vUSDT and vUSDC = $1, KOIN from our KOIN/vUSDT and KOIN/vUSDC pools, other tokens from their deepest pool with a priced token (sides under $5 are ignored). Estimates, not advice.',
  };
}
