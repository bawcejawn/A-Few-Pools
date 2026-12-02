# STATUS.md - handoff note (OVERWRITE this file at the end of every session; keep under 40 lines)
A new chat or session reads this and CLAUDE.md first. Nothing else is needed to pick up cleanly.

- **Updated:** 2026-12-02 00:10 ET by COORD chat
- **Branch:** `notes/cleanup` (local only, NOT pushed). Commits: T0.1 baseline, handoff, T1.3 notes cleanup, handoff.
- **Check baseline:** 2026-12-01 `npm run check` = PASS (vendor ok; site tests 67/0; bot tests 67/0; no secrets; 0 approved rules). Clone has no `bot/bot.key` / `bot/config.json`.
- **Current task:** none in progress. T0.1 and T1.3 done.
- **Done since last handoff:**
  - T0.1 baseline written here.
  - T1.3 old NOTES.md log is now `docs/notes-archive-2026-11.md` (with a "stale" banner). New short NOTES.md: current state, Goals, Rules (defers to CLAUDE.md), Facts (incl. `?v=` bump and late schedules). README trust wording kept: PR #19 is still unmerged, so it is still true.
- **Waiting on Carl:**
  1. Push `notes/cleanup` and open a PR (docs only, GREEN): `cd C:\dev\A-Few-Pools` then `git push -u origin notes/cleanup`.
  2. T0.2 seems already done (PR #49 merged): confirm so it can be ticked.
  3. T1.1, T1.2, T1.4 GitHub clicks.
  4. Optional RED wording (see TASKS Ideas): CLAUDE.md + kit-watch.yml cite dated NOTES.md entries now in the archive; CLAUDE.md "NOTES says Ethereum tab hidden" line is outdated.
  5. Lesson L-001 below.
- **Open risks / RED files touched and not yet reviewed:** none
- **Lessons waiting for approval:** L-001 (cite facts by section, not dated log lines)
- **Weekly report:** none yet (kit-watch has not run)
- **Next step for the next session:** remaining "Now" items are Carl-only. Next Claude task is T2.1 [SEC] read-only review of draft PR #19 (in a SEC chat). Leave PR #19 unmerged; do not touch bot-control, bot-status, stats, holders-state.
