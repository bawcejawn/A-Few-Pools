# Tasks — finish A Few Pools

Tick with `[x]` only when the "done when" line is true. One task per chat unless Carl says keep going.

Effort: **S** a focused change in a few files. **M** several files or a careful bot change with tests. **L** a new path through the bot or a contract, still no mainnet deploy.

Dependencies are "do not start until". Carl's "go" is a dependency on every RED row.

## Do these first

### AE-01 — Stop the page saying "Opening soon" before it loads
- Effort: **S**. Zone: YELLOW (`index.html`, and `js/i18n-es.js` if the English string changes). Do not edit `js/pools-config.js`.
- Depends on: nothing.
- Why: `index.html` still contains "Opening soon. The pool contract isn't deployed yet..." (`id="notDeployed"`). JavaScript hides it after load. Search engines and link previews often do not run JavaScript. The meta description and social tags are already fine. They do not say "opening soon".
- Verified: `js/pools.js` sets `notDeployed.hidden = !!CONTRACT` on DOMContentLoaded. The swap button says "Opening soon" only when `CONTRACT` is empty (`js/pools.js` around the go-button). `js/eth-swap.js` says it only when `ethFeeTo` is empty. Both are set, so the live buttons are not the bug. The raw HTML is.
- Done when: the HTML source of `index.html` no longer contains "isn't deployed yet" or a pre-JS "Opening soon" banner. A site test fails if that sentence comes back. `tests/site/i18n.test.js` passes if you change an English string that Spanish tracks. `npm run check:quick` passes. You did not connect a wallet.
- How: replace the banner with nothing, or with one honest line that is true with JavaScript off ("This page needs JavaScript to load the pools"). Keep the element id if scripts still toggle it, or update the one line in `js/pools.js` that sets `hidden` and add that file to the RED list if you touch it. Prefer not touching `js/pools.js`. Bump `?v=` only if a `js/` file changes.

### AE-02 — Make NOTES.md match the code
- Effort: **S**. Zone: GREEN.
- Depends on: nothing. Can sit beside AE-01.
- Why: the "Current state" section still says the votes contract is not uploaded. The config file now names one. It also still describes an older bot-email path. Facts that are wrong send the next chat to the wrong job.
- Done when: the current-state section matches the code and does not add any wallet address or contract id. `npm run check:quick` passes. You did not rewrite the Goals or the approved rules.

### AE-03 — Read-only review of the open contract and signing pull requests
- Effort: **M**. Zone: read-only. The pull requests themselves are RED. This task writes a review note, not a merge.
- Depends on: nothing. Do it before Carl merges #297 or #285.
- Why: [#297](https://github.com/bawcejawn/A-Few-Pools/pull/297) is pool v5 and baskets v3 fixes, not a draft. [#285](https://github.com/bawcejawn/A-Few-Pools/pull/285) checks the signed transaction before send. [#288](https://github.com/bawcejawn/A-Few-Pools/pull/288) and [#226](https://github.com/bawcejawn/A-Few-Pools/pull/226) are drafts that need Carl's legal read, not an AI rewrite.
- Done when: a note in `docs/reviews/` (create the folder) says, in plain words, what each of #297 and #285 changes, whether a test would fail without the change, and any way it could move funds. No code pushed onto those branches unless Carl asks. No deploy. Root task T2.1 named PR #19, which is not open. Say that in the note and review #297 instead.
- After the note: Carl runs, from a clean `main`, `node scripts/pr-check.mjs --pr 297` and the same for 285. Merge only if the head is still the commit the result names.

## Bot, after Carl says go (do not run it live)

These five were checked against the code on 2026-12-14. They are real gaps, not guesses. Every one is RED (`bot/**`, and `js/loopcore.js` if the math changes). Write the test first in `bot/test/`. Paper mode only.

### AE-04 — Record a loop when the send times out but the transaction lands
- Effort: **M**. Depends on: Carl says go. Do this before AE-05, AE-06 and AE-07. A faster bot hits this hole more often.
- Verified: `bot/src/chain.js` will not resend `chain.submit_transaction` after a timeout, and the error says to check the transaction first. `loopTrade` rethrows transport errors (the word "timeout" matches). `tick` counts an error and does not call `loopBook`. The transaction id is local to `_send` and is not returned when submit throws. A later nonce error only waits a block. It still does not write the ledger. Tests already cover "do not send the timed-out submit again" (`bot/test/upgrade-watch-deadline.test.js`). They do not cover "find it and record it".
- Done when: a bot test shows a submit timeout, a later lookup by id that shows the transaction landed, exactly one ledger row, and no second broadcast. A timeout that did **not** land must not invent a row. `npm test` in `bot/` passes. You did not run the live bot.

### AE-05 — Batch loops that do not all start as KOIN
- Effort: **M**. Depends on: AE-04 merged and Carl has updated the bot, or Carl explicitly says to do the code before the updater run (the hole would still be there).
- Verified: `batchExtras` returns an empty list unless `best.l.start === 'koin'`, and it skips any extra whose start is not `koin`. Shared pools are already excluded. Default `batchMax` is 4. Every-block mode only.
- Done when: a test shows two profitable loops with different start tokens, no shared pool, and enough mana, going out in one transaction, each with its own minimum return. A pair that shares a pool still must not. Existing KOIN-only tests in `bot/test/loop-batch.test.js` still pass. No live run.

### AE-06 — Shorter wait before a new loop is even a candidate
- Effort: **M**. Depends on: AE-04. Talk to Carl before picking the design. Do not build AE-07 in the same pull request.
- Verified: example config polls every 3000 ms and rebuilds the candidate map every 60 s (`scanEverySec`). Fast mode re-prices the saved list (about 60 loops, `watchLoops`) every block, including near misses (`nearEdge` 0.995). A path that was not on that list waits for the next scan.
- Done when: Carl has picked one approach (scan more often, or rebuild the list when `noteMoves` sees a reserve change). A test locks that behaviour. The bot still works if the fast path is off. You did not promise faster than one block. Koinos blocks are about 3 seconds. The poll cannot beat the block time in a useful way.

### AE-07 — Wake the loop check from a pool change, and keep the poll
- Effort: **L**. Depends on: AE-06's design, so there are not two competing wake-ups. Carl says go.
- Verified: there is no subscription to swap events. History polling exists for pool creation and for upgrade alerts. That is not this task. `noteMoves` only timestamps reserves the bot already fetched.
- Done when: a paper-mode test feeds a fake "pool reserves changed" signal and the bot re-prices without waiting out `scanEverySec`. If that signal source errors, the 3-second poll still runs. No new live trading path without the same min-return checks `loopReady` already does.

### AE-08 — Flag a pool that jumps, instead of waiting for the normal scan
- Effort: **M**. Depends on: a fresh reserve read (AE-06 or AE-07). Carl says go.
- Verified: `findLoops` in `js/loopcore.js` keeps loops over a minimum edge. Nothing compares a pool to its own previous reserves and says "this one just moved a lot, look now". `noteMoves` stores the last reserves only to detect "any change" for the quiet-market line.
- Done when: a test shows a reserve jump past a threshold Carl picks is priced on that pass, and a normal small trade is not treated as a sudden gap. The bot still refuses a loop that does not clear the on-chain minimum. No live run by the AI.

## Make the live site easier, and earn without holding money

From the 2026-12-13 site review and the growth note. Prices in those notes are guesses. Do not print them on the site as offers.

### AE-09 — First screen: swap first, shorter welcome
- Effort: **M**. Zone: YELLOW (HTML, CSS, maybe `js/` that is not on the RED list). Depends on: AE-01, so the two edits do not fight.
- Why: on a desktop the pools table is above the swap. On a phone the "New to Koinos?" box can fill the first screen. The phone bar says both Liquidity and Pools.
- Done when: a desktop width shows the swap box without scrolling past the whole pools table, and a 390px width shows a short welcome (a link, not a tall box). You checked both widths in a browser, without connecting a wallet. Spanish keys updated if English strings on a translated page changed. `npm run check:quick` passes.

### AE-10 — Point at money the site can already make
- Effort: **S**. Zone: YELLOW copy. Depends on: AE-09 if it touches the same pages. Otherwise none.
- What: the swap-box page (`swap-box.html`) and the Baskets view. Add a plain "Pro widget" note and put sponsored baskets where a project can see them. Do not charge a card and do not add a checkout. A real price needs Carl's OK and, if it sounds like advice, a lawyer.
- Done when: the note is visible, labelled as optional, and does not promise profit. No new fee address.

### AE-11 — "Get money onto Koinos" as links only
- Effort: **M**. Zone: YELLOW, unless you edit `terms.html` (RED). Depends on: Carl says the wording is OK. A lawyer should see any affiliate sentence before it is merged. Do not block the page on the lawyer if the page has no affiliate fee and says "we never hold your dollars".
- Verified against the growth note: do not build a ramp, do not custody, do not issue a coin. Link to licensed ramps on a large chain and to the bridge the site already points at (Best route already links out for the bridge step).
- Done when: one page or a section on `route.html` lists the steps (dollars to a licensed ramp, then the bridge, then this swap). It says A Few Pools does not hold the dollars. No new wallet connect flow. No seed phrase. Browser check without connecting a wallet.

### AE-12 — Branch triage, delete nothing
- Effort: **S**. Zone: GREEN. Depends on: nothing. This is the old T2.5.
- Done when: a table in this file or in `ai-engine/HANDOFF.md` lists each remote branch, the date of its last commit, whether it has an open pull request, and keep / leave / ask-Carl. You did not delete a branch. You did not touch the four live data branches except to list them as "keep, in use".

## Later

### AE-13 — Syntax check in `npm run check`
- Effort: **S**. Old T3.1. `node --check` on `js/`, `bot/src` and `scripts`. Depends on: nothing, but do not start it while a RED review is open in the same chat.
- Done when: `scripts/check.mjs` fails on a file with a syntax error, and passes on today's tree.

### AE-14 — Tests for the riskiest untested money math on the site
- Effort: **M**. Old T3.2. RED if the functions live in `js/swap.js`, `js/pools.js` or `js/loopcore.js`. Depends on: a list of 5 functions, agreed before the tests, so the chat does not wander.
- Done when: five new tests fail if the math changes, and the production code was not "fixed" to match a wrong test.

### AE-15 — Plan only: split `bot/src/bot.js` and `js/pools.js`
- Effort: **S** for the plan, **L** later for the move. Old T3.3 and T3.4. Depends on: Carl approves the plan. No code moves in the plan pull request.
- Done when: a short plan names the new files and says behaviour does not change. Carl has not been asked to merge a move yet.

### AE-16 — Carl's decisions, not code
- Effort: **S** of his time. Depends on: nothing.
- L-003 and L-004: he replies `APPROVE L-0xx` or `REJECT L-0xx`. New lessons also need his SSH signature in `docs/lessons/` (see `LESSONS.md`). An AI must not sign.
- Drafts #288 and #226: he reads them or says to leave them as drafts.
- Dependabot: `docs/optional/dependabot.yml` stays off until he asks.
- He does not run `update-bot.bat` until a bot pull request is merged and someone gives him the commit and the sha256. An AI does not run it for him.

## Explicitly not tasks
- Deploying or upgrading any contract.
- Running the live bot, or setting `"mode": "live"`.
- Building a custodial fiat ramp or a stablecoin.
- Turning on cross-chain mainnet or the offer board by filling addresses in `js/pools-config.js` from a chat.
- Deleting `bot-control`, `bot-status`, `stats` or `holders-state`.
