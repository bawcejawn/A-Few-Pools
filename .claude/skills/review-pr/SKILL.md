---
name: review-pr
description: Prepare a small, reviewable pull request. Use when a task is finished and tests pass.
---
Follow `.claude/commands/review-pr.md`.

Run `npm run check` and stop if it fails. Ask the reviewer in `.claude/agents/reviewer.md` to review the diff. Do not merge. Do not push to `main`. Do not force-push. Do not deploy a contract or run the live bot.
