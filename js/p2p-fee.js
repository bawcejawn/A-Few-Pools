// A Few Pools fee for the Escrow swap and the Cross-chain swap (Carl, 2026-12-06 16:24 UTC, replacing the earlier
// 0.3%): 0.15% charged to EACH side of a swap, at most $30 in total per swap. It is sent to the fee wallet in the
// SAME transaction as the take (escrow) or the claim (cross-chain), so it is paid only when the trade happens.
// Every user also pays their own network fees (Mana, or gas on other chains): A Few Pools never covers them.
// Pure functions only (no wallet, no network): the pages read prices and build the transfers.
//
// Which tokens pay (the same six tokens as the swap aggregator fee, all with 8 decimals). The Terms of Use must name
// these fees before mainnet is switched on in js/pools-config.js (a test in tests/site/p2p-swaps.test.js enforces it):
//  - Escrow take (Carl chose 2026-12-06 16:27 UTC: the taker's transaction carries both halves): 0.15% of the
//    tokens the taker receives AND 0.15% of the tokens the taker pays, each if it is one of the six. When only one
//    side is one of the six, that side carries both halves (0.3% of it). Junk for junk: no fee.
//  - Cross-chain claim on Koinos: 0.15% of the KOIN the receiver claims, at most $15 (the Koinos side's half of the
//    $30).
//  - Cross-chain, the other chain's side (Carl, 2026-12-08: each chain has its own fee wallet, fees go straight to it):
//    the swap contract there (afp-htlc-fee/2) pays the fee to that chain's fee wallet (POOLS_CONFIG.crossChain.feeTo)
//    inside the claim, out of what the receiver gets. The locker's page sets it: 0.15% of the lock, at most $15
//    (USDC = $1, ETH at the price KoinPrice reads; another coin has no price here, so it is not charged).
//  - The $30 cap: each fee is valued in dollars (vUSDT and vUSDC = $1; KOIN and vETH at the prices KoinPrice reads
//    from on-chain pools; UP and VHP through their KOIN pool rates, VHP never above 1 KOIN). When the total is over
//    the cap, every part shrinks by the same ratio. A part whose dollar value can't be worked out is not charged
//    (never more than the cap, never a refused trade because a price could not be read).
// Amounts are in the token's smallest units (bigint); fees round down, and a fee that rounds to 0 is skipped.

export const SIDE_BPS = 15n; // 0.15% per side
export const CAP_USD = 30; // per swap, all fees together
export const CLAIM_CAP_USD = 15; // cross-chain: the Koinos side's half of the cap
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
const REFERENCE = Object.freeze({ vUSDT: true, vUSDC: true, KOIN: true }); // $1, or the KOIN median over several pools
const SINGLE_POOL = Object.freeze({ UP: true, VHP: true }); // priced through one KOIN pool each (KoinPrice.koinRates)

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

// Shrinks the parts so their dollar total is at most capMicro. Parts with no known value are dropped.
function capped(parts, capMicro) {
  const valued = parts.filter((p) => p.amount > 0n && p.priceMicro > 0n);
  const usd = (p) => (p.amount * p.priceMicro) / UNIT;
  const total = valued.reduce((s, p) => s + usd(p), 0n);
  if (total <= capMicro) return valued;
  return valued.map((p) => ({ ...p, amount: (p.amount * capMicro) / total })).filter((p) => p.amount > 0n);
}

/**
 * Escrow take: an array of 0 to 2 fees { token, amount, from, to, side: 'receive' | 'pay', symbol, usdMicro }, all
 * sent by the taker in the take transaction. deal from readDeal(); prices: { koinUsd }.
 */
export function escrowTakeFees(deal, taker, to, prices = {}) {
  if (!deal || !ADDRESS.test(String(taker || ''))) return [];
  const sides = [
    { token: deal.giveToken, amount: BigInt(deal.giveAmount), side: 'receive' },
    { token: deal.getToken, amount: BigInt(deal.getAmount), side: 'pay' },
  ];
  const paying = sides.filter((s) => FEE_TOKENS[s.token] && s.amount > 0n);
  if (!paying.length) return [];
  // dollar prices read from the chain only: a price implied by the deal could be set low by the maker and let a
  // fee slip past the cap, so a side with no read price is not charged
  for (const s of sides) s.priceMicro = FEE_TOKENS[s.token] ? usdMicro(s.token, prices) : 0n;
  // AB-074: UP and VHP are priced from ONE pool each, which a taker can push up just before the take; that would shrink
  // EVERY part under the $30 cap. When the other side has a price that can't be pushed up cheaply (vUSDT or vUSDC at
  // $1; KOIN, a median over several pools; VHP, never above that KOIN price), the deal itself is the reference: UP or
  // VHP is valued at the lower of its pool price and the deal's price, so pumping its pool can't cut the fee.
  // (Pricing a side below its pool price only happens when the deal gives it cheaply: the taker then gains more than
  // the fee, and the review shows the fee in tokens before anything is signed.)
  const ref = sides.find((s) => REFERENCE[FEE_TOKENS[s.token]] && s.priceMicro > 0n && s.amount > 0n)
    ?? sides.find((s) => FEE_TOKENS[s.token] === 'VHP' && s.priceMicro > 0n && s.amount > 0n);
  if (ref) {
    for (const s of sides) {
      if (s === ref || !SINGLE_POOL[FEE_TOKENS[s.token]] || !(s.priceMicro > 0n) || !(s.amount > 0n)) continue;
      // $ per whole token at the deal's own rate (all six have 8 decimals); at least 1 millionth so it is still charged
      const dealMicro = (ref.amount * ref.priceMicro) / s.amount || 1n;
      if (dealMicro < s.priceMicro) s.priceMicro = dealMicro;
    }
  }
  const bps = paying.length === 2 ? SIDE_BPS : 2n * SIDE_BPS; // one side carries both halves
  const parts = paying.map((s) => ({ token: s.token, amount: feeOf(s.amount, bps), side: s.side, priceMicro: s.priceMicro }));
  return capped(parts, BigInt(CAP_USD) * MICRO).map((p) => ({
    token: p.token, amount: p.amount, from: taker, to, side: p.side, symbol: FEE_TOKENS[p.token], usdMicro: (p.amount * p.priceMicro) / UNIT,
  }));
}

/**
 * Cross-chain claim on Koinos mainnet: [{ token: KOIN, amount, from, to, symbol, usdMicro }] or []. lock from
 * readKoinosLock(); claimer: the wallet that signs the claim. Throws when someone other than the receiver would claim
 * on mainnet (the fee is paid from the KOIN just received, so only the receiver can carry it).
 */
export function claimFees(lock, claimer, to, network, prices = {}) {
  if (network !== 'mainnet') return []; // test networks: practice, no fee
  if (!lock || lock.token !== KOIN) throw new Error('Only KOIN locks can be claimed here on Koinos mainnet. Nothing was sent.');
  if (lock.receiver !== claimer) throw new Error('On A Few Pools only the receiver of a lock claims it (the 0.15% fee comes out of what it receives). Connect the receiving wallet. Nothing was sent.');
  const parts = [{ token: KOIN, amount: feeOf(lock.amount), priceMicro: usdMicro(KOIN, prices) }];
  return capped(parts, BigInt(CLAIM_CAP_USD) * MICRO).map((p) => ({
    token: KOIN, amount: p.amount, from: claimer, to, symbol: 'KOIN', usdMicro: (p.amount * p.priceMicro) / UNIT,
  }));
}

const amountText = (amount) => {
  const whole = amount / UNIT;
  const frac = (amount % UNIT).toString().padStart(8, '0').replace(/0+$/, '');
  return `${whole}${frac ? `.${frac}` : ''}`;
};

/** Plain words for the fees, e.g. "A Few Pools fee (0.15% from each side, at most $30): 0.03 KOIN + 0.15 vUSDT ...". */
export function feeWords(fees) {
  const list = (Array.isArray(fees) ? fees : [fees]).filter(Boolean);
  const network = 'You also pay your own network fee (Mana).';
  if (!list.length) return `No A Few Pools fee on this trade. ${network}`;
  const parts = list.map((f) => `${amountText(f.amount)} ${f.symbol || 'tokens'}`).join(' + ');
  const usd = list.reduce((s, f) => s + (f.usdMicro || 0n), 0n);
  const about = usd > 0n ? ` (about $${(Number(usd) / 1e6).toFixed(2)})` : '';
  return `A Few Pools fee (0.15% from each side, at most $${CAP_USD} per swap): ${parts}${about}, in the same transaction, only if it goes through. ${network}`;
}

// ---------- the other chain's side of a cross-chain swap ----------

const EVM_HEX = /^0x[0-9a-fA-F]{40}$/;

/** That chain's fee wallet from the site config (crossChain.feeTo[chainKey]); throws if it is missing or not an address. */
export function evmFeeWallet(chainKey, config = globalThis.POOLS_CONFIG) {
  const to = config?.crossChain?.feeTo?.[chainKey];
  if (!EVM_HEX.test(String(to || ''))) throw new Error('This chain\'s fee wallet is not set yet. Nothing was sent.');
  return to;
}

/**
 * The fee a lock on another chain carries (paid by the swap contract to that chain's fee wallet only if the swap is
 * claimed): 0.15% of the amount, at most $15. chain: { network, symbol, tokens: { SYM: address } }; token: address
 * (0x000... = the chain's own coin); decimals: the token's. Test networks: 0. A coin with no dollar price here: 0.
 */
export function evmLockFee({ chain, token, amount, decimals }, prices = {}) {
  if (chain?.network !== 'mainnet') return 0n;
  const a = BigInt(amount);
  if (a <= 0n) return 0n;
  const full = feeOf(a);
  const native = /^0x0{40}$/.test(String(token));
  const sym = native ? chain.symbol : Object.keys(chain.tokens || {}).find((k) => String(chain.tokens[k]).toLowerCase() === String(token).toLowerCase());
  const usd = sym === 'USDC' ? MICRO : native && sym === 'ETH' ? toMicro(Number(prices.ethUsd)) : 0n;
  if (usd <= 0n) return 0n;
  const cap = (BigInt(CLAIM_CAP_USD) * MICRO * 10n ** BigInt(decimals)) / usd; // $15 in the token's smallest units
  return full < cap ? full : cap;
}

// ---------- the escrow on EVM chains (afp-escrow-fee/1) ----------

/**
 * EVM escrow take: { payFee, getFee } (smallest units), both carried by the taker's take transaction and paid by the
 * escrow contract to that chain's fee wallet only if the take goes through. Each is 0.15% of its side (the contract
 * allows no more), all together at most $30. A side is priced only when it is USDC or USDT ($1) or ETH/WETH (the ETH
 * price read on chain); a side with no price is not charged (the contract can't put both halves on one side). Test
 * networks: no fee (as the Terms say). sides: { amount, sym, decimals }.
 */
export function escrowEvmFees({ network, want, sell }, prices = {}) {
  const sides = [want, sell].map((s) => ({ amount: BigInt(s?.amount ?? 0), sym: s?.sym, decimals: BigInt(s?.decimals ?? 0) }));
  if (network !== 'mainnet') return { payFee: 0n, getFee: 0n, usdMicro: 0n };
  const full = sides.map((s) => feeOf(s.amount));
  const eth = toMicro(Number(prices.ethUsd));
  const price = (sym) => (sym === 'USDC' || sym === 'USDT' ? MICRO : sym === 'ETH' || sym === 'WETH' ? eth : 0n);
  const fees = sides.map((s, i) => (price(s.sym) > 0n ? full[i] : 0n));
  const usd = sides.map((s, i) => (fees[i] * price(s.sym)) / 10n ** s.decimals); // millionths of a dollar
  const total = usd[0] + usd[1];
  const cap = BigInt(CAP_USD) * MICRO;
  const scaled = total > cap ? fees.map((f) => (f * cap) / total) : fees;
  return { payFee: scaled[0], getFee: scaled[1], usdMicro: total > cap ? cap : total };
}
