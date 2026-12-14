---
description: Prepare a small pull request. Use when a task is finished and tests pass. Does not merge.
---
1. Run `npm run check` from the repo root. Stop if it does not say `CHECK: PASS`. Use `npm run check:quick` only while you are still iterating.
2. Ask the reviewer subagent (`.claude/agents/reviewer.md`) to review `git diff main...HEAD`. Fix high findings. Do not weaken a test to get a pass.
3. Add a line to `PROGRESS.md`. If this change is the AI-engine paper trail, also add a line to `ai-engine/CHANGELOG.md` and `ai-engine/AUDIT-LOG.md`.
4. Fill `.github/pull_request_template.md` in the pull request body. Name the zone (RED, YELLOW or GREEN) and list RED files.
5. Push only a `claude/*` branch (this takeover branch `ai-engine-setup` was a one-time name Carl asked for). Open a pull request to `main`. Do not merge. Do not push `main`. Do not force-push.
6. Do not connect a wallet, sign, send, deploy a contract, or run the bot with `"mode": "live"`.
