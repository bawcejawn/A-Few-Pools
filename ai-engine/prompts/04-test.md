# Test — paste when you need a pass or fail, not a code change

Run the checks for A Few Pools. Do not change code unless a command fails because of a missing install you can fix with `npm install` inside `bot` only.

From the repo root in PowerShell:

~~~powershell
node -v
npm run check:quick
~~~

If the task touched `bot/`, also:

~~~powershell
cd bot
npm install
npm test
cd ..
npm run check
~~~

Report:
- The exact command.
- The last line (`CHECK: PASS` or `CHECK: FAIL`).
- If fail, the first failing test name and the assertion. Do not paste a key if one appears. Say the file name only.

Do not start the bot. Do not use Docker unless Carl asked for `node scripts/pr-check.mjs --pr <n> --chain` and you are on a clean `main`, not on the pull request branch.
