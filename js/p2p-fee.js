// A Few Pools fee for the Escrow swap and the Cross-chain swap. Pure functions only (no wallet, no network): the
// pages read the deal and build the transfers. Every user also pays their own network fees (Mana, or gas on other
// chains): A Few Pools never covers them.
//
// THE FEE RULE (Carl, 2026-12-15; audit AB-108 / AB-074, the same rule as the upgradeable escrow afp-escrow/1):
//  - 0.15% of EACH side of a swap, charged only when the trade happens (in the same transaction as the take).
//  - Any token pays: the fee is in the token itself, so no price is needed and none is read.
//  - Only the stablecoins have a cap: at most 30 whole tokens a side on vUSDT and vUSDC (Koinos) and USDC and USDT
//    (EVM chains). Every other token (KOIN, VHP, UP, vETH, ETH, WETH, any other token) pays 0.15% uncapped.
//  - Fees round down; a fee that rounds to 0 is skipped.
//  - Escrow take on Koinos: 0.15% of the tokens the taker receives AND 0.15% of the tokens the taker pays, taken by the
//    escrow contract itself inside the take (afp-escrow/1); the page adds no transfer and shows the contract's own quote.
//  - Escrow take on EVM chains: the escrow contract pays 0.15% of each side to that chain's fee wallet.
//  The Terms of Use must name these fees before mainnet is switched on in js/pools-config.js (a test in
//  tests/site/p2p-swaps.test.js enforces it).
//
// Cross-chain (mainnet off; A Few Pools' own sealed swap lock afp-htlc/1, audit AB-182/183/186/281/283): the Koinos lock
// contract itself keeps 0.15% of the KOIN claimed, at most the cap fixed in it at upload (POOLS_CONFIG.koinosSwapLock:
// 1,000 KOIN, an amount of KOIN, never of dollars); nothing here adds a fee to a Koinos claim. The other chain's swap
// contract (afp-htlc-fee/3) pays 0.15% of a USDC or ETH lock, at most $15 (USDC = $1, ETH at the price KoinPrice reads),
// to that chain's fee wallet (POOLS_CONFIG.crossChain.feeTo). Every other coin there (BNB, POL, AVAX, other tokens) is
// NOT charged on that side.
// Amounts are in the token's smallest units (bigint).

export const SIDE_BPS = 15n; // 0.15% per side
export const CAP_USD = 30; // cross-chain only (dollar values), kept for that page
export const CAP_UNITS = 30n; // escrow: at most 30 whole tokens a side, on the stablecoins only
// Koinos stablecoins (8 decimals) with the 30-token cap; any other Koinos token is uncapped
export const CAPPED = Object.freeze({
  '12VoHz41a4HtfiyhTWbg9RXqGMRbYk6pXh': 'vUSDT',
  '1N8iYrYEJdCVK1rhbqv3qZUzHcpoeKmFnj': 'vUSDC',
});
const EVM_CAPPED = Object.freeze({ USDC: true, USDT: true });
export const CLAIM_CAP_USD = 15; // cross-chain: the most a USDC or ETH lock on the other chain pays
// The six tokens the site knows by name (the swap aggregator's fee tokens), used for the cross-chain prices and for
// names in the fee words; any token pays the escrow fee.
export const FEE_TOKENS = Object.freeze({
  '19GYjDBVXU7keLbYvMLazsGQn3GTWHjHkK': 'KOIN',
  '12Y5vW6gk8GceH53YfRkRre2Rrcsgw7Naq': 'VHP',
  '17t977jJZ7DYKPQsjqtStbpvmde1DditXW': 'UP',
  '1Tf1QKv3gVYLjq34yURSHw5ErTYbFjqTG': 'vETH',
  '12VoHz41a4HtfiyhTWbg9RXqGMRbYk6pXh': 'vUSDT',
  '1N8iYrYEJdCVK1rhbqv3qZUzHcpoeKmFnj': 'vUSDC',
});
export const KOIN = '19GYjDBVXU7keLbYvMLazsGQn3GTWHjHkK';
const UNIT = 100000000n; // all six fee tokens have 8 decimals
const MICRO = 1000000n; // dollars are counted in millionths
const ADDRESS = /^1[1-9A-HJ-NP-Za-km-z]{25,34}$/;

/** bps of an amount, rounded down; 0 for nothing or a negative amount. */
export function feeOf(amount, bps = SIDE_BPS) {
  const a = BigInt(amount);
  if (a <= 0n) return 0n;
  return (a * BigInt(bps)) / 10000n;
}

/** The fee wallet from the site config; throws if it is missing or not an address (never send a fee nowhere). */
export function feeWallet(config = globalThis.POOLS_CONFIG) {
  const to = config && config.feeTo;
  if (!ADDRESS.test(String(to || ''))) throw new Error('The fee wallet is not set. Nothing was sent.');
  return to;
}

const toMicro = (usd) => (Number.isFinite(usd) && usd > 0 ? BigInt(Math.round(usd * 1e6)) : 0n);

/**
 * Dollars per whole token, in millionths; 0n = unknown. prices: { koinUsd, ethUsd, koinPer: { [token]: KOIN per
 * token } } (from KoinPrice.read() and KoinPrice.koinRates(), see pricesFrom()).
 */
export function usdMicro(token, prices = {}) {
  const sym = FEE_TOKENS[token];
  const koinUsd = Number(prices.koinUsd);
  if (sym === 'vUSDT' || sym === 'vUSDC') return MICRO;
  if (sym === 'KOIN') return toMicro(koinUsd);
  if (sym === 'vETH') return toMicro(Number(prices.ethUsd));
  const per = Number(prices.koinPer?.[token]);
  if (sym === 'UP') return toMicro(per * koinUsd);
  if (sym === 'VHP') return toMicro((per > 0 && per < 1 ? per : 1) * koinUsd); // VHP is worth at most 1 KOIN
  return 0n;
}

/**
 * The prices the fee needs, from window.KoinPrice (js/koinprice.js): kp = KoinPrice.read(), rates =
 * KoinPrice.koinRates(). A thin KOIN price (little money in the pools) counts as unknown, so it can't inflate a fee.
 */
export function pricesFrom(kp, rates = {}) {
  if (!kp || !(kp.price > 0) || kp.thin) return {};
  const koinPer = {};
  for (const [id, r] of Object.entries(rates || {})) if (r && r.koin > 0 && 2 * r.koinSide * kp.price >= 100) koinPer[id] = r.koin;
  return { koinUsd: kp.price, ethUsd: kp.ethUsd > 0 ? kp.ethUsd : 0, koinPer };
}

/** 0.15% of a side, capped at 30 whole tokens when the token is a stablecoin (decimals: the token's). */
export function sideFee(amount, capped, decimals = 8) {
  const f = feeOf(amount);
  if (!capped) return f;
  const cap = CAP_UNITS * 10n ** BigInt(decimals);
  return f > cap ? cap : f;
}

/**
 * Escrow take on Koinos: an array of 0 to 2 fees { token, amount, from, to, side: 'receive' | 'pay', symbol,
 * decimals, usdMicro }, all sent by the taker in the take transaction. deal from readDeal(). metas (optional, display
 * only): { [token]: { symbol, decimals } } as the deal card showed them. No price is read: each side pays 0.15% of
 * itself, vUSDT and vUSDC at most 30 tokens (AB-108 / AB-074: who pays never depends on a price, so no side can dodge
 * the fee by being hard to price).
 */
export function escrowTakeFees(deal, taker, to, metas = {}) {
  if (!deal || !ADDRESS.test(String(taker || ''))) return [];
  const sides = [
    { token: deal.giveToken, amount: BigInt(deal.giveAmount), side: 'receive' },
    { token: deal.getToken, amount: BigInt(deal.getAmount), side: 'pay' },
  ];
  const out = [];
  for (const s of sides) {
    if (!ADDRESS.test(String(s.token || '')) || !(s.amount > 0n)) continue;
    const amount = sideFee(s.amount, Object.hasOwn(CAPPED, s.token));
    if (amount <= 0n) continue;
    const m = metas && Object.hasOwn(metas, s.token) ? metas[s.token] : undefined;
    const known = Object.hasOwn(CAPPED, s.token) || Object.hasOwn(FEE_TOKENS, s.token);
    const decimals = known ? 8 : Number.isInteger(m?.decimals) && m.decimals >= 0 && m.decimals <= 36 ? m.decimals : undefined;
    out.push({
      token: s.token, amount, from: taker, to, side: s.side, // a token that is not one of the six is named with its short address too, so it can't pass as KOIN or vUSDT
      symbol: known ? FEE_TOKENS[s.token] || CAPPED[s.token] : `${typeof m?.symbol === 'string' && m.symbol ? m.symbol : 'token'} (${s.token.slice(0, 6)}…)`,
      decimals, usdMicro: Object.hasOwn(CAPPED, s.token) ? (amount * MICRO) / UNIT : 0n,
    });
  }
  return out;
}

/**
 * The settings A Few Pools publishes for its Koinos swap lock (POOLS_CONFIG.koinosSwapLock and feeTo), as Koinos Tools'
 * readKoinosHtlc takes them: { feeTo, feeBps, caps, tokens }. A test chain's tokens have other addresses, so there only
 * the fee and its wallet are given. Throws when they are missing or malformed (never check a lock against nothing).
 */
export function koinosLockSettings({ mainnet = true } = {}, config = globalThis.POOLS_CONFIG) {
  const l = config && config.koinosSwapLock;
  const ok = l && Number.isInteger(l.feeBps) && l.feeBps > 0 && l.feeBps <= 15
    && Array.isArray(l.caps) && l.caps.some((c) => c && c.token === KOIN) && l.caps.every((c) => c && ADDRESS.test(String(c.token || '')) && /^[1-9][0-9]*$/.test(String(c.cap || '')))
    && Array.isArray(l.tokens) && l.tokens.length > 0 && l.tokens.every((t) => ADDRESS.test(String(t)));
  if (!ok) throw new Error('The swap lock\'s settings are not published. Nothing was sent.');
  const base = { feeTo: feeWallet(config), feeBps: l.feeBps };
  return mainnet ? { ...base, caps: l.caps.map((c) => ({ token: c.token, cap: String(c.cap) })), tokens: [...l.tokens] } : base;
}

/** What the Koinos lock keeps when `amount` of `token` is claimed: bps rounded down, at most the token's cap. */
export function koinosClaimFee(amount, token, { feeBps = 0, caps = [] } = {}) {
  let f = feeOf(amount, feeBps);
  for (const c of caps) if (c.token === token && f > BigInt(c.cap)) f = BigInt(c.cap);
  return f;
}

/** The published KOIN cap in plain words, e.g. "1,000 KOIN" ('' when none is published). */
export function koinCapText(config = globalThis.POOLS_CONFIG) {
  const c = ((config && config.koinosSwapLock && config.koinosSwapLock.caps) || []).find((x) => x && x.token === KOIN);
  if (!c) return '';
  const [whole, frac] = amountText(BigInt(c.cap)).split('.');
  return `${whole.replace(/\B(?=(\d{3})+$)/g, ',')}${frac ? `.${frac}` : ''} KOIN`;
}

const amountText = (amount, decimals = 8) => {
  const d = BigInt(Number.isInteger(decimals) && decimals >= 0 && decimals <= 36 ? decimals : 8);
  const unit = 10n ** d;
  const whole = amount / unit;
  const frac = d > 0n ? (amount % unit).toString().padStart(Number(d), '0').replace(/0+$/, '') : '';
  return `${whole}${frac ? `.${frac}` : ''}`;
};

/** Plain words for the escrow fees, e.g. "A Few Pools fee (0.15% from each side ...): 1.5 KOIN + 0.15 vUSDT ...". */
export function feeWords(fees) {
  const list = (Array.isArray(fees) ? fees : [fees]).filter(Boolean);
  const network = 'You also pay your own network fee (Mana).';
  if (!list.length) return `No A Few Pools fee on this trade. ${network}`;
  // a token with no known decimals is shown in its smallest units, never as if it had 8
  const parts = list.map((f) => (Number.isInteger(f.decimals) ? `${amountText(f.amount, f.decimals)} ${f.symbol || 'tokens'}` : `${f.amount} smallest units of ${f.symbol || 'the token'}`)).join(' + ');
  return `A Few Pools fee (0.15% from each side; at most ${CAP_UNITS} vUSDT or vUSDC a side, no cap on other tokens): ${parts}, in the same transaction, only if it goes through. ${network}`;
}

// ---------- the other chain's side of a cross-chain swap ----------

const EVM_HEX = /^0x[0-9a-fA-F]{40}$/;

/** That chain's fee wallet from the site config (crossChain.feeTo[chainKey]); throws if it is missing or not an address. */
export function evmFeeWallet(chainKey, config = globalThis.POOLS_CONFIG) {
  const to = config?.crossChain?.feeTo?.[chainKey];
  if (!EVM_HEX.test(String(to || ''))) throw new Error('This chain\'s fee wallet is not set yet. Nothing was sent.');
  return to;
}

// With no ETH price the $15 cap can't be worked out. Up to 1 ETH it is not needed: 0.15% of 1 ETH is $15 only at $10,000.
const ETH_NO_PRICE_MAX = 1n;

/**
 * The fee a lock on another chain carries (paid by the swap contract to that chain's fee wallet only if the swap is
 * claimed): 0.15% of the amount, at most $15, on USDC and on ETH (the chain's own coin). chain: { network, symbol,
 * tokens: { SYM: address } }; token: address (0x000... = the chain's own coin); decimals: the token's.
 * 0n: this coin is not charged (any other coin, and test networks). null: it is charged, but the ETH price is unknown
 * and the amount is over 1 ETH, so the fee can't be worked out (AB-282: never read an unknown price as "no fee").
 */
export function evmLockFee({ chain, token, amount, decimals }, prices = {}) {
  if (chain?.network !== 'mainnet') return 0n;
  const a = BigInt(amount);
  if (a <= 0n) return 0n;
  const full = feeOf(a);
  const native = /^0x0{40}$/.test(String(token));
  const sym = native ? chain.symbol : Object.keys(chain.tokens || {}).find((k) => String(chain.tokens[k]).toLowerCase() === String(token).toLowerCase());
  const isEth = native && sym === 'ETH';
  if (sym !== 'USDC' && !isEth) return 0n;
  const unit = 10n ** BigInt(decimals);
  const usd = isEth ? toMicro(Number(prices.ethUsd)) : MICRO;
  if (usd <= 0n) return a <= ETH_NO_PRICE_MAX * unit ? full : null;
  const cap = (BigInt(CLAIM_CAP_USD) * MICRO * unit) / usd; // $15 in the token's smallest units
  return full < cap ? full : cap;
}

// ---------- the escrow on EVM chains (afp-escrow-fee/1) ----------

/**
 * EVM escrow take: { payFee, getFee } (smallest units), both carried by the taker's take transaction and paid by the
 * escrow contract to that chain's fee wallet only if the take goes through. Each is 0.15% of its side (the contract
 * allows no more); USDC and USDT are capped at 30 tokens a side, every other token (ETH, WETH, any other) pays 0.15%
 * uncapped (the fee rule above). Pass sym '' for a custom token (its name could copy USDC): uncapped. Test networks:
 * no fee (as the Terms say). sides: { amount, sym, decimals }. usdMicro: the stablecoin part in dollars.
 */
export function escrowEvmFees({ network, want, sell }) {
  const sides = [want, sell].map((s) => ({ amount: BigInt(s?.amount ?? 0), sym: s?.sym, decimals: BigInt(s?.decimals ?? 0) }));
  if (network !== 'mainnet') return { payFee: 0n, getFee: 0n, usdMicro: 0n };
  const capped = (sym) => typeof sym === 'string' && Object.hasOwn(EVM_CAPPED, sym);
  const fees = sides.map((s) => sideFee(s.amount, capped(s.sym), s.decimals));
  const usd = sides.reduce((t, s, i) => t + (capped(s.sym) ? (fees[i] * MICRO) / 10n ** s.decimals : 0n), 0n);
  return { payFee: fees[0], getFee: fees[1], usdMicro: usd };
}
