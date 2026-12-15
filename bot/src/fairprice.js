// Fair prices for the bot, read from pool reserves on BOTH venues (KoinDX and A Few Pools), never from KoinDX's
// own "reserveUSD" number.
// Why (Carl, 2026-12-10): KoinDX's API values tokens through its own pools, and vUSDT's deepest KoinDX pool
// (KOIN/vUSDT) was drained to about $100 on 2026-12-03. A small trade there moved KoinDX's dollar figures for the
// stablecoins, so the bot logged "vUSDT/vUSDC 11.21% apart" while the pools themselves agreed within 0.1%.
// Same rules as the website's KOIN price (js/koinprice.js, PR #130): a pool holding less than MIN_POOL_USD is
// ignored, each pool's vote weighs as much as the money in it (liquidity-weighted median), and a pool more than
// OUTLIER_PCT from the first median is dropped before the median is taken again. vUSDT and vUSDC count as $1 only
// for KOIN's dollar price (as on the site); the peg check itself never assumes they are equal.
// Plain functions, no network: callers pass the pools ({ id, t0, t1, r0, r1 } in whole tokens; KoinDX pairs and
// our own pools have that shape). Anything unreadable is left out, never guessed.
const VETH = '1Tf1QKv3gVYLjq34yURSHw5ErTYbFjqTG', VUSDT = '12VoHz41a4HtfiyhTWbg9RXqGMRbYk6pXh', VUSDC = '1N8iYrYEJdCVK1rhbqv3qZUzHcpoeKmFnj';
const KOIN_IDS = new Set(['koin', '19GYjDBVXU7keLbYvMLazsGQn3GTWHjHkK']), VHP_IDS = new Set(['vhp', '12Y5vW6gk8GceH53YfRkRre2Rrcsgw7Naq']);
const id = t => (KOIN_IDS.has(t) ? 'koin' : VHP_IDS.has(t) ? 'vhp' : t); // our pools say 'koin'/'vhp', KoinDX may give addresses
const STABLE = new Set([VUSDT, VUSDC]);
const MIN_POOL_USD = 100; // a pool holding less than this (both sides, in $) is ignored
const OUTLIER_PCT = 15;   // a pool this far from the first median is dropped

// sources: [{ price, weight }]. The price where half the weight is below and half above (js/koinprice.js).
function weightedMedian(sources) {
  const s = sources.filter(x => x.price > 0 && x.weight > 0 && Number.isFinite(x.price) && Number.isFinite(x.weight))
    .sort((a, b) => a.price - b.price);
  if (!s.length) return 0;
  const total = s.reduce((a, x) => a + x.weight, 0);
  let cum = 0;
  for (let i = 0; i < s.length; i++) {
    cum += s[i].weight;
    if (cum * 2 > total) return s[i].price;
    if (cum * 2 === total) return i + 1 < s.length ? (s[i].price + s[i + 1].price) / 2 : s[i].price;
  }
  return s[s.length - 1].price;
}

// sources over the floor: median, drop outliers, median again. { price, depthUsd, used } or null
function robust(sources) {
  const use = sources.filter(s => s.depthUsd >= MIN_POOL_USD && s.price > 0 && Number.isFinite(s.price) && s.weight > 0);
  const first = weightedMedian(use);
  if (!(first > 0)) return null;
  let keep = use.filter(s => Math.abs(s.price / first - 1) * 100 <= OUTLIER_PCT);
  // all far apart (e.g. two equal pools 30%+ apart): keep the one nearest the median
  if (!keep.length) keep = [use.reduce((a, s) => (Math.abs(s.price - first) < Math.abs(a.price - first) ? s : a), use[0])];
  const price = weightedMedian(keep);
  if (!(price > 0)) return null;
  return { price, depthUsd: keep.reduce((a, s) => a + s.depthUsd, 0), used: keep.length };
}

// pools in one shape, KOIN always 'koin'; a pool with a missing or non-positive side is left out
function norm(pools) {
  const out = [];
  for (const p of pools || []) {
    if (!p || !p.t0 || !p.t1) continue;
    const a = id(p.t0), b = id(p.t1);
    const ra = +p.r0, rb = +p.r1;
    if (a === b || !(ra > 0) || !(rb > 0) || !Number.isFinite(ra) || !Number.isFinite(rb)) continue;
    out.push({ id: p.id, a, b, ra, rb });
  }
  return out;
}
const side = (p, t) => (p.a === t ? p.ra : p.rb);
const other = (p, t) => (p.a === t ? p.b : p.a);
const has = (p, t) => p.a === t || p.b === t;

// KOIN's dollar price, as on the site: KOIN/vUSDT and KOIN/vUSDC pools (stablecoins at $1) plus KOIN/vETH pools
// priced through the vETH/stablecoin pools. { price, depthUsd, used } or null
function koinUsd(pools) {
  const rows = norm(pools);
  const eth = rows.filter(p => has(p, VETH) && STABLE.has(other(p, VETH)))
    .map(p => ({ price: side(p, other(p, VETH)) / side(p, VETH), weight: 2 * side(p, other(p, VETH)) }))
    .filter(x => x.weight >= MIN_POOL_USD);
  const ethUsd = weightedMedian(eth), ethDepth = eth.reduce((a, x) => a + x.weight, 0);
  const src = [];
  for (const p of rows) {
    if (!has(p, 'koin')) continue;
    const o = other(p, 'koin'), k = side(p, 'koin'), q = side(p, o);
    if (STABLE.has(o)) src.push({ price: q / k, depthUsd: 2 * q, weight: 2 * q });
    else if (o === VETH && ethUsd > 0) {
      const d = 2 * q * ethUsd; // never weighs more than the ETH price behind it
      src.push({ price: q / k * ethUsd, depthUsd: d, weight: Math.min(d, ethDepth) });
    }
  }
  return robust(src);
}

// KOIN per 1 token, for every token that has a KOIN pool holding at least MIN_POOL_USD (valued at koinPrice $).
// Map token -> { koin, depthUsd, used }
function koinRates(pools, koinPrice) {
  const out = new Map();
  if (!(koinPrice > 0) || !Number.isFinite(koinPrice)) return out;
  const by = new Map();
  for (const p of norm(pools)) {
    if (!has(p, 'koin')) continue;
    const t = other(p, 'koin'), k = side(p, 'koin'), q = side(p, t), d = 2 * k * koinPrice;
    by.set(t, [...(by.get(t) || []), { price: k / q, depthUsd: d, weight: d }]);
  }
  for (const [t, src] of by) { const r = robust(src); if (r) out.set(t, { koin: r.price, depthUsd: r.depthUsd, used: r.used }); }
  return out;
}

// How many b one a is worth: a's KOIN rate / b's KOIN rate (each the weighted median of its KOIN pools on both
// venues), as deep as the shallower of the two. Direct a/b pools are not used: anyone can open one at any rate, so
// one could hide a real depeg; the KOIN pools are what the loops trade through anyway.
// null = no price (callers fail closed).
function pairRate(a, b, rates) {
  a = id(a); b = id(b);
  const k = t => (t === 'koin' ? { koin: 1, depthUsd: Infinity } : rates.get(t));
  const ka = k(a), kb = k(b);
  if (!ka || !kb) return null;
  const depthUsd = Math.min(ka.depthUsd, kb.depthUsd), price = ka.koin / kb.koin;
  if (!(depthUsd >= MIN_POOL_USD) || !(price > 0) || !Number.isFinite(price)) return null;
  return { price, depthUsd };
}

module.exports = { id, MIN_POOL_USD, OUTLIER_PCT, weightedMedian, robust, koinUsd, koinRates, pairRate };
