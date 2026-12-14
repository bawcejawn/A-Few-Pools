# Security audit — paste for a read-only pass

Read-only security pass on A Few Pools. Do not edit files. Do not read `bot/config.json`, `bot/bot.key`, `.env`, `.dev.vars`, or anything in `.ssh`.

Check:
1. `git ls-files` does not list `bot.key`, `config.json`, `.env` or a `*.key` file. `npm run check` already scans tracked files for key shapes. Run `npm run check:quick` and report that line only.
2. `.claude/settings.json` still allows `git push -u origin claude/*` and still denies `git merge`, force-push, and push to `main`. Confirm with `tests/site/agent-rules.test.js` and `tests/site/ab061-guardrails.test.js`: `node --test tests/site/agent-rules.test.js tests/site/ab061-guardrails.test.js`
3. `.claude/hooks/protect-files.sh` still blocks `.env`, `.key` and `bot/config.json`, and still allows `.env.example`.
4. New docs under `ai-engine/` do not contain a contract id or a fee wallet. `node --test tests/site/ai-engine-docs.test.js`
5. You did not find a reason to deploy, sign, or run the bot.

End with a table: check, pass or fail, file. At most 10 rows. No secret values in the table.
