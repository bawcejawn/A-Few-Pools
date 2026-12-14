# Start here — A Few Pools

You are looking at the code for **afewpools.com**. It is live. People can swap and add liquidity. A trading bot on Carl's PC can trade real KOIN. This folder is the map for that project. It does not change the website by itself.

Carl Padavano owns it. He uses Windows, PowerShell, Cursor Pro (with Grok Bot) and Claude Code. He merges pull requests. The AI tools open them. Nobody else merges, and nobody deploys a contract from a chat.

## First hour (do these in order)

1. If this folder is not already inside the A Few Pools repo, you are in the wrong place. The repo folder contains `index.html`, `bot/` and `ai-engine/`.
2. Open PowerShell in that repo folder (Shift + right-click the folder → Open PowerShell window here).
3. Check the branch. You want to see the name of a branch, not a detached note:

~~~powershell
git status
git pull
node -v
~~~

   `node -v` should be 20 or newer. If `git pull` asks you to log in, use GitHub in the browser. Do not paste a token into chat.

4. Open the folder in Cursor: File → Open Folder → the repo folder. Cursor reads `AGENTS.md` and `.cursor/rules/` by itself.
5. Read `ai-engine/HANDOFF.md` (where things stand) and the first unchecked item in `ai-engine/TASKS.md`.
6. Run the safe check. It does not spend money, does not use a wallet, and does not start the bot:

~~~powershell
npm run check:quick
~~~

   When you have time and have run `npm install` once inside `bot\`, run the full check:

~~~powershell
npm run check
~~~

   Stop when you see `CHECK: PASS`. If it fails, do not "fix" it by deleting a test.

7. Tomorrow, in Claude Code, type `claude` in that same PowerShell window. Press Shift+Tab until you see plan mode. Paste the prompt in `ai-engine/prompts/01-kickoff.md`.
8. Give Grok Bot the background jobs in `ai-engine/prompts/11-grok-bot-routines.md`. Grok researches and checks. Grok does not merge and does not trade.

## What you must not do on day one

- Do not connect Kondor, MetaMask, Pocket Signer or any other wallet.
- Do not sign or send a transaction.
- Do not deploy or upgrade a contract. Mainnet and testnet uploads are Carl's job, from his own notes, not from an AI chat.
- Do not run `start-bot.bat`, `update-bot.bat`, `resume-bot.bat` or `rescue-bot.bat`.
- Do not open `bot\config.json` or `bot\bot.key` and do not paste them anywhere.
- Do not push to `main`. Do not click Merge until you have read the pull request.

## What each file in this folder is for

| File | What it's for |
|---|---|
| `PROJECT-BRIEF.md` | What the project is and what "finished" means |
| `HANDOFF.md` | Where we left off: how to run it, what is open, what is risky |
| `TASKS.md` | The numbered finish plan |
| `ROADMAP.md` | The phases, in order |
| `LESSONS-LEARNED.md` | Lessons. None of them count until you sign |
| `SECURITY.md` | Secrets and the things an AI must ask you about |
| `NEXT-CHATS.md` | The first chats to start, with prompts to paste |
| `prompts/` | Copy-paste prompts for Cursor, Claude Code and Grok Bot |
| `diagrams/architecture.md` | How the pieces connect |
| `evals/` | The checklist that says a task is done |

The rules that tools load automatically live one level up: `AGENTS.md`, `CLAUDE.md`, `.cursor/rules/`, `.claude/`.

Never put a real key, a seed phrase, a wallet address or a contract id in any of these files. Real bot settings stay in `bot/config.json` on your PC, which Git ignores.
