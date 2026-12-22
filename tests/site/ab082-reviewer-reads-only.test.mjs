// Audit AB-082/AB-111 residual (RUN 6): the reviewer subagent looks at changes nobody trusts yet. It may only read them:
// no npm run check:quick (that runs the change's code, maybe next to the keys), no other program, no key through git.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const HOOK = fileURLToPath(new URL('../../.claude/hooks/reviewer-bash.mjs', import.meta.url));
const agent = fs.readFileSync(new URL('../../.claude/agents/reviewer.md', import.meta.url), 'utf8');
const ask = (command) => spawnSync(process.execPath, [HOOK], { input: typeof command === 'string' ? JSON.stringify({ tool_name: 'Bash', tool_input: { command } }) : '{', encoding: 'utf8' }).status;

test('the reviewer\'s Bash goes through the hook, and its text no longer tells it to run the checks', () => {
  const head = agent.split('---')[1];
  assert.match(head, /hooks:\s+PreToolUse:\s+- matcher: "Bash"\s+hooks:\s+- type: command\s+command: "node \\"\$CLAUDE_PROJECT_DIR\/\.claude\/hooks\/reviewer-bash\.mjs\\" \|\| exit 2"/);
  assert.match(head, /^tools: Read, Grep, Glob, Bash$/m, 'no Edit, Write or other tool');
  assert.doesNotMatch(agent, /and running `npm run check/);
});

test('reading a change is allowed', () => {
  for (const c of ['git diff main...HEAD', 'git diff', 'git diff --stat origin/main...HEAD', 'git diff main...HEAD -- js/pools.js bot/src', 'git log --oneline -20', 'git show HEAD:js/pools.js', 'git show a1b2c3d', 'git status --short', 'git diff HEAD~2 -U20'])
    assert.equal(ask(c), 0, c);
});

test('everything else is blocked', () => {
  for (const c of ['npm run check:quick', 'npm run check', 'node scripts/check.mjs --quick', 'npm test', 'git diff; npm test', 'git diff && node x.mjs', 'git diff | sh', 'git diff $(node x)', 'git diff `node x`', 'git log\nnode x.mjs',
    'git -c diff.external=./x diff', 'git diff --ext-diff', 'git show --textconv HEAD:x', 'git diff --output=js/pools.js', 'git diff --no-index a b', 'git diff --no-ind a b', 'git diff /dev/null bot/x', 'git diff ../other/bot x', 'git diff ~/x y',
    'git diff C:/koin-chart/bot/x y', 'git diff -- bot/bot.key', 'git show HEAD:bot/config.json', 'git diff README.md bot/bot.k*', 'git diff README.md bot/bot.ke[y]', 'git push origin main', 'git checkout x', 'cat bot/bot.key', '', 'env git diff', 'GIT_EXTERNAL_DIFF=./x git diff', null])
    assert.equal(ask(c), 2, String(c));
});

test('outside a git repo nothing is allowed: there "git diff a b" prints any file, a key too', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ab082-'));
  try {
    const at = (cwd) => spawnSync(process.execPath, [HOOK], { input: JSON.stringify({ cwd, tool_input: { command: 'git diff a b' } }) }).status;
    assert.equal(at(dir), 2);
    assert.equal(at(path.dirname(HOOK)), 0, 'control: inside the repo the same command is fine');
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});
