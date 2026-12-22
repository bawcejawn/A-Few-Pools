# A task is done when every box is yes

## Every task
- [ ] It matches one `TASKS.md` id (or one audit finding) and nothing else was changed "while I was there".
- [ ] `npm run check` printed `CHECK: PASS` (if only `check:quick`, say so and why).
- [ ] A behaviour change has a test that fails if the change is removed.
- [ ] No key, seed phrase, `.env` value, new wallet address, contract id, personal detail or unfixed weakness went into a file, issue, pull request or chat.
- [ ] No wallet connected, nothing signed, sent or deployed, bot not run live.
- [ ] Branch is `claude/*`, not `main`. No force-push. No merge.
- [ ] RED files are listed in the pull request and the reviewer in `.claude/agents/reviewer.md` saw the diff.
- [ ] `?v=` bumped if a `js/` file changed.
- [ ] `STATUS.md`, `TASKS.md` and one `PROGRESS.md` line are updated.
- [ ] Your git author name is not the owner's full name (`git config user.name` shows `bawcejawn` or `Claude`). If a gitignored `.private-words` file exists, `tests/site/ai-kit.test.js` checks every tracked file against it.

## Website task
- [ ] The changed page was opened in a browser and the changed control used, at about 390 px wide and at desktop width. Connect was not clicked.
- [ ] Mobile parity: a worthwhile new action also has a place in the phone layout.

## Bot task
- [ ] New test in `bot/test/`; `cd bot && npm test` passed. Paper mode only; `bot/config.json` never opened.
- [ ] If it touches mana, KOIN reserves or the VHP-versus-loop choice: a case in `bot/test/rules-interaction.test.js`.
- [ ] The bot keeps running unattended when the new feature fails (it falls back; no restart needed). No new error lines in a normal run.
- [ ] You did not tell Carl the live bot is updated. He runs `update-bot.bat` with the commit and sha256 you give him.

## Contract task
- [ ] No `deploy.js`, no wasm upload.
- [ ] `AFP_GATE_THROWAWAY=1 node scripts/pr-check.mjs --pr <n>` from a clean `main`, in the cloud only (never on Carl's PC: it runs the pull request's code next to his keys, AB-118), passed (with `--chain` when contracts changed) and the result names the head commit and main. No `--allow` unless Carl asked for it in chat for this pull request. If the line says TRUST ROOTS CHANGED, Carl was shown those lines.
- [ ] Carl has a plain-words note of what changes before he is asked to merge.
