# Architecture

How the pieces actually connect. Names of folders, not wallet addresses. The ids live in `js/pools-config.js` and must not be copied here.

```mermaid
flowchart TD
  visitor[Person in a browser]
  pages[GitHub Pages serves main as afewpools.com]
  html[HTML pages at the repo root]
  js[js scripts, no build step]
  cfg[js/pools-config.js names contracts and fee wallets]
  wallets[Kondor, Pocket Signer, WalletConnect, KOIN Vault, MetaMask]
  koinos[Koinos nodes, public and Carl's own]
  koindx[KoinDX API and router]
  eth[Public Ethereum node and Uniswap]
  chain[Contracts already configured: pool, baskets, votes, share lock, Koinos escrow]
  off[Still off in config: offer board empty, cross-chain mainnet false]
  bot[Bot on Carl's PC: bot/src/bot.js]
  math[js/loopcore.js and js/abi.js, loaded by the bot too]
  guard[On-chain Bot Guard]
  alerts[Cloudflare alerts worker]
  mail[One email inbox]
  gate[scripts/pr-check.mjs from a clean main]
  data[Branches left alone: bot-control, bot-status, stats, holders-state]

  visitor --> pages --> html --> js
  js --> cfg
  js --> wallets
  js --> koinos
  js --> koindx
  js --> eth
  wallets --> chain
  wallets --> off
  bot --> math
  bot --> koinos
  bot --> guard
  bot --> alerts --> mail
  gate --> pages
  bot -. reads status, does not get pushed by an AI .-> data
```

## What each box does
- **Pages.** `index.html` is the home page (pools, swap, liquidity, and several views). Other HTML files are either real pages (`route.html`, `vhp.html`, `learn.html`, `bot.html`, `escrow.html`, `cross-chain.html`) or forwards (`baskets.html`, `dust.html`, `market.html`). The map is the README section "Where things are".
- **Scripts.** Plain files. A change is invisible to returning browsers until the `?v=` query on the script tag changes. Fact: NOTES.md, section Facts.
- **Wallets.** The site builds a transaction and asks the wallet to sign. It does not hold the key. Pocket Signer is a pinned file in `vendor/`, not a script loaded from the internet at runtime.
- **Bot.** Every few seconds (`pollMs` in the example config is 3000) it reads reserves, looks for loops, and maybe buys VHP. Sends are queued one at a time so two transactions do not share a nonce. Fast mode, when his own node is first in the RPC list, re-prices a saved list of loops every block. The full candidate list is rebuilt on `loops.scanEverySec` (60 in the example).
- **Alerts.** The bot does not send email itself. It posts to the worker. The worker emails one inbox and stores the signed pause decision. Secrets are in Cloudflare, not in the repo.
- **Gate.** Nobody's laptop is "CI" on GitHub anymore. Before a merge, `scripts/pr-check.mjs` runs the pull request's tests from a throwaway folder, using the checkers from `main`.
- **Data branches.** Jobs Carl runs publish public stats there. An AI must not push them.

## What is not in the picture on purpose
A database. A login account on afewpools.com. A server that signs. A fiat ramp. Those do not exist, and the plan does not add the last two as something this site operates.
