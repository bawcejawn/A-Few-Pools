# Roadmap — finish and keep A Few Pools honest

Phases are order, not a calendar. Carl can stop after any phase. The site is already live. "Launch" here means "the live site matches the code, and the bot holes we know about are closed", not "turn the site on".

## Phase 0 — This kit
Docs and safety config only. Branch `ai-engine-setup`. No site change, no bot change, no deploy.

Done when Carl merges that pull request, or asks for changes first.

## Phase 1 — The live page tells the truth
AE-01 and AE-02, then AE-09 if he wants the first screen cleaned up.

Done when a search snippet and a link preview cannot say the pools are not deployed, and NOTES.md does not contradict `js/pools-config.js`.

## Phase 2 — Carl knows what the open pull requests do
AE-03. He reads #297 and #285 with a plain review beside him. He runs `scripts/pr-check.mjs` from `main` (or asks a cloud session to run it and paste the result). He merges only the ones he wants. Drafts #288 and #226 wait for his legal read.

Done when each open pull request is merged, left as a draft on purpose, or closed by Carl. An AI does not click merge.

## Phase 3 — The loop bot does not lose the plot
Order is fixed: AE-04 (timeout that landed), then AE-05 (mixed start tokens in one batch), then AE-06 (fresher candidates), then AE-07 (a pool-change wake-up that fails open to the poll), then AE-08 (a jump detector).

Each one is its own pull request, with a failing test first, reviewer on the diff, and Carl's OK. After he merges, **he** runs `update-bot.bat`. Until he does, the PC keeps the old bot. That is correct.

Done when the five "done when" lines in `TASKS.md` are true and the live bot's reported commit matches the merge he intended. The AI does not check that by reading `bot/config.json`.

## Phase 4 — Money that does not hold customer funds
AE-10 (point at the swap box and sponsored baskets) and AE-11 (link-out ramp). No checkout, no custody, no new coin. A lawyer sees affiliate wording before it ships.

The 2026-12-13 monetize note also lists courses, a data API, and a white-label site. Those wait until Phase 4's two small steps are live and Carl still wants them. Do not start a white-label license until he asks. The repo license is all rights reserved.

## Phase 5 — Hardening that is not urgent
AE-12 branch list, AE-13 syntax check, AE-14 money-math tests, AE-15 split plans. Optional Dependabot stays in `docs/optional/` until Carl turns it on.

## What "launched" does not include
- Offer board and cross-chain mainnet. Config still has them off. Turning them on is an upload plus a reviewed config pull request, done by Carl, not a phase in this file.
- A 1% fee pool. Research only (NOTES.md goals).
- Spanish as a promoted language. Quiet until a native speaker reviews it (Carl, 2026-12-04).
- Any path where A Few Pools holds dollars or keys for someone else.
