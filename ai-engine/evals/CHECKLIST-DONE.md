# Checklist — a task is done

Use this before you open a pull request. Every box is a yes, or you are not done.

## For every task
- [ ] The change matches one id in `ai-engine/TASKS.md`, and that id's "done when" is true.
- [ ] You did not edit a second task "while you were there".
- [ ] `npm run check` printed `CHECK: PASS`. If you only ran `npm run check:quick`, say so and why.
- [ ] A behaviour change has a test that fails if the new behaviour is removed.
- [ ] No key, seed phrase, `.env` value, wallet address or contract id was added to a file or a chat.
- [ ] You did not connect a wallet, sign, send, deploy, or run the bot live.
- [ ] The branch is not `main`. You did not force-push. You did not merge.
- [ ] RED files are listed in the pull request. The reviewer in `.claude/agents/reviewer.md` has looked at the diff.
- [ ] `?v=` was bumped if a file in `js/` changed.
- [ ] `ai-engine/HANDOFF.md` current-state bullets match what you actually did.

## For a website task
- [ ] You opened the page in a browser and used the changed control. A screenshot of a static page is not enough.
- [ ] You tried a narrow window if the layout changed (about 390px wide) and a desktop width.
- [ ] You did not click Connect.

## For a bot task
- [ ] The new test is in `bot/test/` and `cd bot && npm test` passed.
- [ ] Paper mode only. `bot/config.json` was not opened.
- [ ] If the change touches mana, KOIN reserves, or the VHP-versus-loop choice, you added or extended `bot/test/rules-interaction.test.js` (L-003 is still only proposed, but the hole it describes was real).
- [ ] You did not tell Carl the live bot is updated. He runs `update-bot.bat` himself after he merges.

## For a contract task
- [ ] You did not run `deploy.js` or upload a wasm.
- [ ] `node scripts/pr-check.mjs --pr <n>` was run from a clean `main`, or you said clearly that it was not run yet.
- [ ] Carl has the review note in plain words before he is asked to merge.
