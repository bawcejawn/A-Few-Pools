// Cross-chain KOIN gap for the opportunity alert (scripts/check-alerts.mjs), using prices you could really trade at.
//
// Why: a pool's mid price can be a price nobody can sell into. Alert #30 (2026-12-01, "17.28% gap") came from the
// Ethereum Uniswap v4 vKOIN/USDT pool, which is one-sided: selling vKOIN there fails with NotEnoughLiquidity, so its
// $0.018 mid price was not sellable (docs/notes-archive-2026-11.md, 2026-11-30 15:10 FINDING).
//
// How:
//  - Ethereum pools are quote-checked with Uniswap's own on-chain quoters (the same quoteLeg the Ethereum swap tab
//    uses), for a small test trade in the direction the gap points: SELL vKOIN when it looks dearer than native KOIN,
//    BUY vKOIN when it looks cheaper (both ways are quoted; the better real one counts). A refused quote means the
//    pool can't be traded that way; a network failure stops the check (ERROR) so an open alert is never closed by it.
//    The quoted price already includes the 1% pool fee and price impact, so only the KoinDX fee is taken off.
//  - Pools we can't quote (Base, Solana) keep GeckoTerminal's mid price, but only count when vKOIN actually traded in
//    that direction in the last 24 hours; their pool fee (1%) is taken off as before.
// Read only: nothing here signs or sends anything.
import { readFileSync } from 'node:fs';
import vm from 'node:vm';

export const KOINDX_FEE_PCT = 0.25;
export const POOL_FEE_PCT = 1;      // every bridged vKOIN pool we watch charges 1%
export const MIN_LIQ_USD = 1000;

// One GeckoTerminal pool (data[i] of /pools/multi) -> the fields the gap needs
export function readPool(net, d) {
  const a = d.attributes || {};
  const vFirst = /^vKOIN/i.test(a.name || '');
  const t = (a.transactions && a.transactions.h24) || {};
  // GeckoTerminal counts buys/sells of the pool's BASE token
  const baseBuys = +t.buys || 0, baseSells = +t.sells || 0;
  return {
    net, addr: String(a.address || '').toLowerCase(), name: a.name || '',
    mid: +(vFirst ? a.base_token_price_usd : a.quote_token_price_usd) || 0,
    liq: +a.reserve_in_usd || 0,
    vkoinSold24h: vFirst ? baseSells : baseBuys,
    vkoinBought24h: vFirst ? baseBuys : baseSells,
    // the other token's USD price (for valuing quotes)
    otherUsd: +(vFirst ? a.quote_token_price_usd : a.base_token_price_usd) || 0,
  };
}

// pools: readPool() results (+ chain name). quotes: Map addr -> { sell: usd|null, buy: usd|null } for quote-checked pools.
// Returns { best, skipped } where best = { chain, name, gap, netGap, price, checked } or null.
export function bestGap(native, pools, quotes = new Map()) {
  let best = null;
  const skipped = [];
  if (!(native > 0)) return { best, skipped: [{ name: 'native KOIN', why: 'no native price' }] };
  for (const p of pools) {
    if (p.liq < MIN_LIQ_USD) { skipped.push({ name: p.name, why: `under $${MIN_LIQ_USD} liquidity` }); continue; }
    if (!(p.mid > 0)) { skipped.push({ name: p.name, why: 'no price' }); continue; }
    const dir = p.mid > native ? 'sell' : 'buy'; // sell vKOIN where it is dearer, buy it where it is cheaper
    let price, netGap, checked;
    if (quotes.has(p.addr)) {
      // both ways are quoted, so the (untrusted) mid price does not pick the side: take the better real one.
      // Pool fee and price impact are inside the quote, so only the KoinDX fee is taken off.
      const q = quotes.get(p.addr);
      const ways = [];
      if (q.sell > 0) ways.push({ price: q.sell, net: (q.sell / native - 1) * 100 - KOINDX_FEE_PCT });
      if (q.buy > 0) ways.push({ price: q.buy, net: (1 - q.buy / native) * 100 - KOINDX_FEE_PCT });
      if (!ways.length) { skipped.push({ name: p.name, why: "can't sell or buy vKOIN there (quotes failed)" }); continue; }
      const w = ways.sort((a, b) => b.net - a.net)[0];
      price = w.price; netGap = w.net; checked = true;
    } else {
      const traded = dir === 'sell' ? p.vkoinSold24h : p.vkoinBought24h;
      if (!traded) { skipped.push({ name: p.name, why: `no vKOIN ${dir === 'sell' ? 'sold' : 'bought'} there in 24 h` }); continue; }
      price = p.mid;
      netGap = Math.abs((price / native - 1) * 100) - POOL_FEE_PCT - KOINDX_FEE_PCT;
      checked = false;
    }
    const gap = (price / native - 1) * 100;
    if (!best || netGap > best.netGap) best = { chain: p.chain, name: p.name, gap, netGap, price, checked };
  }
  return { best, skipped };
}

// ---------- Ethereum quotes (Uniswap's on-chain quoters, read only) ----------
const ROOT = new URL('..', import.meta.url);
export const ETH_RPC = 'https://ethereum-rpc.publicnode.com';
// The only network access the loaded page code gets: POSTs to the one public Ethereum node, 15 s each.
export function rpcOnlyFetch(fetchFn = globalThis.fetch, timeoutMs = 15000) {
  return (url, opts = {}) => {
    if (url !== ETH_RPC || opts.method !== 'POST') return Promise.reject(new Error('blocked: ' + url));
    return fetchFn(url, { ...opts, signal: AbortSignal.timeout(timeoutMs) });
  };
}
// Loads js/eth-abi.js + js/eth-swap.js in a vm context (no page, no wallet) and returns their quoteLeg(leg, rawAmount).
// Not a security boundary: this is our own repo code, trusted like this script. It only keeps the page code's
// globals apart and hands it a fetch that can reach nothing but the Ethereum node.
export function loadEthQuoteLeg(fetchFn = rpcOnlyFetch()) {
  const ctx = { console, fetch: fetchFn, document: { addEventListener() {}, getElementById: () => null } };
  ctx.window = ctx;
  vm.createContext(ctx);
  for (const f of ['js/eth-abi.js', 'js/eth-swap.js']) vm.runInContext(readFileSync(new URL(f, ROOT), 'utf8'), ctx, { filename: f });
  if (!ctx.EthSwap || typeof ctx.EthSwap.quoteLeg !== 'function') throw new Error('eth-swap.js did not load');
  return ctx.EthSwap.quoteLeg;
}

// Which Uniswap leg trades vKOIN in this pool: v3 pools have 20-byte addresses, v4 pools 32-byte ids.
export function ethLegs(p) {
  const other = /USDT/i.test(p.name) ? 'USDT' : /USDC/i.test(p.name) ? 'USDC' : /W?ETH/i.test(p.name) ? 'ETH' : null;
  if (!other) return null;
  const v3 = p.addr.length === 42;
  if (v3 && other !== 'ETH') return null; // the only v3 vKOIN pool we use is vKOIN/WETH
  return v3
    ? { other, sell: { v: 3, path: ['vKOIN', 'ETH'] }, buy: { v: 3, path: ['ETH', 'vKOIN'] } }
    : { other, sell: { v: 4, other, toV: false }, buy: { v: 4, other, toV: true } };
}
const DEC = { vKOIN: 8, USDT: 6, USDC: 6, ETH: 18 };
const toRaw = (x, dec) => BigInt(Math.floor(x * 10 ** Math.min(dec, 12))) * 10n ** BigInt(Math.max(0, dec - 12));

// A quote the chain refused (e.g. NotEnoughLiquidity) has revert data; a network or node problem does not.
export const isRevert = e => !!e && ((typeof e.data === 'string' && /^0x/i.test(e.data)) || /revert/i.test(String(e.message || '')));
// Quote once; a refused quote -> null ("can't trade that way"); a network problem is retried, then thrown, so the
// whole cross-chain check ends in ERROR and an open alert is left as it is (never closed by a blip).
async function tryQuote(quoteLeg, leg, raw, tries, waitMs) {
  for (let i = 0; ; i++) {
    try { return await quoteLeg(leg, raw); }
    catch (e) {
      if (isRevert(e)) return null;
      if (i >= tries - 1) throw new Error('Ethereum quote failed (network): ' + (e && e.message));
      await new Promise(r => setTimeout(r, waitMs * (i + 1)));
    }
  }
}
// Price (USD per vKOIN) of a test trade worth testUsd, both ways. null = that way can't be traded.
export async function quoteEthPool(p, { native, testUsd, quoteLeg, ethUsd, tries = 3, waitMs = 2000 }) {
  const legs = ethLegs(p);
  const out = { sell: null, buy: null };
  if (!legs) return out;
  const usd = legs.other === 'ETH' ? ethUsd : 1;
  if (!(usd > 0) || !(native > 0)) return out;
  // SELL: testUsd worth of vKOIN in, the other token out
  const vIn = testUsd / native;
  const sold = await tryQuote(quoteLeg, legs.sell, toRaw(vIn, DEC.vKOIN), tries, waitMs);
  const gotUsd = sold == null ? 0 : Number(sold) / 10 ** DEC[legs.other] * usd;
  if (gotUsd > 0) out.sell = gotUsd / vIn;
  // BUY: testUsd of the other token in, vKOIN out
  const bought = await tryQuote(quoteLeg, legs.buy, toRaw(testUsd / usd, DEC[legs.other]), tries, waitMs);
  const v = bought == null ? 0 : Number(bought) / 10 ** DEC.vKOIN;
  if (v > 0) out.buy = testUsd / v;
  return out;
}
