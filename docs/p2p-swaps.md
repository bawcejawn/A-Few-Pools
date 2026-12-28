# Escrow swap and Cross-chain swap (escrow.html, cross-chain.html)

Carl's decisions (2026-12-06): A Few Pools owns both pages; the Koinos Tools pages link here (they may add `?ref=book`, which the pages ignore). Fee (changed 2026-12-06 16:24 UTC; escrow cap changed 2026-12-15, see below): 0.15% from EACH side of a trade, only when the trade succeeds, paid in the same transaction, to the fee wallet `17sSArs9dkLDbDjt9Vj3vjKz3Uw3o7pvQJ`. A board of open offers: 1 vUSDT per listing, not refunded, up to 30 days. Users pay their own network fees (Mana, gas); A Few Pools never covers them (Carl, 2026-12-06).

## What is where

| Part | Files | Zone |
|---|---|---|
| Pages | `escrow.html`, `cross-chain.html`, `js/escrow-page.js`, `js/xchain-page.js`, `css/p2p.css` | YELLOW |
| Fee rules (pure) | `js/p2p-fee.js` | RED in spirit (money) |
| Offer board client | `js/p2p-board.js`, `js/offersabi.js` | RED in spirit (builds transactions) |
| Offer board contract | `contracts/offers/` (`Offers.ts`, `deploy.js`) | RED |
| Copied Koinos Tools code | `kt/` (MIT, `kt/LICENSE`; the commit is in `kt/SOURCE`; written only by `scripts/kt-sync.mjs`, which lists and marks each "A Few Pools change"; CI checks it against a fresh Koinos Tools clone, audit AB-063) | RED (builds transactions) |
| Switches and addresses | `js/pools-config.js`: `escrow`, `offers`, `crossChain.mainnet`, `crossChain.deployments` | RED |
| Upload button | Owner page, "Send prepared offer board setup" (`js/pools.js` `doSendOffers`, `js/prepared-upload.js` `checkPreparedOffers`) | YELLOW |

Everything is OFF until the contracts are uploaded and a follow-up PR fills in their addresses. With the switches off, the pages still work on test networks (no fee there).

## How the fee is paid

- **Escrow take** (the fee rule, Carl 2026-12-15, audit AB-108/074; same as the upgradeable escrow `afp-escrow/1`): 0.15% of the token the taker receives AND 0.15% of the token the taker pays (on Koinos the escrow contract takes both inside the take and the page adds no transfer; the caps below are that contract's settings, and the page shows its exact quote), in the tokens themselves, any token. Only stablecoins are capped: at most 30 tokens a side on vUSDT and vUSDC (Koinos) and USDC and USDT (EVM escrow); every other token pays 0.15% uncapped. No price is read, so no side can dodge the fee by being hard to price. Mainnet only. Code: `js/p2p-fee.js` (`escrowTakeFees`, `escrowEvmFees`); test `tests/site/ab108-fee-rule.test.js`.
- **Cross-chain claim**: on Koinos the sealed swap lock (`contracts/swaplock`, `afp-htlc/1`) keeps the fee itself at the claim: 0.15% of the KOIN claimed, **at most 1,000 KOIN** (Carl, 2026-12-21: about $15 with KOIN at $0.015, its price before the December bridge exploit; the lock counts KOIN, so the dollar value moves with the price). The published settings are in one place, `POOLS_CONFIG.koinosSwapLock` in `js/pools-config.js`: the deploy script and the page both refuse a mainnet lock with any other fee, cap or token list (audit AB-281). The page adds no KOIN transfer of its own. The other chain's swap contract (`afp-htlc-fee/3`) takes 0.15% of USDC or ETH, at most $15; other coins there (BNB, POL, AVAX, any other token) are not charged. When the ETH price can't be read, a lock of up to 1 ETH pays the plain 0.15% and a bigger one is not made; a lock already made is shown with a "cannot check" warning (AB-282). That side pays the fee to that chain's EVM fee wallet: since 2026-12-16 (audit AB-108, Carl) every EVM fee, on every EVM chain (Uniswap swap fee, EVM escrow, cross-chain), goes to the Terms 7A address `0xa7EDEaD00cA59C8Ef6c83Db9A328c5Af985B52Cb` (`POOLS_CONFIG.crossChain.feeTo` and `ethFeeTo`). No EVM escrow is listed until a new one paying that wallet is put on a chain.
- Koinos Tools' `signAndSend` refuses to sign anything other than what was built, so the fee can't be dropped by the wallet. Someone could still trade with the contracts directly without the fee; that is accepted (the contracts are Koinos Tools' public, no-owner contracts).

## The offer board

- `post` kind 1 (escrow deal: points at an escrow contract and deal id), kind 2 (cross-chain ask: text), kind 3 (free reply to an open listing, carrying an offer or reply link). Kinds 1 and 2 pull the 1 vUSDT fee from the lister inside the post; the page adds an allowance of exactly the fee first (vUSDT has KCS-4 allowances).
- 1 to 30 days; note up to 1000 bytes; at most 10 open listings per wallet; only the lister cancels (no refund).
- No owner. `authorize` always says no and all three upload flags are on, so nobody can act as the board and its code can never be replaced, not even with its key. The fee settings are set once, in the upload transaction.
- Tests: `contracts/offers/assembly/__tests__/offers.spec.ts` (unit), `integration/offers.js` (real local chain, in CI), `tests/site/offers-setup.test.js` and `tests/site/p2p-swaps.test.js`.

## Upload day (Carl, in this order; Claude gives the exact commands in chat)

1. Merge the PR (nothing goes live with money until step 6).
2. **Escrow contract**: on the Koinos Tools Escrow page, upload it to mainnet with a NEW Kondor account (no tokens, no allowances), as that page explains. Send Claude its address.
3. **Cross-chain (HTLC) contracts**: on the Koinos Tools Cross-chain page, upload the Koinos HTLC to mainnet the same way, and the EVM HTLC on each chain you want (each costs that chain's gas; Base and Arbitrum are cheapest). Send Claude each address with its chain.
4. **Offer board**: in PowerShell, in `contracts\offers`: `npm ci --workspaces=false`, then `$env:OFFERS_KEY="D:\offers-contract.key"`, `node deploy.js keygen`, `node deploy.js deploy <owner wallet> https://api.koinos.io`. On afewpools.com/owner.html press **Send prepared offer board setup**, choose `offers-deploy-tx.json`, compare the fingerprint `83959847db9e119451b97a11e729ce05cccd80f65ed7a075f94a17217fae1e9a`, sign in Kondor. Then `node deploy.js confirm offers-deploy-tx.json https://api.koinos.io` (or `send` first if the page saved `offers-deploy-tx-signed.json`). Keep the key on D:.
5. Send Claude the addresses. Claude opens a small PR that fills `js/pools-config.js` (`escrow`, `offers`, `crossChain.deployments`) and sets `crossChain.mainnet: true`.
6. Terms of Use 1.8 (7A) names the swap fee, the listing fee and that network fees are the user's (needs Carl's legal review before mainnet).
