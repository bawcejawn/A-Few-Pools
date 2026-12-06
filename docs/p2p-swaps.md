# Escrow swap and Cross-chain swap (escrow.html, cross-chain.html)

Carl's decisions (2026-12-06): A Few Pools owns both pages; the Koinos Tools pages link here (they may add `?ref=book`, which the pages ignore). 0.3% fee only when a trade succeeds, paid in the same transaction, to the fee wallet `17sSArs9dkLDbDjt9Vj3vjKz3Uw3o7pvQJ`. A board of open offers: 1 vUSDT per listing, not refunded, up to 30 days. Users pay their own network fees and Mana.

## What is where

| Part | Files | Zone |
|---|---|---|
| Pages | `escrow.html`, `cross-chain.html`, `js/escrow-page.js`, `js/xchain-page.js`, `css/p2p.css` | YELLOW |
| Fee rules (pure) | `js/p2p-fee.js` | RED in spirit (money) |
| Offer board client | `js/p2p-board.js`, `js/offersabi.js` | RED in spirit (builds transactions) |
| Offer board contract | `contracts/offers/` (`Offers.ts`, `deploy.js`) | RED |
| Copied Koinos Tools code | `kt/` (MIT, `kt/LICENSE`, commit 8c86a5d; every file has a header and marks each "A Few Pools change") | RED (builds transactions) |
| Switches and addresses | `js/pools-config.js`: `escrow`, `offers`, `crossChain.mainnet`, `crossChain.deployments` | RED |
| Upload button | Owner page, "Send prepared offer board setup" (`js/pools.js` `doSendOffers`, `js/prepared-upload.js` `checkPreparedOffers`) | YELLOW |

Everything is OFF until the contracts are uploaded and a follow-up PR fills in their addresses. With the switches off, the pages still work on test networks (no fee there).

## How the fee is paid

- **Escrow take**: one extra token transfer in the taker's take transaction: 0.3% of the token the taker receives if it is KOIN, VHP, UP, vETH, vUSDT or vUSDC; otherwise 0.3% of the token the taker pays if it is one of those; otherwise no fee. Mainnet only. The maker pays no fee.
- **Cross-chain claim**: one extra KOIN transfer in the Koinos claim transaction: 0.3% of the KOIN claimed. Only the receiver may claim on mainnet from this page (the fee comes out of what they receive). Koinos side is KOIN only.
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
4. **Offer board**: in PowerShell, in `contracts\offers`: `npm ci`, then `$env:OFFERS_KEY="D:\offers-contract.key"`, `node deploy.js keygen`, `node deploy.js deploy <owner wallet> https://api.koinos.io`. On afewpools.com/owner.html press **Send prepared offer board setup**, choose `offers-deploy-tx.json`, compare the fingerprint `896fe82f775ae970bfc0c1953553eff469ce1c069ff8d79ed86e69a2c9f91393`, sign in Kondor. Then `node deploy.js confirm offers-deploy-tx.json https://api.koinos.io` (or `send` first if the page saved `offers-deploy-tx-signed.json`). Keep the key on D:.
5. Send Claude the addresses. Claude opens a small PR that fills `js/pools-config.js` (`escrow`, `offers`, `crossChain.deployments`) and sets `crossChain.mainnet: true`.
6. Before that PR is merged: Terms of Use section for the 0.3% fee and the listing fee (Terms 1.8 draft, needs Carl's legal review).
