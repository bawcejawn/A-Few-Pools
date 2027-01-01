# TASKS.md - roadmap for A Few Pools (tick with [x]; one task per loop)
Lane tags say which chat/lane should do it: [COORD] coordinator, [SEC] security review, [BOT], [SITE], [CONTRACT], [OPS], [RETRO], [CARL] = only Carl can do it (Claude gives click-by-click steps).
"Now" = work these first, top to bottom. Evidence for each task is in REPO_ASSESSMENT.md.

## Now
- [x] T0.1 [COORD] Fresh clone has no `bot.key`; run `npm run check`; write the baseline (pass/fail, counts) into STATUS.md.
- [x] T0.2 [CARL] Push branch `harness/v2` and open the pull request (Claude gives the click-path); merge after CI is green.
- [x] T1.1 [CARL] GitHub: turn on secret scanning + push protection (Settings > Code security). Free for public repos.
- [x] T1.2 [CARL] GitHub: protect `main` (Settings > Rules > Rulesets): require a pull request and passing checks `bot`, `site`, `eth-swap`, `pool-contract`, `local-chain`. 0 approvals needed (solo owner).
- [x] T1.3 [COORD] Make NOTES.md honest: archive the 27 KB log to `docs/notes-archive-2026-11.md`, keep Goals/Rules/Facts + a "current state" paragraph; fix stale statements (Ethereum tab, README trust-assumption wording once PR #19 status is known).
- [x] T1.4 [CARL] Turn on the free weekly wake-up: nothing to do once `kit-watch.yml` is merged except run it once by hand (Actions > Kit watch > Run workflow).


## Next
- [ ] T2.1 [SEC] Read-only review of draft PR #19 (pool v2: AB-005 contract-key lockout, 48 h announced upgrades, pause). Output `docs/reviews/pool-v2-review.md` + a numbered "what Carl must do" runbook for Harbinger testnet then mainnet. Claude never uploads anything.
- [x] T2.2 [SEC] (PR #57) Review the 13 bot PRs #36-#48 (all merged within 5 hours on 2026-12-01) for missing regression tests and rule conflicts (loops-first vs float vs mana hold). Add missing tests.
- [x] T2.3 [BOT] (PR #55) Investigate open alert #30 (cross-chain gap 17.28%): the notes archive (`docs/notes-archive-2026-11.md`, 2026-11-30) says the v4 vKOIN/USDT pool is one-sided, so its price is not sellable. Does `scripts/check-alerts.mjs` use quoter-sellable prices? Propose fix + test.
- [x] T2.4 [OPS] (Carl chose 2026-12-02: the live bot sends the VHP alert; rate-limited, GitHub workflows unchanged) Alert cadence: the "every 10 minutes" workflow actually fires every ~6-8 h. Write 3 free options (e.g. let the always-on bot raise alerts; `/loop`; accept it) with trade-offs. Carl decides; build nothing yet.
- [ ] T2.5 [OPS] Branch triage: list every remote branch (bawcejawn-patch-1, feat/phone-app [PR #20 merged], research/scaling [PR #1 closed], step3/pool-v2 [draft PR #19], paper-results, ...; bot-control, bot-status, stats and holders-state are in live use) with last commit date, merged or not, and keep/merge/delete advice. Delete nothing without Carl.

## Later
- [ ] T3.1 [COORD] Add a zero-dependency JavaScript syntax check (`node --check`) for `js/`, `bot/src`, `scripts` to `scripts/check.mjs`.
- [ ] T3.2 [SITE] Map pure money-math functions in `js/` (swap min-out, fee, approval amounts, loop math) that have no unit test; write tests for the top 5 by risk.
- [ ] T3.3 [BOT] Plan only: split `bot/src/bot.js` (1,113 lines) into modules with no behaviour change. Carl approves the plan before any code moves.
- [ ] T3.4 [SITE] Same plan idea for `js/pools.js` (940 lines).
- [ ] T3.5 [OPS] Optional free Dependabot (`docs/optional/dependabot.yml`): weekly PRs for npm and pinned Actions. Carl decides.
- [ ] (idea, 2026-12-31) [SITE] `scripts/check-alerts.mjs` still words a vKOIN price gap as an opportunity. It runs nowhere today (Actions are off); reword or drop that check before it is ever turned back on, while the Vortex bridge is paused.
- [ ] T4.x [COORD] Product backlog from NOTES.md goals: ask Carl to rank (more KOIN/VHP edge, USDC/ETH/BTC via Vortex, a ~1% fee pool, KoinosScan listing, phone wallet polish, next bot step). Create tasks from his ranking.

## Features (Carl's picks 2026-12-03; plan in the ideas doc, Phase 1 = page-only quick wins)
- [x] F50 [SITE] Buy buttons on Explorer, Holders and Tokens.
- [x] F29 [SITE] Safety card for unknown tokens.
- [x] F24 [SITE] Guided first swap. (PR #103)
- [x] F28 [SITE] Learn pages (KOIN, VHP, pools, mana). (PR #103)
- [x] F9 [SITE] "Max size under 1% impact" line in the swap box (small version). (PR #104)
- [x] F34 [SITE] Weekly market note page (existing data, no new GitHub runs). Reworked 2026-12-03 to cover all of Koinos (Carl).
- [x] F7 [SITE, RED] Rebalance engine + page (PRs #108, #109, #111, #114-#116).
- [x] F13 [SITE] Remove liquidity into one token (zap out, PR #121).
- [x] F8 [SITE] Sweep dust (PR #118; review tidy PR #137).
- [x] F2 [SITE] Swap box other sites can embed (PR #142).
- [x] F27 [SITE] Spanish phase 1 (PR #145). Carl 2026-12-04: keep it quiet until a native speaker reviews it.
- [x] F29b [SITE] Block copycat and known-scam tokens (PR #143).
- [x] F29c [SITE] Swap box routes through tokens that run UP's exact code (PR #148).
- [ ] Roadmap page in the More menu and the phone app (Carl 2026-12-04; PR #161).
- Still open: F6 pay-me links, F3 Base tab (maybe; check depth first).

## Ideas (anything noticed mid-task goes here; not yet approved work)
- Offer board (js/p2p-board.js sendBoardAction): read the board contract's code again after the wallet signed, right before sending, as the escrow page does (AB-262).
- Going live with the new escrow (contracts/escrow): after the upload one pull request adds its address to js/code-pin.js ADDRESSES and POOLS_CONFIG.escrowUpgradeable, and updates Terms section 6D with a new version.
- Bot: a loop transaction that lands late (booked by settlePending/onLate) books its planned profit with no KOIN balance check, so it may show more than it made (2026-12-31, noticed on the booked-profit fix).
- DONE 2027-01-01 (PR 436): Bot: a loop transaction that lands late (booked by settlePending/onLate) books its planned profit with no KOIN balance check, so it may show more than it made (2026-12-31, noticed on the booked-profit fix).
- [ ] (2026-12-30, needs Carl's OK) Add js/koindx-pools.js to the RED list (CLAUDE.md, .claude/settings.json, scripts/check.mjs): it names the KoinDX pools the swap page may use while KoinDX's server is down.
- [SITE] The swap review window says the aggregator fee is "Waived because this route uses an A Few Pools pool" on every swap with no fee, also when none is used (two tokens outside FEE_TOKENS, or a dust amount). The swap box now says "None on this swap"; doSwap in js/swap.js should use the same touchesOwn(r) test (found 2026-12-30).
- Swap lock upload day: after the follow-up audit clears build 5da982e1 and Carl says so in chat, a pull request of its own sets `SWAPLOCK_CLEARED = true` in js/prepared-upload.js (and its test); afterwards list the address in js/pools-config.js, which hides the card again.
- (AB-109 follow-up) When an EVM escrow address is added to ESCROW_DEPLOYMENTS, also record its deploy transaction hash and have the pin step run checkEvmEscrowCreation against the bytecode pinned in ESCROW_CREATION (an escrow deployed outside escrow.html is checked today only by runtime + fee wallet).
- [ ] AB-103 follow-up: the VHP buy (vhpBuy) swaps through the KoinDX router and the KOIN/VHP pair without a code pin check; loops, claims, reinvest and fee conversion have one. Add it (router + VHP_PAIR as pinned contracts).
- (From the 2026-12-14 Cursor kit, checked against the code then) [SITE] `index.html` still ships a hidden "Opening soon ... isn't deployed yet" banner (`id="notDeployed"`); JavaScript hides it, but link previews and search snippets may not run JavaScript. Replace it with a line that is true with JavaScript off, and add a test that fails if the sentence comes back.
- (Cursor kit) [COORD] NOTES.md "current state" lags the code (e.g. votes contract, the old bot email path). Make it match without adding addresses.
- (Cursor kit) [SITE] First screen: swap box above the pools table on desktop; a short welcome link instead of the tall "New to Koinos?" box at 390 px.
- (Cursor kit) [SITE] Point at income that already exists (the embeddable swap box, sponsored baskets) with plain notes. No checkout, no new fee address, no promised profit.
- (Cursor kit) [SITE] "Get money onto Koinos": link-out steps only (licensed ramp, then the bridge, then a swap here), saying A Few Pools never holds dollars. Affiliate wording needs a lawyer first.
- [OPS] `tests/site/pocket-signer.test.js` pins the vendored Pocket Signer header naming the old GitLab Koinos Tools address; refresh it with the next Pocket Signer re-pin (vendor files are hash-pinned, so not on their own).
- Escrow and cross-chain pages: offer Pocket Signer too, and clear the 'pocket' wallet marker when Kondor connects there (today they sign with Kondor only).
- [x] W9a (RED, bot) A send that times out but lands is looked up by id and booked once (bot/test/send-timeout-ledger.test.js). Was found 2026-12-05.
- (AB-045 review, 2026-12-05) Only middle tokens are code-pinned. The pay and receive tokens' own code also runs in the signed swap (approve, transfer); a listed third-party token's creator could replace it the same way. Consider pinning those too (RED, js/swap.js). Terms text for the same-block risk goes into Terms v1.8 (AB-054).
- Swap box KOIN Max keeps a flat 5 KOIN for mana; a split swap uses ~8. Keep swapMana(r) instead (RED, js/swap.js). Also a test that segN in js/swap.js matches segments().length.
- (agg-fee-dust review 2026-12-04) js/route.js (Best route page, display only) still assumes the Koinos aggregator fee is paid in the token sold; fine while its Koinos tokens are all among the six fee tokens. Update if other tokens are added there (YELLOW).
- [ ] js/wallet.js:25 clamp the stored kc-settings slippage to a sane range (RED; noticed in the contract-viewer review 2026-12-04).
- (max-exact review) js/pools.js first-deposit fill `fix = (x, d) => x.toFixed(d).replace(/\.?0+$/, '')` turns "100" into "1" when d = 0 and uses exponents past 1e21. All pool tokens have 8 decimals today, so no live effect. Use exact raw math (YELLOW).
- (Baskets page review, 2026-12-04) js/baskets.js builds transactions (sponsor approve, save, owner approve/refuse) but is not on the CLAUDE.md RED list, and the scripts/check.mjs high-risk pattern misses it (and js/loopcore.js, js/swap.js, js/pools.js). Carl to decide: add them to the RED list and the check pattern. Also terms.html (RED) still loads css/app.css, js/site-nav.js and js/app.js at old ?v= stamps, so the owner-only menu link may show late there.
- lockout-test on mainnet (3 Dec 2026): the pool-paid test transaction was refused with "insufficient rc" (the node's mana check, before the authority check), so the behaviour check proved nothing there; find a mainnet-valid way (e.g. an rc_limit/mana read the node accepts) so it reaches the authority check. Also: rpc-failover should treat a node's "rpc failed, context deadline exceeded" JSON error as a node failure for reads.
- [x] (done 2026-12-04, js/chart-history.js) (site speed, 2026-12-03) Older than today but the biggest remaining load: the home-page chart re-reads our pool's last 500 history entries (~600 KB compressed, plus transaction/block lookups) every minute (js/pools-insights.js, 60 s cache). Same keep-and-read-only-new approach as js/bottrades.js would cut it. Also the KOIN price now reads 3 KoinDX pairs + 5 of our pools every 20 s (8 small calls; pair tokens are read once): fine, but could be cached for a minute or reuse loadPools' reserves.
- [x] (2026-12-10, Carl OK, PR #276) bot priceBook()/pegEquiv() now read pool reserves on KoinDX + our pools (bot/src/fairprice.js: weighted median, $100 floor, outlier drop); loops still use every pool. Left over: js/pools.js MARKET below.
- (KOIN price median, 2026-12-04, RED, needs Carl's OK) The bot does not use the site's KOIN price, but bot/src/bot.js priceBook()/pegEquiv() take USD values from KoinDX's API (reserveUSD of each token's deepest KoinDX pair). Since the KoinDX KOIN/vUSDT drain, check whether those values are still sound for the vUSDT/vUSDC peg check, the fee-claim threshold and loops.minPoolUsd, and if not, feed them from the same multi-pool median (js/koinprice.js). Also js/pools.js MARKET (first-deposit start price) uses the same KoinDX numbers, and bot/src/rescue.js keeps the old pool id only as a "not a wallet" address (fine).
- pools.js loadCache: re-clean cached extra-token symbols from browser storage before they reach the page (reviewer note on AB-039; no current exploit).
- [x] (T1.3, RED) Stale dated NOTES.md pointers in CLAUDE.md and kit-watch.yml, and the outdated "Ethereum tab hidden" line: fixed on branch claude/fix-stale-notes-pointers (PR for Carl to merge); tests/site/doc-pointers.test.js now blocks dated pointers (L-001).

- (T2.2 review) With `vhp.enabled: false`, mana is still held for VHP buys that can never happen (vhpManaReserve ignores vhp.enabled), which pauses fee claims and fee conversion for nothing. Small bot fix + test (RED).
- (T2.2 review) Trade-off to watch: the VHP mana hold follows the current VHP gap (PR #57). If the gap jumps past 15% right after loops used that mana, the big buy is capped by mana for a few days.
- (bot version review) If `npm ci` fails during update-bot.bat, the new files are copied but installed.json still names the old commit, so bot.html could show the old commit. Small update.js fix (RED).
- (T2.3 review) js/eth-swap.js quoteLeg tries two v4 quoters and throws only the last error, so a timeout on one plus a refusal on the other reads as "can't trade" in the cross-chain alert. Small RED fix.
- (T2.3 review) Base/Solana cross-chain pools pass the "traded in 24 h" check on one tiny trade; a volume floor would be tighter.
- (AB-019/020 review) A crash between booking a KOIN aggregator fee and saving the history position can book that fee twice (old behaviour). Save the position and the booking together (RED).
- (AB-019/020 review) If the KoinDX token list can't be read when the bot first starts, fees in listed tokens on that history page are skipped for good and waiting listed tokens are dropped as untrusted. Skip the scan when the list is unavailable (RED).
- [x] (license review, done: PR for Carl) terms.html line 81 says "The Site is free, open software", which clashes with the all-rights-reserved LICENSE. Reword to "free-to-use software" (RED, needs Carl's OK).

## Done
- [x] 2026-12-16 Your activity (Pools page): filter by type, sort, short list + Show all, Hide list (Carl asked). One shared piece js/activity-list.js; phone layout too.
- [x] 2026-12-06 Escrow swap + Cross-chain swap pages with 0.3% fee and the 1 vUSDT offer board (docs/p2p-swaps.md). Waiting on Carl: merge, uploads, then a config PR + Terms section.
- [x] [BOT] (Carl asked 2026-12-03) Emergency rescue: `bot/rescue-bot.bat <new address>` moves every token out of the bot address (KOIN as far as mana allows, `--watch` keeps going). Unit tests + local-chain check in integration/guard.js.
