# Worktrees — two chats at once without stepping on each other

Use this when one chat is in the bot and another is on the website. Do not use it to check out `main` and push it.

Carl is on Windows. PowerShell is fine for git. The second folder is just another copy of the files, on another branch.

## Make a second folder

In PowerShell, from the repo folder:

~~~powershell
git fetch origin
git worktree add ..\afp-site -b claude/site-task origin/main
git worktree add ..\afp-bot -b claude/bot-task origin/main
~~~

Open `..\afp-site` in one Cursor window and `..\afp-bot` in another. Each has its own branch. Commit in the folder you changed.

## Rules
1. Never two worktrees on the same branch.
2. Never a worktree whose branch is `main`, `bot-control`, `bot-status`, `stats` or `holders-state`.
3. Do not copy `bot\bot.key` or `bot\config.json` into a worktree. If a file appears because you copied the whole PC folder by hand, delete that copy from the worktree and do not commit it. The real key stays in the live bot folder, which is not this repo's working folder.
4. Website chat: do not edit `bot/`. Bot chat: do not edit `index.html` unless the task says the bot and the page share a file (`js/loopcore.js`, `js/abi.js`, `contracts/pool/build/pool-abi.json`). Those three are bot code even though they sit outside `bot/`.
5. When the pull request is merged, remove the extra folder:

~~~powershell
git worktree remove ..\afp-site
~~~

6. List what you have:

~~~powershell
git worktree list
~~~

## If a worktree says the branch is already checked out
Leave it. Do not delete the other folder to force it. Ask Carl which chat is still using it.
