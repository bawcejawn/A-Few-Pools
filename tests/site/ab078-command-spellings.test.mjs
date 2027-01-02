// Audit AB-078 rest (RUN 7 prep, 2026-12-22): a push to main or a merge written another way (an option before the
// command, the program's full path, quoted options, another shell) is denied like the plain form. The matcher follows
// Claude Code's rule syntax ('*' = any text, the whole command must match). Nothing here is executed.
// A limit that stays: rules match text, so no list covers every spelling. What really stops a push to main is GitHub's
// own rule for that branch; these rules stop the forms an agent would plausibly write.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

const { deny } = JSON.parse(fs.readFileSync(new URL('../../.claude/settings.json', import.meta.url), 'utf8')).permissions;
const re = (p) => new RegExp('^' + p.split('*').map((s) => s.replace(/[.+?^${}()|[\]\\]/g, '\\$&')).join('.*') + '$', 's');
const denied = (tool, cmd) => deny.filter((r) => r.startsWith(`${tool}(`)).map((r) => r.slice(tool.length + 1, -1))
  .some((p) => re(p).test(cmd) || (/^[^*]* \*$/.test(p) && cmd === p.slice(0, -2)));

const BLOCKED = [
  'gh -R bawcejawn/a-few-pools pr merge 5', 'gh --repo=bawcejawn/a-few-pools pr merge 5', 'gh pr -R a/b merge 5', 'gh pr --repo a/b close 5',
  'gh issue -R a/b create -t x', 'gh repo -R a/b delete', 'gh workflow -R a/b run x', 'git --no-pager push origin main', 'git -P push origin main', 'git --exec-path=/x push origin main',
  '/usr/bin/git push origin main', '/usr/bin/git --no-pager push origin main', 'git.exe push origin main', 'gh.exe pr merge 5', '/usr/bin/gh pr merge 5',
  'env git push origin main', 'env GH_REPO=a/b gh pr merge 5', 'git  push origin main', 'gh  pr merge 5',
  'gh api repos/x/git/refs/heads/main "-XPATCH"', "gh api repos/x/pulls/5 '-fstate=closed'", "bash -c 'git push origin main'", 'sh -c "gh pr merge 5"',
];
const FINE = [
  'git push -u origin claude/fix', 'git push origin claude/project-thread-71nulw', 'gh pr create --fill', 'gh pr create --title "x" --body-file b.md',
  'gh pr view 5', 'gh pr list --state open', 'gh pr checks 5', 'gh api repos/bawcejawn/A-Few-Pools/pulls/5', 'gh api repos/bawcejawn/a-few-pools/pulls/5 --jq .state',
  'gh --version', 'git status', 'git --no-pager log -5', 'git --no-pager diff', 'git commit -m "T1 push gh fix"', 'git fetch origin main', 'npm run check',
  'cat .github/pull_request_template.md',
];
for (const tool of ['Bash', 'PowerShell']) {
  test(`${tool}: other spellings of a push to main or a merge are denied`, () => assert.deepEqual(BLOCKED.filter((c) => !denied(tool, c)), []));
  test(`${tool}: the everyday commands are not`, () => assert.deepEqual(FINE.filter((c) => denied(tool, c)), []));
}
