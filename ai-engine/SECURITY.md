# Security — A Few Pools

Real money is in this repo: a live pool contract, fee wallets, and a bot that can trade Carl's KOIN. The rules below are how an AI stays out of that money.

## Secrets (never read, never print, never commit)
| Thing | Where it lives | Rule |
|---|---|---|
| Bot signing key | `bot/bot.key` on Carl's PC | Gitignored (`*.key`). Not in this clone |
| Bot settings | `bot/config.json` on Carl's PC | Gitignored. Holds the node list and the alerts secret |
| Pause key | `pause.key` on Carl's PC | Same. The public half can sit in config. Do not copy either |
| Worker secrets | Cloudflare, set with `wrangler secret put` | Names: `ALERT_SECRET`, `ALERT_TO`, `PAUSE_PUBKEY`. Never in git |
| Optional script token | a local `.env` only if Carl creates one | `.env` and `.env.*` are gitignored. `.env.example` is names only |
| Lesson signing key | Carl's `.ssh` folder, not the repo | Agents must not read `~/.ssh` |

If you see a key, a seed phrase, or a long token, stop. Tell Carl the file name. Do not repeat the value.

## Do not publish addresses
`js/pools-config.js`, `README.md` and `press.html` already contain contract ids and fee wallets, because the website has to. New docs in `ai-engine/` must not copy them. Say "the pool contract named in `js/pools-config.js`" instead.

## What an AI must refuse
- Push to `main`, force-push, merge, close or delete a pull request or branch.
- Any write to `bot-control`, `bot-status`, `stats`, `holders-state`.
- Sign, send, deploy, upgrade, or set the bot to live.
- `start-bot.bat`, `update-bot.bat`, `resume-bot.bat`, `restore-bot.bat`, `rescue-bot.bat`, `npm run keygen`, `node` anything named `deploy.js` or `upgrade.js`.
- Paid plans, new domains, paid RPC, or a fiat ramp that holds customer dollars.

## Settings file (do not replace it)
`.claude/settings.json` is long on purpose. Audits AB-078 and AB-082 added denies for PowerShell as well as Bash, for `gh` writes, for credential files, and for push options that would open and merge a GitLab request.

This takeover **added** rules. It did not delete any.

Added:
- Read and edit of `.env` and `.env.*` (both `./` and plain forms).
- `git merge` and `git merge <anything>`, for Bash and PowerShell.

Already there, and still required:
- Force-push (`--force`, `-f`) and push to `main`.
- Push of the live data branches.
- An **allow** for only `git push -u origin claude/*` and `git push origin claude/*`.

The course kit's one-line "deny every git push" was **not** copied. In this repo, deny wins over allow. A blanket push deny would block the `claude/*` push Carl approved (L-002) and would fail `tests/site/agent-rules.test.js`. Future kits must add missing denies, not replace this file. That is proposed lesson L-004. It is not in force until Carl approves it.

## Hook
`.claude/hooks/protect-files.sh` runs before Claude Code writes a file. It blocks `.env` (not `.env.example`), `.key`, `bot/config.json`, `bot/data/`, `bot/backups/`, `.dev.vars` and `.git/`.

Windows: the hook runs in Git Bash, not PowerShell. It needs `jq`. If every edit is blocked, run `winget install jqlang.jq`, then reopen Claude Code.

`package-lock.json` is not blocked. This repo commits lockfiles so a dependency cannot silently change (the alerts worker pins wrangler).

## Zones
RED, YELLOW and GREEN are listed in `CLAUDE.md`. RED needs a test, the reviewer in `.claude/agents/reviewer.md`, and Carl's OK before he merges.

## Always ask Carl before
- Editing a RED file you were not asked to touch.
- Anything that might cost money.
- Any wording that sounds like a promised return, a "safe" token, or investment advice.
- Turning on the offer board, cross-chain mainnet, or a new fee wallet.
- A lesson. You may propose. You may not approve.
