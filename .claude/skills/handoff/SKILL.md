---
name: handoff
description: Write the end-of-session handoff. Use when Carl says wrap up, handoff, or end of session.
---
Follow `.claude/commands/handoff.md`.

Do both notes:
1. Overwrite `STATUS.md` (under 40 lines). That is the note `/start` reads.
2. Refresh the current-state bullets in `ai-engine/HANDOFF.md` so they match. Do not wipe the longer sections (how to run, open pull requests, known issues).

Update the task list you actually worked from (`ai-engine/TASKS.md`, and `TASKS.md` if you finished an item there). Propose at most 3 lessons under Proposed in `ai-engine/LESSONS-LEARNED.md` and, if it is a new pattern, as PROPOSED in `LESSONS.md`. Never edit Approved. Never mark a lesson APPROVED. Carl must write `APPROVE L-0xx` himself.
