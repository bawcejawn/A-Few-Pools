# Build loop — paste when Carl has said go

Task id: AE-__ from `ai-engine/TASKS.md`.

Rules for this session:
- Do only that task. If you notice something else, add one line under Ideas in root `TASKS.md` and move on.
- Branch: `claude/<short-name>`. Never commit on `main`.
- If a test does not exist for the behaviour, write the failing test first. Bot changes go in `bot/test/`.
- If you change a file in `js/`, bump the `?v=` stamp on every page that loads it. The command shape is in NOTES.md, section Facts.
- Run `npm run check:quick` while iterating. Run `npm run check` before you commit. Do not delete a test to get green.
- After 3 failed attempts, stop and update `ai-engine/HANDOFF.md`.
- Do not connect a wallet, sign, send, deploy, or run `start-bot.bat` / `update-bot.bat`.
- Do not read `bot/config.json` or any key file.

When the "done when" line is true, stop. Do not start the next task. Follow `ai-engine/prompts/05-review.md`.
