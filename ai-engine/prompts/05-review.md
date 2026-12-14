# Review — paste before opening a pull request

Review the current branch of A Few Pools against `main`. You are read-only. Do not edit, commit, or push.

Run:
~~~powershell
git diff main...HEAD
git status
~~~

Use the questions in `.claude/agents/reviewer.md`:
1. Can this move or redirect funds?
2. Does every behaviour change have a test?
3. Did it touch `js/abi.js`, `js/loopcore.js` or `contracts/pool/build/pool-abi.json`? Those are bot code.
4. Any secret, any new outside script, any weaker Content Security Policy?
5. Any wallet address or contract id added to a doc? Any deny rule deleted from `.claude/settings.json`?
6. Verdict: APPROVE FOR CARL'S REVIEW or CHANGES NEEDED. At most 5 findings.

Do not merge.
