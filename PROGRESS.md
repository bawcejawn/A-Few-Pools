# PROGRESS.md - short running log (append only; newest at the bottom; 3-6 lines per task)
Format: `YYYY-MM-DD | task id | what changed | CHECK result | surprises / what slowed me down`
Old history before this harness lives in NOTES.md (legacy; do not add to it).
2026-12-01 | T0.1 | Baseline recorded in STATUS.md: vendor hashes ok, site tests 67/0, bot tests 67/0, no secrets tracked; clone has no bot.key | PASS | STATUS.md was still the blank template; T0.2 looks already done (PR #49 merged); a heredoc shell write was blocked by permissions, so use the Edit/Write tools for repo files
2026-12-01 | T1.3 | NOTES.md log moved (git mv) to docs/notes-archive-2026-11.md with a "stale" banner; new short NOTES.md: current state, Goals, Rules (points to CLAUDE.md; retired "fixes go to main"), Facts (+ ?v= and late-schedule facts); README trust wording left as is (PR #19 still unmerged) | PASS | CLAUDE.md and kit-watch.yml (RED) cite dated NOTES entries, so pointers now go via the archive; gh CLI not installed, PR #19 status taken from TASKS/Carl

2026-12-02 | T0.2 T1.1 T1.2 T1.4 | Ticked Carl's four GitHub tasks (PR #49 merged, secret scanning + push protection, main ruleset, Kit watch run once); STATUS.md handoff updated | PASS | PR #51 was already merged, so pulled main first; no .kit/reports file locally, kit report lives as a GitHub issue
