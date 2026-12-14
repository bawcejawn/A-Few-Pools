# Audit log

What changed in the safety setup, and the older audits this takeover relied on. No secret values. No addresses.

## 2026-12-14 — Takeover kit
- Added `ai-engine/` and the root files the tools look for (`AGENTS.md`, `.cursor/rules/`, `.claude/hooks/protect-files.sh`, skills for `/handoff` and `/review-pr`, `.github/pull_request_template.md`, `.env.example`).
- `.claude/settings.json`: added read/edit denies for `.env`, and `git merge` denies for Bash and PowerShell. Added the protect-files hook. Did not remove any deny. Did not remove the `claude/*` push allow.
- `.gitignore`: allow `.env.example` to be committed (`!.env.example`) and ignore `*.pem`.
- Did not read `bot/config.json`, any key, or a `.env` file. Did not run the bot. Did not deploy.
- RED files in this change: `CLAUDE.md` (a pointer section and a `/review-pr` mention only; approved rule lines not edited), `.claude/**`. No bot, contract, or `js/` money file.

## 2026-12-12 — AB-084, AB-085, AB-087, AB-088 (PR #296, on main)
- Alerts worker watches the bot heartbeat and a stalled upgrade check.
- Remote pause is a signed decision. If the bot cannot read one, it stays paused.
- A timed-out node call fails over. A timed-out **submit** is not sent again.
- Wrangler is pinned. The setup script must not use `npx`.

## 2026-12-12 — AB-083 (PR #294, on main)
- GitHub Actions and GitLab CI removed.
- `scripts/pr-check.mjs` is the merge gate, run from `main`, not from the pull request's copy of the script.

## 2026-12-12 — AB-078 and AB-082 (PR #291, on main)
- Deny rules cover PowerShell, not only Bash.
- `gh` writes, credential stores, `glab`, and `git push -o merge_request.create` are denied.
- RED list and the "ask" list cover the gate scripts, the alerts worker, and the scripts Carl's PC jobs run.
- Lesson approvals newer than L-002 need Carl's SSH signature. L-001 and L-002 stay valid only while their text is unchanged.

## 2026-12-08 — Bot audit note in PROGRESS.md
- Chain scan that week: the quiet stretch was the whole chain, not a dead bot.
- Loops that pay at once and share no pool can share one transaction (`loops.batchMax` default 4). That batch path is still KOIN-start only (re-checked 2026-12-14).

## 2026-12-05 — Nonce / timeout idea
- Written into root `TASKS.md` after a night with no trades. Re-checked 2026-12-14: still not fixed. See AE-04. AB-084 reduced the chance of sending twice. It did not write the ledger row after a timeout.

## 2026-12-02 — Kit watch issue #50
- Body (author `github-actions[bot]`, label `kit-watch`): check script PASS, site tests 861 pass, bot tests skipped (`--quick`), no high dependency advisories in the folders it listed. The workflow that wrote it was later removed. Do not treat the issue as a fresh report.
