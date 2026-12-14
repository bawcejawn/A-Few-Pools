# STATUS.md - handoff note (OVERWRITE this file at the end of every session; keep under 40 lines)
A new chat or session reads this and CLAUDE.md first. Also read `ai-engine/HANDOFF.md` for the long version.

- **Updated:** 2026-12-14, AI engine takeover. Docs and safety config only. No site, bot, or contract behaviour change.
- **Branch:** `ai-engine-setup` (one-time name). Later work returns to `claude/*`. Do not push `main`.
- **Check:** `npm run check:quick` = PASS on 2026-12-14 (1048 site tests, 0 fail). Bot tests were not run: this clone has no `bot/node_modules`, and quick mode skips them. No bot code changed.
- **What is true:** afewpools.com is live from `main`. A 2026-12-13 look at the loaded home page saw 13 pools. The raw `index.html` still says the contract is not deployed (`id="notDeployed"`). JavaScript hides that line after load.
- **This change:** added `ai-engine/`, `AGENTS.md`, Cursor rules, the protect-files hook, `git merge` denies, `.env.example`, and a pull request template. Did not delete any existing deny. `claude/*` push stays allowed.
- **Waiting on Carl:**
  1. Read and merge this docs pull request if you are happy with it. It does not change trading.
  2. Do not merge #297 or #285 until a read-only review and `node scripts/pr-check.mjs --pr <n>` from an up-to-date `main` pass, and the head is still that commit.
  3. Drafts #288 and #226 need your legal read, not an AI merge.
  4. L-003 and L-004 are proposed only. Reply `APPROVE L-003` or `REJECT L-003` (same for L-004) if you want. Nothing changes until you do.
- **RED files in this change:** `CLAUDE.md`, `.claude/**`, `LESSONS.md` (proposed L-004 only). No bot, contract, or money `js/` file.
- **Kit watch:** issue #50, label `kit-watch`, author `github-actions[bot]`, body 2026-12-08, all green. The workflow was removed later, so that report will not update.
- **Next:** AE-01, Cursor agent, Opening soon HTML. Paste chat 1 from `ai-engine/NEXT-CHATS.md`.
