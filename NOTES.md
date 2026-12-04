# A Few Pools - notes (Goals, Rules, Facts, current state)

Short and kept true. The old dated log (2026-11-25 to 2026-11-30) is frozen in `docs/notes-archive-2026-11.md`;
when CLAUDE.md or a workflow says "see NOTES.md, <date>", look for that date there. New work is logged in `PROGRESS.md`.
If code and these notes disagree, trust the code and fix the note.

## Current state (2026-12-01)

afewpools.com is live (GitHub Pages from `main`, own domain since 2026-11-30). The site offers Koinos swaps through the
aggregator (KoinDX + A Few Pools pools), loops, liquidity, cross-chain price compare, a Tokens page, and a public Ethereum
tab (ETH/USDT/USDC <-> vKOIN via Uniswap; `ethPublic: true` in `js/pools-config.js`). The A Few Pools pool contract runs v2 on mainnet since
2026-12-02 (PR #19 merged): the contract key can no longer move pool tokens; code upgrades need an owner announcement plus
the contract key, with the 48 h delay built in but OFF. v3 (emergency exit, owner wallet pays uploads) ships with Terms 1.6.
The trading bot runs live on Carl's PC (KOIN loops first, then loops from vETH/vUSDT/vUSDC, VHP buys with a mana hold and a
standing 500 KOIN loop bankroll; bot PRs #36-#48). It only changes when Carl runs `update-bot.bat`. Branches `bot-control`,
`bot-status`, `stats` and `holders-state` are in live use by the bot/workflows: do not touch them. Alerts run from a
scheduled workflow that really fires every several hours, not every 10 minutes. Open: alert #30 (cross-chain gap, see T2.3).

## Goals (from Carl, in priority order)

1. Accumulate **KOIN and VHP** (Carl mines on Koinos, so VHP is the main target). No real amount of VHP goes into pools (Carl, 2026-12-04): VHP in a pool is VHP that is not mining. A small KOIN/VHP seed pool (about 100/100) is OK so others can add to it.
2. Accumulate **USDC, ETH and BTC** from other chains, then bring them onto Koinos through the **Vortex bridge** (vortexbridge.io). Find where fees on other chains block arbitrage that a feeless chain (Koinos) or bridged vKOIN could capture.
3. Possibly create Koinos liquidity pools with a higher fee (around 1%). KoinDX pools charge a fixed 0.25%, so a 1% pool would need its own pool contract or another DEX. Research only; needs Carl's decision.
4. Keep everything one or two clicks with the connected Kondor wallet, clear and safe.

## Rules

The hard rules are in `CLAUDE.md` and win over anything here. In short: commit locally only (never push, merge or deploy;
Carl pushes), never touch keys or secrets, never spend money, no on-chain actions, read-only and free public data only.
(The old rule "small, clearly-safe fixes go to `main`" is retired.)

## Facts

- KoinDX router (periphery) `17e1q6Fh5RgnuA8K7v4KvXXH4k9qHgsT5s`, `swap_tokens_in(from, receiver, amountIn, amountOutMin, path[])`, entry 2335548678. Path uses `koin` / `vhp` names or token addresses. Approve the input token to the router first, in the same transaction.
- Pair `get_reserves` (0x6d0c5abf): field 2 = token0 reserve, field 3 = token1 reserve. KoinDX API `token0/token1` order matches.
- KoinDX `get_config`: `feeOn = true` (protocol takes part of LP fees).
- Koinos: **KOIN can only be transferred if it has all of its mana.** Mana recharges over about 5 days. Spendable KOIN ~= current mana.
- Another bot already runs KOIN loops with `amountOutMin = amountIn + 1`.
- Most current loops go through tokens not on KoinDX's official list (`tokens.koindx.com/mainnet.json`, 32 tokens).
- Bridged vKOIN pools: Ethereum (Uniswap v3/v4, 1% fee), Base (Uniswap v4), Solana (Raydium CLMM). GeckoTerminal API works from the page (CORS ok).
- (from the 2026-11-25 log) Script tags carry `?v=<timestamp>` so browsers load new JS right after a deploy. Bump it on every JS change: `V=$(date -u +%Y%m%d%H%M); sed -i -E "s#src=\"(js/[a-z]+\.js)(\?v=[0-9]+)?\"#src=\"\1?v=$V\"#g" index.html` (do the same for every other `.html` page that loads the changed file).
- (from the 2026-11-26 log) GitHub scheduled workflows run late (hours) or skip runs, especially on new schedules; a schedule's actor is the last user who edited the cron line. Never promise real-time behaviour from a scheduled workflow.
- Translations (2026-12): the site has a Spanish version (js/i18n.js + js/i18n-es.js, EN/ES picker in the menu and the phone More sheet). Keys are the exact English text; untranslated text stays English. Translated pages: index.html (not the Rebalance, Sweep dust or owner parts) and learn.html, plus the menu, footer and phone app bar everywhere; the Terms stay English with a Spanish notice that the English governs. When you change English text on those pages, update js/i18n-es.js: `tests/site/i18n.test.js` names the missing or out-of-date line. New pages need `js/i18n-es.js` then `js/i18n.js` right before `js/site-nav.js`.
