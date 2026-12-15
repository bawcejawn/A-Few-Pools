# AI working kit

How Carl's AI tools (Claude Code, Cursor, Grok) work on this repo, so each chat starts fast and does the same safe steps. Harvested from the 2026-12-14 Cursor takeover kit (PR 298, closed) and fitted to the existing `CLAUDE.md` / `TASKS.md` / `STATUS.md` loop. There is one task list (`TASKS.md`) and one handoff note (`STATUS.md`).

| File | Use it when |
|---|---|
| `prompts.md` | Starting, planning, building, testing, reviewing, debugging or handing off a chat. Copy-paste blocks |
| `grok-routines.md` | Giving Grok its weekly read-only check |
| `checklist-done.md` | Before opening a pull request |
| `worktrees.md` | Two chats at once (bot and site) without stepping on each other |
| `decisions.md` | Why the project is shaped this way. Read before "fixing" something that looks odd |
| `architecture.md` | How the site, bot, wallets, chain, runner and alerts connect |

The short rule list every tool loads is `AGENTS.md` (Cursor also loads `.cursor/rules/`). `CLAUDE.md` wins on any conflict.
