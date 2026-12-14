# Hand off to another tool — paste at the end of a chat

Write a handoff another tool can start from. Tools Carl uses: Cursor agent, Claude Code, Grok Bot.

Update:
- `STATUS.md` (under 40 lines, overwrite).
- The current-state bullets in `ai-engine/HANDOFF.md` (do not delete the background sections).
- Tick the task in `ai-engine/TASKS.md` only if its "done when" is true.

Then give Carl 8 lines he can paste into the next tool:
- Repo path and branch name.
- Task id and the next command (`npm run check` or the narrower one).
- Files touched.
- RED or not.
- What not to do (no wallet, no deploy, no live bot, no push to `main`).
- The pull request link if one is open.

Tell him: "Safe to start a new session. Say /start there."
