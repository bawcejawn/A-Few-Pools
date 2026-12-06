// A Few Pools fee for the Escrow swap and the Cross-chain swap (Carl, 2026-12-06): 0.3% of a trade that
// succeeds, sent to the fee wallet in the SAME transaction as the take (escrow) or the claim (cross-chain), so it is
// paid only when the trade happens. Pure functions only (no wallet, no network): the pages build the transfer.
//
// Which token pays (the same six tokens as the swap aggregator fee). The Terms of Use must name these fees before
// mainnet is switched on in js/pools-config.js (a test in tests/site/p2p-swaps.test.js enforces it):
//  - Escrow take: 0.3% of the token the taker RECEIVES, if it is one of the six; otherwise 0.3% of the token the
//    taker PAYS, if that is one of the six; otherwise no fee (junk for junk). The taker signs and pays it.
//  - Cross-chain claim on Koinos: 0.3% of the KOIN the receiver claims (mainnet allows KOIN only). The receiver
//    signs the claim, so only the receiver's own claim carries the fee; the page claims only from the receiver.
// Amounts are in the token's smallest units (bigint); the fee rounds down, and a fee that rounds to 0 is skipped.

export const FEE_BPS = 30n; // 0.3%
export const FEE_TOKENS = Object.freeze({
  '19GYjDBVXU7keLbYvMLazsGQn3GTWHjHkK': 'KOIN',
  '12Y5vW6gk8GceH53YfRkRre2Rrcsgw7Naq': 'VHP',
  '17t977jJZ7DYKPQsjqtStbpvmde1DditXW': 'UP',
  '1Tf1QKv3gVYLjq34yURSHw5ErTYbFjqTG': 'vETH',
  '12VoHz41a4HtfiyhTWbg9RXqGMRbYk6pXh': 'vUSDT',
  '1N8iYrYEJdCVK1rhbqv3qZUzHcpoeKmFnj': 'vUSDC',
});
export const KOIN = '19GYjDBVXU7keLbYvMLazsGQn3GTWHjHkK';
const ADDRESS = /^1[1-9A-HJ-NP-Za-km-z]{25,34}$/;

export function feeOf(amount) {
  const a = BigInt(amount);
  if (a <= 0n) return 0n;
  return (a * FEE_BPS) / 10000n;
}

/** The fee wallet from the site config; throws if it is missing or not an address (never send a fee nowhere). */
export function feeWallet(config = globalThis.POOLS_CONFIG) {
  const to = config && config.feeTo;
  if (!ADDRESS.test(String(to || ''))) throw new Error('The fee wallet is not set. Nothing was sent.');
  return to;
}

/** Escrow take: { token, amount, from, to, side: 'receive' | 'pay' } or null (no fee). deal from readDeal(). */
export function escrowTakeFee(deal, taker, to) {
  if (!deal || !ADDRESS.test(String(taker || ''))) return null;
  const pick = (token, amount, side) => {
    const fee = feeOf(amount);
    return fee > 0n ? { token, amount: fee, from: taker, to, side, symbol: FEE_TOKENS[token] } : null;
  };
  if (FEE_TOKENS[deal.giveToken]) return pick(deal.giveToken, deal.giveAmount, 'receive');
  if (FEE_TOKENS[deal.getToken]) return pick(deal.getToken, deal.getAmount, 'pay');
  return null;
}

/**
 * Cross-chain claim on Koinos mainnet: { token: KOIN, amount, from, to } or null. lock from readKoinosLock();
 * claimer: the wallet that signs the claim. Throws when someone other than the receiver would claim on mainnet
 * (the fee is paid from the KOIN just received, so only the receiver can carry it).
 */
export function claimFee(lock, claimer, to, network) {
  if (network !== 'mainnet') return null; // test networks: practice, no fee
  if (!lock || lock.token !== KOIN) throw new Error('Only KOIN locks can be claimed here on Koinos mainnet. Nothing was sent.');
  if (lock.receiver !== claimer) throw new Error('On A Few Pools only the receiver of a lock claims it (the 0.3% fee comes out of what it receives). Connect the receiving wallet. Nothing was sent.');
  const fee = feeOf(lock.amount);
  return fee > 0n ? { token: KOIN, amount: fee, from: claimer, to, symbol: 'KOIN' } : null;
}

/** Plain words for a fee, e.g. "0.3% fee: 0.03 KOIN to A Few Pools". */
export function feeWords(fee, decimals = 8) {
  if (!fee) return 'No A Few Pools fee on this trade.';
  const d = BigInt(10) ** BigInt(decimals);
  const whole = fee.amount / d;
  const frac = (fee.amount % d).toString().padStart(Number(decimals), '0').replace(/0+$/, '');
  return `0.3% fee: ${whole}${frac ? `.${frac}` : ''} ${fee.symbol || 'tokens'} to A Few Pools, in the same transaction (only if it goes through).`;
}
