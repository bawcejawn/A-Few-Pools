# Koin-chart working notes

Running log for the overnight check-ins. Read this first, add to it every time.

## Goals (from the user, in priority order)

1. Accumulate **KOIN and VHP** (the user mines on Koinos, so VHP is the main target).
2. Accumulate **USDC, ETH and BTC** from other chains, then bring them onto Koinos through the **Vortex bridge** (vortexbridge.io). Find where fees on other chains block arbitrage that a feeless chain (Koinos) or bridged vKOIN could capture.
3. Possibly create Koinos liquidity pools with a higher fee (around 1%). KoinDX pools charge a fixed 0.25%, so a 1% pool would need its own pool contract or another DEX. Research only; needs the user's decision (PR, not merge).
4. Keep everything one or two clicks with the connected Kondor wallet, clear and safe.

## Rules for unattended work

- Read-only on-chain. Never sign or send transactions, never act on the user's wallet.
- Only free, safe, public data sources that need no keys or permissions.
- Small, clearly-safe fixes go to `main`. Anything that needs the user's input goes in a PR and is **not merged**.

## Facts learned

- KoinDX router (periphery) `17e1q6Fh5RgnuA8K7v4KvXXH4k9qHgsT5s`, `swap_tokens_in(from, receiver, amountIn, amountOutMin, path[])`, entry 2335548678. Path uses `koin` / `vhp` names or token addresses. Approve the input token to the router first, in the same transaction.
- Pair `get_reserves` (0x6d0c5abf): field 2 = token0 reserve, field 3 = token1 reserve. KoinDX API `token0/token1` order matches.
- KoinDX `get_config`: `feeOn = true` (protocol takes part of LP fees).
- Koinos: **KOIN can only be transferred if it has all of its mana.** Mana recharges over about 5 days. Spendable KOIN ~= current mana.
- Another bot already runs KOIN loops with `amountOutMin = amountIn + 1`.
- Most current loops go through tokens not on KoinDX's official list (`tokens.koindx.com/mainnet.json`, 32 tokens).
- Bridged vKOIN pools: Ethereum (Uniswap v3/v4, 1% fee), Base (Uniswap v4), Solana (Raydium CLMM). GeckoTerminal API works from the page (CORS ok).

## Log

- 2026-11-25 21:40 ET: v1 shipped (wallet, buy, loops, liquidity, cross-chain, alerts). User connected Kondor fine. Fixed: "Spendable KOIN" showed 0 because of a 10 KOIN mana buffer; now 1.5 KOIN, plus a note showing how much KOIN is still recharging mana. Loop empty state now explains hidden smaller/unlisted loops. Observed: VHP edge ~0%, no listed-token loops >= 1 KOIN, cross-chain gap ~2.4% after pool fees (Ethereum vKOIN above native).
- Script tags carry `?v=<timestamp>` so browsers load new JS right after a deploy. Bump it on every JS change: `V=$(date -u +%Y%m%d%H%M); sed -i -E "s#src=\"(js/[a-z]+\.js)(\?v=[0-9]+)?\"#src=\"\1?v=$V\"#g" index.html`
- Loops with unlisted tokens (21:37 ET): 6 found, best +8.7 KOIN via KOIN→vUSDC→USDS→KOIN. All share one tiny USDS/KOIN pool (~$3), so only one is takeable.
- 2026-11-25 23:46 ET (check-in 1): VHP edge +0.001% (none). Loops: 0 with listed tokens; 24 incl. unlisted, best +8.7 KOIN via KOIN→vUSDC→USDS→KOIN (unchanged since 21:37). Cross-chain 2.40% after pool fees (Ethereum vKOIN above native). LP 24h volume 78.8k KOIN, est 11.9%/yr.
  - Investigated why the USDS loop sits untaken: math verified against the contracts (all 8 decimals, orientation right, ~36.4 KOIN back for 27.7). The "bot" trades in those pools are old (KOIN/vUSDT showed KOIN at ~$0.01) and tiny (~0.12 KOIN, minOut = amountIn+1). Nobody is actively arbitraging these small pools right now; the loop is real but worth only ~$0.16.
  - Fixed: Buy button no longer offers trades whose extra VHP is under 0.01 ("No worthwhile edge right now"). Fixed the "new pool share" preview in Add liquidity (was approximate).
  - Reviewed: kondor-js sendTransaction returns {transaction, receipt} as used; reverted receipts throw before logging; loops use per-token decimals for screening and raw on-chain reserves for sizing; mana spend limit now 1.5 KOIN buffer. Smoke test clean.
- 2026-11-26 02:31 ET (check-in 2): VHP edge +0.001% (none). Cross-chain gap grew: Ethereum vKOIN 4.84% above native, 3.59% after pool fees (was 2.40%). LP 24h volume 67.0k KOIN.
  - BUG: the alert schedule had never fired (only manual runs) in ~11 h. Known GitHub behavior for new repos/schedules (delays of 8-14 h, dropped runs). Moved cron to minutes 7,17,27,... (off busy :00/:30), which also re-registers it, and dispatched a run by hand. Check next time whether scheduled runs appear.
  - Loop optimization measured on live data: listed-only = 0 loops; unlisted, 4 hops = 136 candidates, but they overlap heavily: the non-overlapping set is 4 loops worth ~14 KOIN total (best 8.7). 5 hops = 793 candidates, no extra profit (kept 4). VHP start adds ~1.09 VHP (VHP>DRUGS>67>KOIN>VHP).
  - Changed: scanner now lists only loops that don't share a pool with a better one (and says how many overlapping ones were folded), verifies top 40 instead of 24, and defaults to "KOIN or VHP".
  - Loops starting in vUSDC / vUSDT / vETH are the same USDS mispricing seen in another currency (~$0.14-0.16 each). Total Koinos loop opportunity right now is under $1, so growing USDC/ETH/BTC meaningfully needs other venues (see docs/scaling.md PR).
- Research PR opened: research/scaling (docs/scaling.md), not merged; 4 decisions for the user.
- 2026-11-26 05:15 ET (check-in 3): VHP edge +0.001% (none). Loops (listed tokens) 0. Cross-chain: Solana vKOIN now 5.00% above native, 3.75% after pool fees (Ethereum ~4.8%). LP est 10.1%/yr.
  - ALERT SCHEDULE STILL NEVER FIRED (only manual runs). A scheduled workflow's actor is the last user who changed the cron line; every change so far came from this session's app, which is the likely reason. Fix needs the user: edit the cron line once in the GitHub web editor (any tiny change) so the schedule is owned by their account. Put this in the morning summary.
  - UX pass (desktop + 375px mobile): no horizontal overflow. Fixed: panel title claimed "beats burning" at +0.001% (now needs >= 0.01 VHP gain); "Buy this amount" was clickable for amounts that get less than burning (now disabled with a clear label); mobile nav is now one swipeable row (two rows hid section headings); LP "measured growth" now waits for a full day of data instead of showing +0.000%.
  - Cross-chain monitor now shows gas per swap (publicnode Ethereum/Base RPCs, CORS works) and an estimated "max profit" per pool. Live: Ethereum USDT ≈$3.04, Ethereum WETH ≈$1.72, Solana ≈$1.41; gas ≈$0.01 on Ethereum, <$0.01 on Base/Solana. Gas isn't the blocker; the bridge is.
  - Research PR #1 updated with expected values and a value-per-effort ranking: VHP buy windows > LP fees > cross-chain inventory arb (a few $ per divergence) > loops (<$1) > 1% pool contract.
- 2026-11-26 07:31 ET (morning wrap-up): page healthy. VHP pool quiet all night (price 0.99749, edge +0.001%, reserves unchanged since ~02:30). No listed-token loops all night; unlisted best stayed ~+8.7 KOIN (USDS). Cross-chain gaps steady 3.1-3.75% after fees (worth ~$6 combined). Alert schedule: still 0 scheduled runs; needs the user's one-line edit.
- 2026-11-27 (evening): the alert schedule is firing now (runs 11-26 17:51, 11-27 01:10, 09:39, 19:11 UTC — irregular, GitHub delays). Alert #2 opened: VHP edge +14.99% vs burning (still ~14% at 00:45 UTC 11-28).
  - Bot (bot/) pushed. 4-minute paper smoke run on Actions: bought 900 KOIN -> 1031.6 VHP (+131.6 VHP vs burning) on the first tick, swept to the producer, then correctly held the 100 KOIN reserve. Fixed: "top up" log spam (now every 10 min), errors rate-limited, summary written on stop, paper `autoRefill` so a 2-day test counts every window (each refill = a top-up email in real life).
  - 2-day paper test started 00:58 UTC 11-28 (8 runs x 340 min, results on the `paper-results` branch).
  - Pool contract (contracts/pool) committed: owner-only create_pool, fee fixed 1-300 bps, owner share 10% of fee, rounding up, 1000 locked shares, reentrancy lock. 10 unit tests pass on the mock VM. CI (.github/workflows/ci.yml) runs bot + contract tests on every push.
    - Test setup gotchas: as-pect 8 calls `instantiate` (not `imports`) in the config; grow memory 512 pages up front or mock-vm reads stale memory ("invalid wire type"); mock-vm 1.3.0 loses recorded call arguments (rollback), so tests count consumed call results instead; a failed call inside `toThrow` leaves the reentrancy lock set in the mock VM, so put expected failures last in a test.
  - Alerts: bot top-up email added (`bot-topup` label), active once the repo variable BOT_ADDRESS is set.
- 2026-11-27 22:30 ET: Foundation testnet (testnet.koinosfoundation.org) is stalled at block 10,307,422 since 11-23 09:10 UTC; the user's faucet tKOIN never landed. Testnet operator key: 1DkABBWYJEHTZogJuu2FjyM9JbkAkcFQqh (backup sent to user).
  - Instead: CI job `local-chain` runs a private Koinos chain (@roamin/local-koinos in Docker) and does the full pool flow: 25/25 checks pass (5 planned pools, liquidity, 3%/1% swaps, exact quotes, 10% owner share, claims, guards, books balance). Fixes needed for local-koinos: JSONRPC_TAG typo, RabbitMQ pinned to 3.13, wait 'byBlock', local KOIN has no approve.
  - Alerts: email when a VHP buy wants more KOIN than the bot can spend (bot-topup label, 2h cooldown). Bot refill target 30,000 KOIN, low alert < 10,000.
- 2026-11-27 23:30 ET: built the 5 must-haves. Pools page live at pools.html (deploy = set `contract` in js/pools-config.js). CI now also drives pools.html on the local chain with a stand-in Kondor: 11/11 page checks (connect, swap, add/remove liquidity, owner panel, claim, create pool). Bot: verifyRpc multi-node check (user chose this instead of a spending cap), STOP file, 8 AM ET daily summary + shortfall/low emails via repository_dispatch -> "Bot notifications" workflow, loops through own pools (mixed venues, one atomic tx). 12 bot tests.
  - jsdom file:// has no localStorage: page test watches toasts.
- 2026-11-28 08:00 UTC check-in: paper run 1 (01:24-07:04 UTC) bought 20,443 KOIN -> 21,921 VHP (+1,478 vs burning, edge 15.0%). Its 2nd/3rd buys were a paper bug: when anyone traded the real pool, the shadow book reset and forgot our pretend trade, so it re-bought the same edge. Fixed (shadow now carries other traders' changes on top), test added, paper chain restarted (6 more runs). CI green; alerts running.
- 2026-11-28 ~13:00 ET: Bot Guard proven on the local chain (CI step "Bot Guard attack test", 12/12). A scam token in the route tried 3 thefts inside the victim's own signed trade. WITHOUT the guard it took all 5,000 KOIN and 40 tokens from a plain account. WITH the guard (koinosbox SmartWalletAllowance on the bot address + one-shot allowance per spend, no approve) all 3 failed, the trade still filled, only the 10 tokens approved left. install-guard.bat (pinned sha256 ff6e6e15…). Live bot refuses unlisted tokens unless the guard is on.
  - To verify on mainnet with a tiny trade: KoinDX router's KOIN transfer goes through the guard allowance (caller = router).
  - Fees: all claimed fees reinvested; contract add_liquidity has shares_to so shares go to the user's wallet (removable from pools page). KOIN pools matched with bot KOIN up to 2,000/week.
  - Paper bot now checks every 5 min (public node courtesy) until it runs on the user's PC.
- 2026-11-28 16:55 UTC check-in 2: daily summary posted (issue #3; dedupe works across paper restarts), heartbeats reach bot-status (dashboard live), alerts green, CI green incl. guard attack test. Paper runs now save results even when cancelled.
- 2026-11-28 12:30 ET (user rules): producer address only ever receives VHP. KOIN is never sold except into VHP above the burn rate (loops start and end in KOIN). Only EARNED KOIN (claimed KOIN fees + loop profits, tracked in bot/data/earned.json) goes into pools, no weekly cap. Bot-created LP shares go to fees.liquidityWallet (user's separate wallet) or stay with the bot. Other LPs always own their own shares.
- 2026-11-28 18:15 ET status: real VHP gap stayed ~14-15% all day (00:41 -> 16:25 UTC), nobody took it; best size ~19-20k KOIN for +1,330-1,478 VHP vs burning. Paper restarts had recounted it (fixed: state carries across runs). Loops today: 3, +13.4 KOIN, all via unlisted tokens (USDS, DRUGS, 67, MOON) = needs Bot Guard live. Other start tokens (vUSDT/vUSDC/vETH) add no loops today: every profitable cycle passes through KOIN. Errors 0 since failover.
- 2026-11-28 19:05 ET decisions: owner/admin wallet pays mana for pool creation; the contract key only pays deploy + initialize (contracts/pool/deploy.js), then goes to the USB stick. Sunday night: bot trades small after tests pass; filled to 30,000 KOIN after the user checks the first live trades Monday. Loops: KOIN first, UP second. UP liquidity planner in the Monday email.
- 2026-11-29 00:55 UTC check-in 3: paper chain alive (run 22:05 UTC), 0 errors, heartbeat fine (backup node koinosblocks), alerts green, CI green (29 + 12 + 12). Wrote the Sunday-night setup guide (bot/README.md). Next paper run (~03:45 UTC) is the first with carried state.
- 2026-11-29 08:57 UTC check-in 4: 22:05 run used pre-carry code (no paper-state.json saved), so the 03:45 run re-counted the VHP gap once more; it will save state at ~09:25 and the next run carries it. Market very quiet: the same 3 loops (+13.4 KOIN) and the ~14% VHP gap were still there unchanged. 0 errors, alerts/CI green.
- 2026-11-29 16:30 UTC check-in 5: carry-over confirmed (15:05 run loaded state, no re-buy; totals steady at 1 buy / 3 loops). 11/29 daily summary posted 13:01 UTC (still counted the 09:25 re-buy, expected). No UP-only loops. 0 errors.
- 2026-11-29 20:30 UTC: bot running on the user's PC (paper) via local node 127.0.0.1:8080, verify 8100; GitHub token works (heartbeat posted). Cloud paper chain stopped (one status source). Bot address 17sSArs9dkLDbDjt9Vj3vjKz3Uw3o7pvQJ; owner/admin 1AWBxG97KSXZmeYKRTX8LnCRY9g3R8wjSU; liquidity 18FJuoSUyrEXjWjmYzTcfd4ANPwY2vrxjR. The first token was pasted in chat; user replaced it.
- 2026-11-29 20:42 UTC FIRST LIVE TRADE: loop KOIN>vUSDC>USDS>KOIN +6.51 KOIN through KoinDX router with the Bot Guard on (tx 0x1220691c…1310, 2 ops: guard allowance + swap). Bot balance 506.51 KOIN. Next loop hit 'insufficient rc' (5 KOIN rc_limit too low for a 4-hop guarded loop) -> limit raised to 50 KOIN.
- 2026-11-29 20:47 UTC: 3 live loops done, bot at 510.93 KOIN (+10.93). User asked: buy VHP down to no profit. minEdgePct 0.1 (best size already ends at the burn rate), minGainVhp 0.5 to skip dust, shortfall email only if +10 VHP or more.
- 2026-11-29 20:52 UTC: user lowered all thresholds to 0.005 (VHP edge %, VHP gain, loop profit KOIN); loop candidate filter 1.0001. Raise them again if mana drains.
- 2026-11-29 20:53 UTC: first live VHP buy 410.93 KOIN -> 412.12 VHP (+1.19). Sweep failed (mempool 'insufficient pending account resources': buy reserved 50 KOIN rc_limit, only ~38 mana left). VHP stayed in bot because sweep only ran after a buy. Fixes: rc_limit <= half of current mana; sweep every block; a chain error no longer moves the bot off the local node, and it drifts back to the local node when healthy.
- 2026-11-29 21:05 UTC: VHP sweep confirmed (bot VHP 0, nonce 6). Review fix: VHP buys keep 200 KOIN of mana for loops unless edge >= 3% (moving KOIN costs equal mana, ~5-day refill).
