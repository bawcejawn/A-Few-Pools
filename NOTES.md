# A Few Pools - notes (Goals, Rules, Facts, current state)

Short and kept true. The old dated log (2026-11-25 to 2026-11-30) is frozen in `docs/notes-archive-2026-11.md`;
when CLAUDE.md or a workflow says "see NOTES.md, <date>", look for that date there. New work is logged in `PROGRESS.md`.
If code and these notes disagree, trust the code and fix the note.

## Current state (2026-12-05)

afewpools.com is live (own domain since 2026-11-30; GitHub Pages until 2026-12-10, Cloudflare Pages deployed by Carl since then). The site offers Koinos swaps through the
aggregator (KoinDX + A Few Pools pools), loops, liquidity, Rebalance and Baskets, cross-chain price compare, a Tokens page,
and a public Ethereum tab (vKOIN -> ETH/USDT/USDC via Uniswap, buying vKOIN is off while the Vortex bridge is paused; `ethPublic: true` in `js/pools-config.js`). The A Few Pools
pool contract runs v3 on mainnet since 2026-12-03 (emergency exit, two-step owner handover, owner wallet pays uploads; the
48 h upgrade delay is built in but OFF). The Baskets contract is live since 2026-12-04 (`baskets` in `js/pools-config.js`);
the Roadmap votes contract is not uploaded yet. The trading bot runs live on Carl's PC (loops from KOIN, UP and the
v-tokens, VHP buys below the burn rate). Its settings live only in Carl's `bot/config.json`, never in this repo or any
public place. It only changes when Carl runs `update-bot.bat`. Branches `bot-control`, `bot-status`, `stats` and
`holders-state` are in live use by the bot/workflows: do not touch them. Scheduled workflows really fire every several
hours, not every 10 minutes.

## Goals (from Carl, in priority order)

1. Accumulate **KOIN and VHP** (Carl mines on Koinos, so VHP is the main target). No real amount of VHP goes into pools (Carl, 2026-12-04): VHP in a pool is VHP that is not mining. A small KOIN/VHP seed pool (about 100/100) is OK so others can add to it.
2. Accumulate **USDC, ETH and BTC** from other chains, then bring them onto Koinos over a bridge (**not Vortex for now**: hacked 2026-12-10, paused since 2026-12-12, and koinos.io says not to use it or buy vKOIN). Find where fees on other chains block arbitrage that a feeless chain (Koinos) or bridged vKOIN could capture.
3. Possibly create Koinos liquidity pools with a higher fee (around 1%). KoinDX pools charge a fixed 0.25%, so a 1% pool would need its own pool contract or another DEX. Research only; needs Carl's decision.
4. Keep everything one or two clicks with the connected Kondor wallet, clear and safe.

## Rules

The hard rules are in `CLAUDE.md` and win over anything here. In short: commit locally only (never push, merge or deploy;
Carl pushes), never touch keys or secrets, never spend money, no on-chain actions, read-only and free public data only.
(The old rule "small, clearly-safe fixes go to `main`" is retired.)

## Facts
- Share lock (AB-105): its `get_pair_total` is NOT trusted (storage left at the address before set-up can inflate it); a page that shows locked liquidity sums the issued locks (`get_locks`, ids 1..next_id-1). Before the lock address goes into `js/pools-config.js` (`shareLock`), check on chain that the address's first transaction ever was the page's upload + initialize set-up.

- KoinDX router (periphery) `17e1q6Fh5RgnuA8K7v4KvXXH4k9qHgsT5s`, `swap_tokens_in(from, receiver, amountIn, amountOutMin, path[])`, entry 2335548678. Path uses `koin` / `vhp` names or token addresses. Approve the input token to the router first, in the same transaction.
- Pair `get_reserves` (0x6d0c5abf): field 2 = token0 reserve, field 3 = token1 reserve. KoinDX API `token0/token1` order matches.
- KoinDX `get_config`: `feeOn = true` (protocol takes part of LP fees).
- Koinos: **KOIN can only be transferred if it has all of its mana.** Mana recharges over about 5 days. Spendable KOIN ~= current mana.
- Another bot already runs KOIN loops with `amountOutMin = amountIn + 1`.
- Most current loops go through tokens not on KoinDX's official list (`tokens.koindx.com/mainnet.json`, 32 tokens).
- Bridged vKOIN pools: Ethereum (Uniswap v3/v4, 1% fee), Base (Uniswap v4), Solana (Raydium CLMM). GeckoTerminal API works from the page (CORS ok).
- (from the 2026-11-25 log) Script tags carry `?v=<timestamp>` so browsers load new JS right after a deploy. Bump it on every JS change: `V=$(date -u +%Y%m%d%H%M); sed -i -E "s#src=\"(js/<name>\.js)(\?v=[0-9]+)?\"#src=\"\1?v=$V\"#g" *.html` with `<name>` the changed file (e.g. `i18n-es`). Use the same stamp on every page that loads that file, `terms.html` too, so no page keeps an old copy.
- (from the 2026-11-26 log) GitHub scheduled workflows run late (hours) or skip runs, especially on new schedules; a schedule's actor is the last user who edited the cron line. Never promise real-time behaviour from a scheduled workflow.
- Translations (2026-12): the site has a Spanish version (js/i18n.js + js/i18n-es.js, EN/ES picker in the menu and the phone More sheet). Keys are the exact English text; untranslated text stays English. Translated pages: index.html (not the Rebalance, Sweep dust or owner parts) and learn.html, plus the menu, footer and phone app bar everywhere; the Terms stay English with a Spanish notice that the English governs. When you change English text on those pages, update js/i18n-es.js: `tests/site/i18n.test.js` names the missing or out-of-date line. New pages need `js/i18n-es.js` then `js/i18n.js` right before `js/site-nav.js`.
- Data path (since 2026-12-10): the PC job runner (its `site-jobs` folder, project `afp`) runs `scripts/market-history.mjs` (7,37 past each hour UTC), `scripts/token-holders.mjs` (every 3 h at :23), `scripts/pool-stats.mjs` (12:41 daily) and copies the bot's `data\status.json` (every 10 min, own lane), from its own code copy `code\afp` (update it by hand when those scripts, `js/pool-discovery.js`, `js/holders-live.js`, `js/pools-config.js`, `js/official-tokens.js` or `contracts/pool/build/pool-abi.json` change). It uploads to R2 bucket `afp-data`, served at `https://data.afewpools.com/` (`stats/`, `bot-status/`). The site (Cloudflare Pages project `afewpools-site`) does NOT update on merge: Carl redeploys the public files with wrangler after each merge that touches the site.
