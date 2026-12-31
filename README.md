# A Few Pools

Liquidity pools, a swap aggregator and a trading bot for the Koinos blockchain.

Live site: https://afewpools.com (static, served by Cloudflare Pages and deployed from `main` by the owner; no backend, no server-side keys).

## Where things are

The top of the repo looks busy because the website is deployed straight from it: every page at the top is a live afewpools.com address, so those files stay where they are. Everything else lives in a folder.

**Website pages (each one is a live address, e.g. afewpools.com/vhp.html; do not move or rename):**

| File | Page |
|---|---|
| `index.html` | Pools page (home): pools, add/remove liquidity, swap with KoinDX routing, price chart; its Rebalance view (`?view=rebalance`) is the Rebalance page. Code: `js/pools.js`, `js/swap.js`, `js/rebalance.js`, `js/pools-insights.js` |
| `route.html` | Best route finder (read-only quotes; one-step routes link to the swap). Code: `js/route.js` |
| `vhp.html` | VHP/KOIN chart and VHP buying tools |
| `learn.html` | Learn: plain-English answers (KOIN, mana, VHP, pools, the swap, bridged tokens), each with a link to act. No script of its own |
| `roadmap.html` | The Roadmap page's address; forwards to the home page's Roadmap view (`./?view=roadmap`, `js/views.js`): what is built and what is coming next, with a thumbs up or down on each coming item the owner opens for votes (`js/roadmap-votes.js`, `contracts/votes`). Public: never bot thresholds, gaps or private plans |
| `install.html` | Get the app: an Install button and the steps for each phone and browser (the link to share on social media). Text only; `js/app.js` opens the right steps, styles in `css/views.css` |
| `market.html` | Moved to Koinos Tools (This week on Koinos); forwards there. Code: `js/to-manaworks.js` |
| `tokens.html` | Official token and contract addresses, checked on-chain in the browser. Code: `js/official-tokens.js` |
| `explorer.html` | Moved to Koinos Tools (Wallet history); forwards there, keeping `?a=` |
| `holders.html` | Token holders: verified tokens first, then other tokens, or any token by address (`?token=`). Lists come from a 3-hourly data job (published at `data.afewpools.com/stats/`); others read live in the browser. Code: `js/holders.js`, `js/holders-live.js`, `scripts/token-holders.mjs` |
| `bot.html` | Bot status dashboard (pause controls only for the owner, after a Kondor sign-in) |
| `terms.html` | Terms of Use; users must agree before connecting a wallet (`js/terms-gate.js`) |
| `privacy.html` | Privacy policy: Terms section 15 on its own page (a test keeps it equal) |
| `licenses.html` | Third-party licenses of the libraries, code and font the site ships |
| `pools.html` | Old address; forwards to the home page so old links keep working |
| `baskets.html` | The Baskets page's address; forwards to the home page's Baskets view (`./?view=baskets`, `js/views.js`): what Baskets are, live sponsor numbers and the browse grid; tapping a Basket opens Rebalance with it filled in. Code: `js/rebalance.js`, `js/baskets.js`, `js/to-baskets.js` |
| `dust.html` | The Sweep dust page's address; forwards to the home page's Sweep dust view (`./?view=dust`, `js/views.js`). Code: `js/dust.js`, `js/to-dust.js` |
| `koincity.html` | Moved to Koinos Tools (KoinCity stakes); forwards there |
| `escrow.html` | Escrow swap: trade Koinos tokens with anyone in one step (the maker locks tokens, the taker pays and both sides get theirs at once), an A Few Pools fee of 0.15% of each side (vUSDT and vUSDC at most 30 a side, other tokens uncapped) in the same take transaction, and a board of listed deals (1 vUSDT per listing). Code: `js/escrow-page.js`, `js/escrow-evm.js`, `js/p2p-fee.js`, `js/p2p-board.js`, `kt/tools/escrow/`. **Takes no new deals today:** the first Koinos escrow (`1JdWbd…5vhJ`) is retired (cancel and return only), the first Base escrow is no longer shown (its built-in fee wallet is not ours; its makers can still cancel on chain, Terms 6D), the next versions are not uploaded yet, and the offer board is not uploaded yet. See `docs/p2p-swaps.md` and Terms section 6D |
| `cross-chain.html` | Cross-chain swap: KOIN for coins on other chains with time-locked swaps (no bridge), a fee of 0.15% of each side (0.15% of the KOIN claimed on Koinos and 0.15% of the coins claimed on the other chain, each at most $15), and a board of listed asks. Code: `js/xchain-page.js`, `kt/tools/cross-chain-swap/`. **Test networks only** (`crossChain.mainnet: false` in `js/pools-config.js`); see `docs/p2p-swaps.md` and Terms section 6D |
| `launch.html` | The Launch a pair page's address; forwards to the home page's Launch view (`./?view=launch`, `js/views.js`): check a token, send the owner a request link, add the first liquidity with its required lock in one transaction. Code: `js/launch.js`, `js/launch-rules.js`, `js/to-launch.js`; lock contract `contracts/sharelock/` |
| `rebalance.html` | The Rebalance page's address; forwards to the home page's Rebalance view (`./?view=rebalance`, `js/views.js`). Code: `js/rebalance.js`, `js/to-rebalance.js` |
| `owner.html` | The Owner panel's address (not in search or the menu); forwards to the home page's Owner view (`./?view=owner`, `js/views.js`). The owner tools still show only for the owner's wallet. Code: `js/pools.js`, `js/to-owner.js` |
| `swap-box.html` | Swap box for other sites: partners pick tokens and copy a one-line iframe code. Code: `js/swap-box.js` |
| `press.html` | For listing sites and press: descriptions, facts, logos, contract addresses and the public data links. Listing drafts: `docs/listings/` |
| `swap.html` | The link to post on social media: the same swap box as a full page, set to a pair with `?from=KOIN&to=UP&amount=10`. Code: `js/embed.js`, `js/swap-share.js` |
| `embed.html` | The swap box itself, shown inside partner sites. Never connects a wallet; its button opens the swap here in a new tab. Code: `js/embed.js` |
| `liquidity.html` | Liquidity links for other sites and the Koinos Tools picture book: `?pool=BUN/FLOUR&action=add&amount=5` forwards to the home page with that pool picked (`#liquidity`). Code: `js/to-liquidity.js`, `js/deep-links.js`. Link formats: `docs/book-links.md` |

**Website support files (the host and browsers look for them at the top):** `CNAME` (the afewpools.com domain, left from GitHub Pages), `.nojekyll`, `robots.txt`, `sitemap.xml`, `sw.js` (offline/app support), `manifest.webmanifest` (phone app install), `.well-known/` (`security.txt`).

**Folders:**

| Folder | What it is |
|---|---|
| `js/`, `css/`, `img/` | Website code, styles and images. The Ethereum tab is `js/eth-swap.js` + `js/eth-abi.js` (vKOIN to ETH/USDT/USDC through Uniswap with MetaMask, selling vKOIN only while the Vortex bridge is paused; shown when `ethPublic: true` in `js/pools-config.js`, or with `?eth=1`) |
| `vendor/` | Third-party browser libraries, copied from npm and pinned (`vendor/SHA256SUMS`). No CDN scripts |
| `bot/` | Trading bot run by the owner (Node.js). See `bot/README.md`. The bot also loads `js/abi.js`, `js/loopcore.js` and `contracts/pool/build/pool-abi.json`, so those must not move |
| `workers/` | Cloudflare workers. `workers/alerts/`: the bot's alert emails (the bot POSTs to it; it emails one fixed inbox), set up once with `workers/alerts/setup-alerts.mjs` |
| `contracts/pool/` | The pool smart contract (AssemblyScript, Koinos SDK). Deployed at `17JXKTCKbhAemkUnU7414frEXBj2X6DebR` |
| `contracts/baskets/` | The Baskets contract (saved and sponsored Baskets). Live on mainnet at `175Wqv9SybhhC4j27wRYqFGRHmQ3k153Ch` since 2026-12-04; see `docs/baskets-contract.md` |
| `contracts/votes/` | Roadmap votes contract: a thumbs up or down per wallet per item (one wallet one vote, or token-weighted per item), owner + two-key upgrades, never holds tokens. Live on mainnet at `13MaPxYJYkmbjthL9X9JCmXfjS5Gi1yr24` since 2026-12-06; see `docs/votes-contract.md` |
| `contracts/offers/` | Offer board contract for the Escrow and Cross-chain swap pages: listings (1 vUSDT each, up to 30 days, at most 10 open per wallet) and free reply messages. No owner, no upgrades, never holds tokens. Not uploaded yet; see `docs/p2p-swaps.md` |
| `kt/` | Code copied from Koinos Tools (MIT, `kt/LICENSE`) for the Escrow and Cross-chain swap pages; each file says where it came from and what A Few Pools changed |
| `contracts/evil-token/`, `contracts/freeze-token/` | Test-only tokens that misbehave on purpose (attack and frozen-token tests on the local chain). Never uploaded to mainnet |
| `scripts/` | Data jobs (pool stats, holders, market history) that run on a schedule and publish to `data.afewpools.com`, plus `scripts/check.mjs` (`npm run check`) and the merge gate `scripts/pr-check.mjs` |
| `tests/`, `integration/` | Website tests, Ethereum calldata tests, and the local-chain contract tests |
| `docs/` | Contract notes (`baskets-contract.md`, `votes-contract.md`), the liquidity plan, listing drafts and the old notes archive. `docs/optional/` holds a Dependabot config that is off by default. `docs/ai/` is the AI working kit: prompts, the done-checklist, decisions and the architecture diagram |
| `.claude/` | Claude Code settings, slash commands, the reviewer agent and the protect-files hook (refuses edits to key and secret files) |
| `.cursor/` | Cursor rules (project, security, workflow); they point to `AGENTS.md` |
| `.github/` | Pull request template only. There are no GitHub Actions workflows on purpose |

**Project notes at the top (Claude reads these by name at the start of every session, so they stay at the top):**

| File | What it is |
|---|---|
| `CLAUDE.md` | The rules Claude follows in this repo |
| `AGENTS.md` | The short rule list every AI tool shares (Cursor, Grok). `CLAUDE.md` wins if they disagree |
| `STATUS.md` | Handoff note: where the work stands right now |
| `TASKS.md` | The to-do list |
| `PROGRESS.md` | One line per finished task |
| `LESSONS.md` | Proposed and approved rule changes (each needs the owner's APPROVE) |
| `NOTES.md` | Goals, rules and facts |
| `README.md`, `LICENSE`, `LICENSE-MIT`, `package.json` | This page, the license (plus the MIT text for the few parts also released under MIT), and the `npm run check` command |

A test (`tests/site/repo-layout.test.js`) fails if a new file or folder appears at the top without being added to this map, so the top stays tidy.

## Security model

- **Wallets sign everything.** The site never sees a private key or seed phrase. Koinos transactions go to Kondor, Pocket Signer, KOIN Vault or a phone wallet over WalletConnect; Ethereum and Base transactions go to MetaMask.
- **Minimum return on every trade.** If the price moves past it, the transaction reverts.
- **Exact approvals only.** Koinos approvals and Ethereum ERC-20/Permit2 approvals are for the exact trade amount (Permit2 expiry 30 minutes). USDT's allowance is reset to 0 before a new approve.
- **Ethereum swaps are simulated** (`eth_call`) before the wallet is asked to sign.
- **Aggregator fee:** 0.1%, only on swaps where no part of the route uses an A Few Pools pool (waived when one does; Ethereum swaps always pay it). On Koinos, when you pay with KOIN, VHP, UP, vETH, vUSDT or vUSDC the fee is 0.1% of what you pay; when you pay with any other token, the whole amount is swapped and the fee is 0.1% of what you receive, if that is one of those six tokens (a swap between two other tokens has no fee). Every pool's own trading fee, A Few Pools or KoinDX, applies either way and is already in the quote. The fee is a separate, visible transfer in the same transaction (Koinos fee to the operator's wallet `17sSArs9dkLDbDjt9Vj3vjKz3Uw3o7pvQJ`; Ethereum fee in the token you pay with, to `0xa7EDEaD00cA59C8Ef6c83Db9A328c5Af985B52Cb`, so a moving fee route can never make the swap fail). Fee addresses are constants in `js/pools-config.js` and `js/swap.js`; the full rule is in the Terms, section 7A.
- **Content Security Policy** on every page: scripts only from this site, no inline scripts, `connect-src` limited to the named Koinos/Ethereum nodes and APIs, `frame-src` limited to WalletConnect Verify, `form-action 'none'`.
- **No outside code at runtime:** all libraries are vendored and hashed.
- **Bot safety:** the bot's address is protected by an on-chain Bot Guard (only amounts it approves per trade can leave), trades only when the end result is more KOIN, never sells KOIN except into VHP above the burn rate, and can be paused only by the owner: the STOP file next to the bot, or the remote pause (`remote-pause-on.bat` / `remote-pause-off.bat`): a decision signed with the owner's `pause.key` and kept on the alerts worker; the bot checks the signature itself, and if it can't read a signed decision it stays paused.
- **No personal data collected.** No accounts, sign-ups, emails, analytics, ads or tracking cookies, and no server of our own that stores visitor data. The browser keeps settings in its own storage only; the alerts worker only emails the owner about the owner's bot. Full list: Terms of Use, section 15 (Privacy).
- Report a vulnerability: `/.well-known/security.txt` (GitHub private vulnerability reporting).

## Known trust assumptions (for reviewers)

- **Pool contract (v4 on mainnet; v3 was uploaded 2026-12-03):** the contract key can no longer move the tokens the pool holds (an `authorize` override refuses any transfer the pool's own code did not make). A code change needs two keys: an on-chain owner announcement, then the contract key's signature. A 48-hour wait between the two is built in but **off for now**; the owner can switch it on once, and then it can never be switched off. Until then, code can change with an on-chain announcement but no waiting period. v3 adds an emergency withdrawal (if one token of a pool refuses transfers, a provider can still take out the other token, and the refused one is recorded as owed) and a two-step owner handover (the new wallet must accept); v4 adds `transfer_shares` (move pool shares to another wallet) and `get_version`. The owner can pause swaps and deposits in all pools at once (one switch); withdrawals stay open. The code has had automated and AI-assisted reviews but no independent professional audit. The Terms (section 6) say this plainly.
- Only the owner can create pools. The owner can raise or lower each pool's fee at any time, never above 3%, and the owner's cut of that fee (10% at creation), never above 20%; the rest stays in the pool for liquidity providers. Both caps are in the contract code.
- Public RPC and API endpoints (Koinos nodes, KoinDX API, GeckoTerminal, publicnode.com) can be wrong or unavailable. The UI uses them for quotes and display only; the wallet still shows the final transaction and the on-chain minimum return protects the user.
- Bridging is never done by the site. The Vortex bridge was hacked on 2026-12-10 and is paused, so no page links to it or offers to buy vKOIN (one switch: `VORTEX_PAUSED` in `js/eth-swap.js`; the page texts say so too).

## Tests

The code lives on GitHub (it was on GitLab from 2026-12-11 to 2026-12-12; that copy is retired). No code host runs anything: GitHub Actions are off and there is no CI file. The merge gate is `node scripts/pr-check.mjs --pr <n>`, run from a clean, up-to-date `main` (see CLAUDE.md, "Commands"). It runs the suites below:

| Job | Command | What it checks |
|---|---|---|
| bot | `cd bot && npm ci --workspaces=false && npm test` | unit tests and the audit's regression tests (`bot/audit-bot-tests/`): trade selection, fee conversion, owner-only pause, guards |
| eth-swap | `cd tests/eth && npm ci --workspaces=false && npm test` | Ethereum calldata is byte-identical to the official Uniswap SDKs (21 cases) |
| pool-contract | `cd contracts/pool && npm ci --workspaces=false && npm run build && npm test` | Contract unit tests; built wasm matches the committed one |
| local-chain | `cd integration && npm ci --workspaces=false && npm test`, then `page.js`, `guard.js`, `upgrade.js`, `baskets.js`, `votes.js`, `offers.js`, `exit.js`, `handover.js`, `stress.js` and the runbook rehearsals | Deploys the contracts on a local Koinos chain (Docker) and runs the contract checks, drives the Pools page in jsdom, runs a scam-token attack against the Bot Guard, and rehearses upgrades, the emergency exit and the owner handover |

## Not financial advice, no warranty

A Few Pools is free-to-use software and a front end for public smart contracts. It is not an exchange, broker, custodian or adviser, it holds no one's keys or funds, there is no A Few Pools token, and nothing here or on the site is financial, investment, legal or tax advice. Using DeFi can lose you money, sometimes all of it. Everything is provided as is, without warranty, and use of the site is governed by the [Terms of Use](https://afewpools.com/terms.html), including the arbitration agreement and class action waiver in section 14. Figures about pools, fees or the operator's bot describe the past and are not a promise.

## License

**Not open source. All rights reserved.** The code is public so anyone can read and audit it, but it belongs to its owner (GitHub account `bawcejawn`, operating as A Few Pools). You may not copy, modify, redistribute, host or reuse it, or deploy copies of the contracts, without written permission. See `LICENSE` for the full terms. Exception: three parts (the Roadmap votes contract, the KoinCity stakes viewer and the liquidity positions view) are also released under the MIT License; `LICENSE` section 8 lists the exact files. Third-party libraries in `vendor/`, `bot/guard/` and `integration/fixtures/` keep their own licenses (listed at the end of `LICENSE`), and so do the open-source libraries compiled into our contract `.wasm` files (`contracts/pool/LICENSE-third-party`). Charts by [TradingView Lightweight Charts](https://github.com/tradingview/lightweight-charts) (licence in `vendor/`).
