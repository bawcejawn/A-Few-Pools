# Architecture

How the pieces connect. Folder and file names only: contract ids and wallets live in `js/pools-config.js` and are not copied here.

```mermaid
flowchart TD
  visitor[Person in a browser]
  cf[Cloudflare Pages: afewpools.com, deployed by Carl]
  html[HTML pages at the repo root + js/ scripts, no build]
  cfg[js/pools-config.js: contracts and fee wallets]
  wallets[Kondor, Pocket Signer, KOIN Vault, MetaMask]
  koinos[Koinos nodes: public and Carl's own]
  koindx[KoinDX pools and router]
  eth[Ethereum node and Uniswap]
  chain[Our contracts: pool, baskets, votes, share lock, escrow]
  runner[Jobs runner on Carl's PC]
  r2[Cloudflare R2: data.afewpools.com]
  bot[Loop bot on Carl's PC: bot/src]
  math[js/loopcore.js + js/abi.js, shared with the bot]
  guard[On-chain Bot Guard]
  worker[Cloudflare alerts worker: heartbeat, signed pause]
  mail[Carl's inbox]
  gh[GitHub: code and pull requests only]
  gate[scripts/pr-check.mjs from a clean main]

  visitor --> cf --> html --> cfg
  html --> wallets --> chain
  html --> koinos
  html --> koindx
  html --> eth
  html --> r2
  runner --> koinos
  runner --> r2
  bot --> math
  bot --> koinos
  bot --> koindx
  bot --> guard
  bot --> worker --> mail
  worker -. signed pause .-> bot
  gh --> gate
  gh -. update-bot.bat downloads a main commit .-> bot
```

- **Pages and scripts.** `index.html` is the home page (pools, swap, liquidity and several views); other HTML files are pages or forwards (README, "Where things are"). A script change reaches returning browsers only when its `?v=` stamp changes (NOTES.md, Facts).
- **Wallets.** The site builds a transaction; the wallet signs it. Pocket Signer is a pinned file in `vendor/`.
- **Data.** The runner reads the chain and uploads JSON to R2 on a timer (bot status, market history, holders, pool stats). Pages read it from data.afewpools.com. Nothing is committed to data branches any more.
- **Bot.** Reads reserves every block or poll, finds loops (`js/loopcore.js`), buys VHP when that beats burning KOIN, one transaction at a time. Alerts and the remote pause go through the worker. It changes only when Carl runs the updater.
- **Gate.** Before a merge, `scripts/pr-check.mjs` runs the pull request's tests with the checkers from `main`, each in a closed box (`scripts/gate-sandbox.mjs`: another user, no network, a throwaway copy of the folder).

Not in the picture on purpose: a database, user accounts, a server that signs, a fiat ramp.
