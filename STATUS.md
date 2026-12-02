# STATUS.md - handoff note (OVERWRITE this file at the end of every session; keep under 40 lines)
A new chat or session reads this and CLAUDE.md first. Nothing else is needed to pick up cleanly.

- **Updated:** 2026-12-02 by COORD chat
- **Branch:** `chore/tick-carl-tasks` (local only, NOT pushed), from `main` at 97d9df0 (PR #51 notes/cleanup merged).
- **Check baseline:** 2026-12-01 `npm run check` = PASS (vendor ok; site tests 67/0; bot tests 67/0; no secrets; 0 approved rules). Clone has no `bot/bot.key` / `bot/config.json`.
- **Current task:** none in progress. All "Now" tasks (T0.1-T1.4) are done.
- **Done since last handoff:**
  - Carl: T0.2 (PR #49 merged), T1.1 (secret scanning + push protection on), T1.2 (`main` ruleset active), T1.4 (Kit watch run once by hand). PR #51 (T1.3 notes cleanup) merged.
  - Ticked T0.2, T1.1, T1.2, T1.4 in TASKS.md.
- **Waiting on Carl:**
  1. Push `chore/tick-carl-tasks` and open a PR (docs only, GREEN). Because `main` is now protected, every change goes through a PR with green checks.
  2. Optional RED wording (see TASKS Ideas): CLAUDE.md + kit-watch.yml cite dated NOTES.md entries now in the archive; CLAUDE.md "NOTES says Ethereum tab hidden" line is outdated.
  3. CLAUDE.md (RED) changed on this branch: L-001 added to "Approved rules" (reviewer subagent PASS). Look at it before pushing.
- **Open risks / RED files touched and not yet reviewed:** CLAUDE.md (reviewer subagent PASS; needs Carl's OK before push)
- **Lessons waiting for approval:** none (L-001 APPROVED 2026-12-02)
- **Weekly report:** Kit watch ran once (Carl, by hand). No `.kit/reports/` file in this clone; the next session should look for the "Weekly kit watch report" issue on GitHub (Carl can paste it, since `gh` is not installed).
- **Next step for the next session:** T2.1 [SEC] read-only review of draft PR #19 (in a SEC chat). Leave PR #19 unmerged; do not touch bot-control, bot-status, stats, holders-state.
