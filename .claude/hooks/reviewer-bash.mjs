#!/usr/bin/env node
// PreToolUse hook of the reviewer subagent (.claude/agents/reviewer.md; audit AB-082/AB-111, RUN 6, 2026-12-21). The
// reviewer reads changes nobody trusts yet, sometimes on Carl's PC, so it may only LOOK: git diff, log, show and status
// with plain options. It can't run the change's own code (npm run check:quick did), any other program, or a chain of
// commands, and it can't read a file outside the repo or a key through git. Exit 2 = blocked; anything unclear is blocked.
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';

const OPTION = /^(--(stat|shortstat|numstat|name-only|name-status|oneline|cached|staged|short|porcelain|branch|graph|no-color|no-merges|first-parent|reverse|follow|word-diff|ignore-all-space|merge-base|diff-filter=[A-Za-z]+|unified=\d+|max-count=\d+|since=[\w.:-]+|until=[\w.:-]+)|-(U\d+|n\d*|\d+|w|b|s|p|M|C))$/;
const SECRET = /\.(key|pem|p12|pfx)$|(^|[/:])(\.env|\.dev\.vars)|(^|[/:])bot\/(config\.json|data|backups)|(^|[/:])\.git(\/|$)/i;
export function problem(command) {
  const c = String(command || '').trim();
  if (!c || /[^\w ./:=@^~,+'"-]/.test(c) || /['"].*['"].*['"].*['"].*['"]/.test(c)) return 'only one plain git command (no ; & | < > $ * [ ] or new lines)';
  const [git, verb, ...args] = c.replace(/['"]/g, '').split(/ +/);
  if (git !== 'git' || !['diff', 'log', 'show', 'status'].includes(verb)) return 'only git diff, git log, git show and git status';
  for (const a of args) {
    if (a === '--') continue;
    if (a.startsWith('-')) { if (!OPTION.test(a)) return `the option ${a} is not on the reviewer's list`; continue; }
    if (/^[/~]|^[A-Za-z]:[/]|(^|\/)\.\.(\/|$)/.test(a)) return `${a} is outside the repo`;
    if (SECRET.test(a)) return `${a} can hold a key or private data`;
  }
  return null;
}

if (process.argv[1] && /reviewer-bash\.mjs$/.test(process.argv[1])) {
  let why;
  try {
    const input = JSON.parse(readFileSync(0, 'utf8'));
    why = problem(input.tool_input.command);
    // outside a repo "git diff a b" compares any two files on disk, tracked or not
    if (!why && spawnSync('git', ['rev-parse', '--is-inside-work-tree'], { cwd: input.cwd || process.cwd(), encoding: 'utf8' }).stdout.trim() !== 'true') why = 'git works only from inside the repo folder here';
  } catch { why = 'the hook could not read its input'; }
  if (why) { process.stderr.write(`Blocked for the reviewer: ${why}. Read the files with Read and Grep; ask the author for the check result.\n`); process.exit(2); }
  process.exit(0);
}
