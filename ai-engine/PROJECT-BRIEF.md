# Project brief — A Few Pools

## What it is
A Few Pools is the website at https://afewpools.com plus the contracts and the trading bot behind it. The site is static files. GitHub Pages serves the `main` branch. There is no app server and no build step. Each page is an HTML file. Browser scripts live in `js/` and load with a `?v=` stamp so a refresh picks up a change after a merge.

The product, in plain words:

- **Pools.** People add two tokens and earn a share of the swap fee. The pool contract is already on Koinos mainnet (v3 since 2026-12-03). A review of the live home page on 2026-12-13 saw **13 pools open**. The code does not store that number. `js/pools-config.js` lists 6 starter pairs (KOIN with vETH, vUSDT and vUSDC, and the three pairs among those v-tokens). The page also discovers pools the owner created. Trust the live page for the count.
- **Swaps.** The swap box routes across A Few Pools pools and KoinDX. There is an Ethereum tab (public) for ETH, USDT and USDC against bridged vKOIN, through Uniswap, signed in MetaMask.
- **Baskets, rebalance, dust, launch.** Extra tools on the same home page, opened as views. Some older URLs only forward to those views.
- **The loop bot.** `bot/` runs on Carl's Windows PC. It looks for loops (a circle of swaps that ends with more of the start token) and buys VHP when that beats burning KOIN. The shared math is `js/loopcore.js`. The bot also loads `js/abi.js` and `contracts/pool/build/pool-abi.json`.

## Who it is for
Carl, who mines on Koinos and wants more KOIN and VHP, and any person who wants to swap or provide liquidity without handing over a key. The site never sees a private key. Wallets sign. The bot's key stays on Carl's PC.

## What "done" means
Done is not "more code". Done is all of these:

1. The HTML a search engine or a link preview reads matches the live site. It must not say the pool contract is not deployed. (That sentence is still in `index.html` today. See AE-01.)
2. Open pull requests that touch contracts or signing are either merged by Carl after `scripts/pr-check.mjs` passes, or closed by Carl because he does not want them. An AI does not merge them.
3. The loop bot improvements in `ai-engine/TASKS.md` (batching, latency, a pool listener, a sudden-gap check, and the nonce timeout hole) have tests and, only after Carl says so, are what his PC runs. Merging bot code does nothing until Carl runs `update-bot.bat` himself.
4. Money from outside trading follows the 2026-12-13 notes: sell things that already exist (the swap box, sponsored baskets), and send people to licensed on-ramps with a link. A Few Pools does not hold customer dollars and does not issue a stablecoin.
5. `npm run check` passes on `main`. The merge gate `node scripts/pr-check.mjs --pr <n>` has been run from a clean `main` against the commit Carl is about to merge.

## What is in bounds
Docs, page copy, tests, and carefully reviewed bot or contract changes on a branch. Partner links that leave the site. Paper-mode bot tests.

## What is out of bounds
Mainnet deploys. Testnet deploys from an AI. Live bot runs. Custody, a homemade fiat ramp, or a new stablecoin. Paid APIs. Pushing `main`. Touching `bot-control`, `bot-status`, `stats` or `holders-state`.

## How it makes money today
Pool fees (the owner's cut is set at creation, capped by the contract), a 0.1% aggregator fee on Koinos routes that skip A Few Pools pools, an Ethereum-tab fee, and a request fee for sponsored baskets. New ideas are in `ai-engine/ROADMAP.md`. They are not built yet. Prices in the 2026-12-13 monetize note are guesses, not offers.

## Goals (Carl's order, from NOTES.md)
1. Accumulate KOIN and VHP. VHP in a pool is VHP that is not mining. A small KOIN/VHP seed is acceptable. A large one is not.
2. Accumulate USDC, ETH and BTC elsewhere, then bridge. The site links out. It does not run the bridge.
3. Maybe a higher-fee pool later. Research only until Carl decides.
4. Keep every action one or two clicks, in the person's own wallet.
