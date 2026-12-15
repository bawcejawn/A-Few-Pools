# Two chats at once: git worktrees

Use this when one chat works on the bot and another on the website. Never to check out `main` and push it.

## Make a second folder (PowerShell, from the repo folder)
~~~powershell
git fetch origin
git worktree add ..\afp-site -b claude/site-task origin/main
git worktree add ..\afp-bot -b claude/bot-task origin/main
~~~
Open each folder in its own window. Each has its own branch; commit in the folder you changed.

## Rules
1. Never two worktrees on the same branch.
2. Never a worktree on `main`, `bot-control`, `bot-status`, `stats` or `holders-state`.
3. Never copy `bot\bot.key` or `bot\config.json` into a worktree. The live bot folder is not a repo folder.
4. Site chat does not edit `bot/`. Bot chat does not edit pages. `js/loopcore.js`, `js/abi.js` and `contracts/pool/build/pool-abi.json` are bot code even though they sit outside `bot/`.
5. After the pull request is merged: `git worktree remove ..\afp-site`. List them with `git worktree list`.
6. "Branch already checked out": leave it and ask Carl which chat still uses it. Do not delete the other folder.
