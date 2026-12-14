# Changelog

User-visible and process changes, newest first. This file started at the takeover. Older history is the git log and `PROGRESS.md`.

## 2026-12-14
- Added the AI engine kit (`ai-engine/`), `AGENTS.md`, Cursor rules, a protect-files hook, a pull request template and `.env.example`.
- Denied `git merge` in `.claude/settings.json` (Bash and PowerShell). Did not remove the allow for `claude/*` pushes.
- Corrected the README tests section: GitHub Actions and GitLab CI are gone. The gate is `scripts/pr-check.mjs`.
- No website behaviour change. No contract change. No bot behaviour change.

## 2026-12-12 (already on main, before this kit)
- Alerts worker watches the bot. Signed remote pause. Wrangler pinned (PR #296, AB-084 and follow-ups).
- Bot updater reads GitHub again (PR #295).
- Merge gate script replaces code-host CI. Workflows removed (PR #294, AB-083).

## 2026-12-11 (already on main)
- Pocket Signer added as an extra Koinos wallet, pinned in `vendor/`.
- Pools page can show values in KOIN when the dollar price is not trustworthy.
- Bot peg check and price book read pool reserves instead of a drained API dollar number (2026-12-10 work, merged around this date).

## 2026-12-03 to 2026-12-09 (already on main)
- Pool contract v3 on mainnet (emergency exit, two-step owner handover). The 48-hour upgrade wait is in the code and off.
- Baskets contract live. Votes and share-lock addresses filled in config after 2026-12-06. Offer board not filled in.
- Rebalance, dust sweep, embeddable swap box, learn pages, Spanish strings (kept quiet pending a native speaker).
