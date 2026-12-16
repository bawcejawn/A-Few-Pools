---
description: Prepare a small pull request when a task is finished and tests pass. Does not merge.
---
1. Run `npm run check` from the repo root. Stop if it does not say `CHECK: PASS` (`npm run check:quick` only while iterating).
2. Go through `docs/ai/checklist-done.md`.
3. Ask the reviewer subagent (`.claude/agents/reviewer.md`) to review `git diff main...HEAD`. Fix the serious findings. Never weaken a test to get a pass.
4. Add one line to `PROGRESS.md`, tick `TASKS.md`, overwrite `STATUS.md`.
5. Push only the `claude/*` branch and open a pull request to `main`, filling `.github/pull_request_template.md` (zone, RED files). Do not merge, push `main` or force-push.
6. Run the merge gate from a clean, up-to-date `main` (`node scripts/pr-check.mjs --pr <n>`, add `--chain` when contracts changed) and paste the result, with the commits it names, into the pull request (from the cloud session; on Carl's PC, where GitHub write tools are denied, give Carl the result to paste). Never add `--allow` yourself: only Carl decides one, in chat, for one pull request (audit AB-097).
7. Never connect a wallet, sign, send, deploy a contract, or run the bot with `"mode": "live"`.
