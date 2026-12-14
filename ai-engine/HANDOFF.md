# Handoff — A Few Pools (2026-12-14)

Takeover note. The short session note is still `STATUS.md` at the repo root. This file is the long version. Refresh the bullets. Do not delete the background.

## Current state
- **Site:** https://afewpools.com is live from `main` (GitHub Pages). A 2026-12-13 review of the loaded home page saw 13 open pools, a small 24-hour volume, and a KOIN price. After JavaScript runs, the old "Opening soon" banner is hidden, because `js/pools-config.js` names a pool contract and `js/pools.js` hides the banner when that name is set (`notDeployed.hidden = !!CONTRACT` on DOMContentLoaded).
- **The bug that is still there:** `index.html` contains the sentence "Opening soon. The pool contract isn't deployed yet..." in the raw HTML (`id="notDeployed"`). The tag is `hidden`, but crawlers and some link previews read the HTML and do not run JavaScript. The button text "Opening soon" in `js/pools.js` only shows when the contract name is empty. The same words in `js/eth-swap.js` only show when the Ethereum fee address is empty. Both names are set, so those buttons should not say it after the scripts run. The Spanish file `js/i18n-es.js` still has the phrase, because the English string is still in the page.
- **Bot:** Runs on Carl's PC only. This clone has no `bot/bot.key` and no `bot/config.json`. Do not create them. The bot trades only when Carl has set live mode on his machine. Merging bot code does not change the running bot. He updates it with `update-bot.bat`, which this chat must not run.
- **Contracts on the site config:** the pool, baskets, votes, share-lock and Koinos escrow entries are filled in. The offer-board entry is empty. Cross-chain mainnet is off (`crossChain.mainnet` is false and `deployments` is empty). Base escrow has an entry; other EVM chains do not. Do not copy those ids into new docs. Read `js/pools-config.js` when you need them.
- **Branch of this note:** `ai-engine-setup`. Future work uses `claude/*`.
- **Last check in this takeover:** `npm run check:quick` PASS on 2026-12-14 (1048 site tests, 0 fail). Bot tests were not run (no `bot/node_modules` in this clone, and quick mode skips them). No bot code changed. Do not trust the 2026-12-02 PASS in the old STATUS text.

## How to run it (safe)
From PowerShell in the repo folder. Node 20 or newer.

~~~powershell
npm run check:quick
~~~

Full check, after one `npm install` inside `bot` (unit tests only, no network trades):

~~~powershell
cd bot
npm install
npm test
cd ..
npm run check
~~~

Preview the site locally with any static file server, or open `index.html`. Do not connect a wallet. Do not use a live RPC write. Reading the public site in a browser is fine.

Merge gate, only from a clean checkout of `main`, after you have read the pull request (it runs that pull request's tests):

~~~powershell
git checkout main
git pull
node scripts/pr-check.mjs --pr <number>
~~~

`--chain` adds the Docker local-chain tests. Skip it unless Docker is installed and Carl asked. It still must not touch mainnet.

## Where things are
| Path | Role |
|---|---|
| `index.html`, `js/pools.js`, `js/swap.js` | Home page: pools, liquidity, swap |
| `js/loopcore.js` | Shared loop math. The bot loads this file. Treat it as bot code |
| `js/pools-config.js` | Which contracts and fee wallets the site uses. RED. Do not reprint the ids |
| `bot/src/bot.js` | Bot decisions: loops, VHP, batching, ledger |
| `bot/src/chain.js` | Node calls, send queue, timeouts |
| `bot/README.md` | Carl's Windows setup for the bot. Read it. Do not follow the "fund the bot" steps from an AI session |
| `contracts/` | Pool, baskets, votes, share-lock, offers, plus test-only evil/freeze tokens |
| `scripts/pr-check.mjs` | The merge gate. GitHub Actions are off |
| `scripts/check.mjs` | `npm run check` |
| `workers/alerts/` | Email alerts and the signed remote pause. Secrets stay in Cloudflare, not in git |
| `tests/site/` | Site regression tests, no install |
| `bot/test/` | Bot regression tests |
| `STATUS.md`, `TASKS.md`, `LESSONS.md` | Older working notes. The finish plan is `ai-engine/TASKS.md` |

## Known issues (checked in the code on 2026-12-14)
1. **Opening soon in the HTML source.** See above. Task AE-01.
2. **Nonce hole, still open.** `bot/src/chain.js` gives a submit 60 seconds. If that call times out, it does **not** send again (`not sent again: it may still go through`). `bot/src/bot.js` `loopTrade` treats a timeout as a transport error and throws. `tick` logs the error and does **not** call `loopBook`, so the ledger row is never written. The signed id never leaves `_send` when submit throws, so the caller cannot look the transaction up. A later send can hit "invalid account nonce", and that path only logs "loop waits a block" and returns, still with no ledger row. The idea in root `TASKS.md` (2026-12-05) matches the code. AB-084 added the "do not retry a timed-out submit" warning. It did not add "look up the id and record the loop". Task AE-04.
3. **Batching is KOIN-only.** `batchExtras` in `bot/src/bot.js` returns nothing unless the best loop starts with `koin`, and it skips extras that do not start with `koin`. Loops in one batch must not share a pool. It runs only in every-block mode (`fastLoops`: first RPC is localhost, or `loops.everyBlock` is true), and `loops.batchMax` defaults to 4 (the example config does not set it). Mixed start tokens are not batched. Task AE-05.
4. **Latency is "every block", not "the moment a pool moves".** Example config: `pollMs` 3000, `loops.scanEverySec` 60. In fast mode the bot keeps about `watchLoops` (60) near-miss candidates (`nearEdge` 0.995, so slightly unprofitable loops stay on the list) and re-prices those every block. A brand-new path can wait for the next full scan. Task AE-06.
5. **No swap-event listener.** Pool-created and upgrade watches poll history (`bot/src/pool-discovery.js`, `bot/src/chain.js`). `noteMoves` only compares reserves the bot already read, so it can say "quiet market". Nothing subscribes to a swap event to wake the loop finder. Task AE-07.
6. **No sudden-mispricing detector.** `js/loopcore.js` `findLoops` keeps a loop when the rough rate clears `minEdge`. The bot passes `nearEdge` in fast mode and `minCandidateEdge` otherwise. There is no "this pool just jumped" check against recent reserves. Task AE-08.
7. **Stale notes.** `STATUS.md` before this takeover still said to merge pull requests 57, 58 and 60. Those are old. `NOTES.md` still says the votes contract is not uploaded; the config file now names one. `README.md` used to describe GitLab CI and a GitHub workflow; both are gone. Trust the code. The README tests section was corrected in this takeover. NOTES.md was not rewritten (task AE-02).
8. **Offer board and cross-chain swap are not fully on.** Empty offers id. Cross-chain mainnet flag false. Do not upload them from a chat.
9. **Kit watch will not refresh.** Issue #50 (label `kit-watch`, author `github-actions[bot]`, body only) said all green on 2026-12-08, including 861 site tests. The workflow file was removed with the other GitHub Actions (AB-083). Treat that report as history.

## Open pull requests (2026-12-14, open, not merged)
| PR | What | What to do |
|---|---|---|
| [#297](https://github.com/bawcejawn/A-Few-Pools/pull/297) | Pool v5 and Baskets v3 contract fixes. Not a draft. Branch `claude/step3-contracts` | RED. Read-only review first. Do not merge until `pr-check` passes and Carl says so. Do not deploy |
| [#285](https://github.com/bawcejawn/A-Few-Pools/pull/285) | Check what the wallet signed before Pools and VHP pages send. Branch `claude/ab073-check-signed-before-send` | RED. Same rule |
| [#288](https://github.com/bawcejawn/A-Few-Pools/pull/288) | Draft. Terms, baskets, locks, escrow. Branch `claude/ab054-terms-baskets-sharelock-escrow` | Carl reads the legal text. Not an AI merge |
| [#226](https://github.com/bawcejawn/A-Few-Pools/pull/226) | Draft. Launch terms. Branch `claude/launch-terms-draft` | Same |
| [#159](https://github.com/bawcejawn/A-Few-Pools/pull/159) | Spanish review link shows the whole site except the Terms text. Branch `claude/project-thread-9rnfnb` | YELLOW. Small, but check it still applies |

Root task T2.1 still names draft PR #19. That number is not in the open list. Do not review #19 until someone confirms it still exists. Review #297 instead.

## Remote branches to leave alone
`bot-control`, `bot-status`, `stats`, `holders-state`. They are in live use. Other remote `claude/*` branches belong to the open pull requests above. Do not delete any branch.

## Lessons waiting
- L-003 in `LESSONS.md`: test bot rules together. PROPOSED. Not in force.
- L-004 in `LESSONS.md`: do not replace `.claude/settings.json` with a shorter kit. PROPOSED. Not in force.
- L-001 and L-002 are already approved. Do not reword them.

## Next step
AE-01, Cursor, the Opening soon HTML fix. Paste chat 1 from `ai-engine/NEXT-CHATS.md`.
