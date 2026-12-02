# STATUS.md - handoff note (OVERWRITE this file at the end of every session; keep under 40 lines)
A new chat or session reads this and CLAUDE.md first. Nothing else is needed to pick up cleanly.

- **Updated:** 2026-12-02 ~05:45 UTC by the "Fix gaps found in the repo review" thread
- **Workflow:** L-002 approved: Claude pushes `claude/*` branches and opens PRs; Carl merges. One PR per fix.
- **Check:** `npm run check` = PASS on every branch below. Clone has no `bot/bot.key` / `bot/config.json`.
- **Open PRs from this thread (each reviewed by the independent reviewer subagent, CI green):**
  1. #55 T2.3 cross-chain alert uses prices you can really trade at (fixes false alert #30). YELLOW. After merge, the next alert run closes #30 by itself.
  2. #56 (this PR) L-001 pointers: CLAUDE.md + kit-watch.yml point to NOTES.md "Facts"; handoff notes. RED wording only.
  3. #57 T2.2 bot: mana held for VHP buys matches what a buy can really spend (loop float); 7 rule-interaction tests. RED.
  4. #58 bot status reports the commit it runs; bot.html shows it. RED (small).
  5. (next) T2.4 live bot emails VHP-below-burn gaps it can't fill, rate-limited (Carl chose "live bot sends the alert"). RED.
- **Waiting on Carl:**
  1. Merge the PRs above (any order; #57, #58 and the alert PR all touch bot/src/bot.js in different places).
  2. After the bot PRs merge: run `update-bot.bat` with the line a thread gives him (bot changes reach the live bot only then).
- **Open risks:** #57 trade-off (accepted by merging): the VHP mana hold follows the current gap, so a gap that jumps past 15% right after loops used the mana is capped by mana for a few days. No KOIN is lost.
- **Lessons waiting for approval:** L-003 (test bot rules together, not one at a time).
- **Next step for the next session:** T2.1 [SEC] read-only review of draft PR #19, then T2.5 branch triage. Leave PR #19 unmerged; do not touch bot-control, bot-status, stats, holders-state.
