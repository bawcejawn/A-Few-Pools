# Next chats — start these in order

Each block is a whole first message. Paste it into a new chat. Do not paste two into the same chat.

## 1. Cursor agent — Opening soon text

Open the A Few Pools repo in Cursor. New agent chat. Paste:

~~~text
Task AE-01 in ai-engine/TASKS.md. Read that item, ai-engine/HANDOFF.md, and index.html around id="notDeployed".

The live site is already up. The raw HTML still says the pool contract is not deployed. JavaScript hides that banner after load. Search engines may not run JavaScript.

Fix only that. Prefer not to edit js/pools.js or js/pools-config.js. If you change an English string that Spanish tracks, update js/i18n-es.js and keep tests/site/i18n.test.js passing. Add a site test that fails if index.html contains "isn't deployed yet" again.

Branch: claude/opening-soon-html. Do not commit on main.
Run npm run check:quick. Open the home page in a browser and confirm you did not connect a wallet. The banner must not say the contract is missing, including with JavaScript disabled if you can check that.

Do not deploy. Do not push main. Open a pull request to main when the check passes. YELLOW unless you had to touch a RED file. List RED files if you did.
~~~

## 2. Claude Code — read the open pull requests, do not merge

Tomorrow, PowerShell in the repo, type `claude`, Shift+Tab until plan mode. Paste:

~~~text
Read-only. Task AE-03 in ai-engine/TASKS.md.

Review these open pull requests and write docs/reviews/open-prs-2026-12-14.md:
- https://github.com/bawcejawn/A-Few-Pools/pull/297 (contracts)
- https://github.com/bawcejawn/A-Few-Pools/pull/285 (check the signed transaction before send)

For each: what it changes, whether a test fails without the change, and any way it could move funds. Plain words. No wallet addresses in the note.

Do not push onto those branches. Do not merge. Do not deploy a contract. Do not run the bot.
Drafts 288 and 226 need Carl's legal read. Say that in one line and do not rewrite the terms.

Root TASKS.md item T2.1 names PR 19. That number is not in the open list. Do not review 19 unless you confirm it still exists. Review 297 instead.

Branch for the review note only: claude/review-open-prs. Open a pull request. Zone: GREEN if you only add the note.
~~~

## 3. Cursor agent — nonce timeout, test first, wait for go

Start this only after Carl says he wants the bot fix. Paste:

~~~text
Task AE-04 in ai-engine/TASKS.md. Read bot/src/chain.js around the submit timeout, and bot/src/bot.js loopTrade and loopBook. Do not read bot/config.json or bot.key.

Plan mode first. At most 5 steps. Step 1 is a failing test in bot/test/ that shows: a submit times out, the transaction is later found by id, the ledger gets one loop row, and nothing is broadcast a second time. A timeout that did not land must not write a row.

Wait for me to say go before you edit bot/src.

When I say go: branch claude/loop-timeout-ledger. Paper tests only. cd bot && npm test, then npm run check from the repo root. RED files: list them. Reviewer pass using .claude/agents/reviewer.md. Do not run the live bot. Do not run update-bot.bat. Open a pull request. I will merge.
~~~

## 4. Grok Bot — weekly watch

Paste into Grok Bot:

~~~text
Follow ai-engine/prompts/11-grok-bot-routines.md for the weekly wake.

This week, answer only:
1. Does the public HTML of https://afewpools.com/ still contain "Opening soon" or "isn't deployed yet"?
2. List open pull requests on bawcejawn/A-Few-Pools (number and title). Do not merge.
3. Are AE-04, AE-05, AE-06, AE-07 and AE-08 in ai-engine/TASKS.md still unchecked?

No wallet. No deploy. No keys. No addresses in your answer. One page.
~~~

## 5. Cursor agent — link-out ramp, no custody

Start after AE-01, or in parallel if it does not edit index.html. Paste:

~~~text
Task AE-11 in ai-engine/TASKS.md. Read ai-engine/DECISIONS.md decision D9 and the Best route page (route.html, js/route.js).

Add a short "Get money onto Koinos" path that only links out: a licensed ramp on a large chain, then the bridge the site already points people to, then a swap here. Say clearly that A Few Pools never holds the dollars and never asks for a seed phrase.

Do not add a fee, an affiliate payout, or a new wallet flow. Do not edit terms.html unless you stop and ask me first (that file is RED). Do not edit js/pools-config.js.

Branch claude/link-out-ramp. YELLOW. Test. Open the page in a browser and click only the new links far enough to see they leave the site. Do not connect a wallet. npm run check:quick. Open a pull request. I merge.
~~~
