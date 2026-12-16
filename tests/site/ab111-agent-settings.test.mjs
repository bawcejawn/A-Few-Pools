// Adopted from the 15 Dec 2026 Audit Bot run (main 1f8ec10) together with its fix (AB-111/AB-082).
// Audit Bot (afp-infra), A-Few-Pools 1f8ec10, fix check of AB-082 / AB-061 / AB-078 (.claude/settings.json, PR 291).
// Project ".". Static reads only.
//   S1 no deny rule covers GitHub MCP write tools (merge a PR, push files, write a file on main). CLAUDE.md:41 and
//      review-pr.md:9 make the agent paste the gate result into the PR while `gh pr comment` is denied, i.e. through
//      a non-Bash tool the deny list never mentions.                                             fixed (AB-111)
//   S2 files that steer every later agent or every user's browser are not "ask": sw.js (service worker controls
//      all site fetches), the CSP-carrying *.html pages, AGENTS.md, .cursor/**, docs/ai/**.  fixed (AB-111; STATUS.md and TASKS.md stay prompt-free: every task edits them)
// Asserts the SAFE behaviour.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

const s = JSON.parse(fs.readFileSync(new URL('../../.claude/settings.json', import.meta.url), 'utf8'));
const deny = s.permissions.deny || [];
const ask = s.permissions.ask || [];

test('S1 GitHub MCP tools that merge or write to the repo are denied', () => {
  const covered = (tool) => deny.some((r) => r === tool || r === 'mcp__github' || r === 'mcp__github__*' || r === 'mcp__*' || (r.endsWith('*') && tool.startsWith(r.slice(0, -1))));
  const missing = ['mcp__github__merge_pull_request', 'mcp__github__push_files', 'mcp__github__create_or_update_file', 'mcp__github__update_pull_request_branch', 'mcp__github__delete_file'].filter((t) => !covered(t));
  assert.deepEqual(missing, [], 'only Bash/PowerShell forms of merge/push are denied');
});

test('S2 the files that steer later agents or every browser need an ask', () => {
  const has = (...alts) => alts.some((a) => ask.includes(a) || deny.includes(a));
  const missing = [];
  if (!has('Edit(./sw.js)', 'Edit(sw.js)')) missing.push('sw.js');
  if (!has('Edit(./*.html)', 'Edit(*.html)', 'Edit(./**/*.html)')) missing.push('*.html (CSP meta tags, script tags)');
  if (!has('Edit(./AGENTS.md)', 'Edit(AGENTS.md)')) missing.push('AGENTS.md');
  if (!has('Edit(./.cursor/**)', 'Edit(.cursor/**)')) missing.push('.cursor/**');
  if (!has('Edit(./docs/ai/**)', 'Edit(docs/ai/**)')) missing.push('docs/ai/**');
  assert.deepEqual(missing, []);
});

// Added with the fix (AB-111 rest): wrangler (deploys, secrets) is denied in both shells, and every agent doc says
// that only Carl decides a merge-gate --allow.
test('S3 wrangler deploy/secret commands are denied in Bash and PowerShell', () => {
  for (const t of ['Bash', 'PowerShell']) for (const w of ['wrangler*', 'npx wrangler*', '*wrangler deploy*', '*wrangler secret*', '*wrangler pages*'])
    assert.ok(deny.includes(`${t}(${w})`), `${t}(${w})`);
});
test('S4 the agent docs say only Carl decides a merge-gate --allow', () => {
  for (const f of ['CLAUDE.md', 'AGENTS.md', '.claude/commands/review-pr.md', 'docs/ai/checklist-done.md'])
    assert.match(fs.readFileSync(new URL(`../../${f}`, import.meta.url), 'utf8'), /--allow[^\n]{0,40}(yourself|on your own|unless Carl)/, f);
});
