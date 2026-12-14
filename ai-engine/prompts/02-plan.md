# Plan — paste before any RED or multi-file change

We are in the A Few Pools repo. Read `ai-engine/TASKS.md` item AE-__ (replace the blank with the id). Read the files that item names. Do not read secrets.

Write a plan of at most 5 steps.
- Step 1 is the test that fails before the fix, and the exact command (`npm run check:quick`, or `cd bot && npm test`, or `node --test tests/site/<file>`).
- Say which files you will touch and whether each is RED, YELLOW or GREEN (`CLAUDE.md` has the lists).
- Say what you will not do: no wallet, no deploy, no live bot, no push to `main`, no edit to `bot-control`, `bot-status`, `stats` or `holders-state`.

Stop and wait for Carl to say go. Do not edit files in this turn.
