// The takeover kit is docs and safety config. It must not copy contract ids or fee wallets
// out of js/pools-config.js, and it must not drop the claude/* push allow.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const ROOT = path.join(__dirname, '..', '..');

const need = [
  'AGENTS.md',
  '.env.example',
  '.github/pull_request_template.md',
  '.claude/hooks/protect-files.sh',
  '.claude/skills/handoff/SKILL.md',
  '.claude/skills/review-pr/SKILL.md',
  '.claude/commands/review-pr.md',
  '.cursor/rules/00-project.mdc',
  '.cursor/rules/10-security.mdc',
  '.cursor/rules/20-workflow.mdc',
  'ai-engine/START-HERE.md',
  'ai-engine/PROJECT-BRIEF.md',
  'ai-engine/HANDOFF.md',
  'ai-engine/TASKS.md',
  'ai-engine/ROADMAP.md',
  'ai-engine/LESSONS-LEARNED.md',
  'ai-engine/SECURITY.md',
  'ai-engine/AUDIT-LOG.md',
  'ai-engine/CHANGELOG.md',
  'ai-engine/DECISIONS.md',
  'ai-engine/NEXT-CHATS.md',
  'ai-engine/docs/WORKTREES.md',
  'ai-engine/evals/CHECKLIST-DONE.md',
  'ai-engine/evals/prompt-evals.md',
  'ai-engine/diagrams/architecture.md',
  'ai-engine/prompts/01-kickoff.md',
  'ai-engine/prompts/02-plan.md',
  'ai-engine/prompts/03-build-loop.md',
  'ai-engine/prompts/04-test.md',
  'ai-engine/prompts/05-review.md',
  'ai-engine/prompts/06-debug.md',
  'ai-engine/prompts/07-handoff-to-another-tool.md',
  'ai-engine/prompts/08-retrospective.md',
  'ai-engine/prompts/09-security-audit.md',
  'ai-engine/prompts/10-token-saving-restart.md',
  'ai-engine/prompts/11-grok-bot-routines.md',
];

function walk(dir, out = []) {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) walk(p, out);
    else out.push(p);
  }
  return out;
}

test('the AI engine files the tools look for are all present', () => {
  const missing = need.filter(f => !fs.existsSync(path.join(ROOT, f)));
  assert.deepStrictEqual(missing, []);
});

test('settings still allow a claude/* push and now deny git merge, without dropping old denies', () => {
  const s = JSON.parse(fs.readFileSync(path.join(ROOT, '.claude/settings.json'), 'utf8'));
  const deny = s.permissions.deny;
  assert.ok(s.permissions.allow.includes('Bash(git push -u origin claude/*)'));
  for (const r of ['Bash(git merge)', 'Bash(git merge *)', 'PowerShell(git merge)', 'PowerShell(git merge *)', 'Read(.env)', 'Read(.env.*)', 'Edit(.env)']) {
    assert.ok(deny.includes(r), r);
  }
  assert.ok(deny.includes('Bash(git push *--force*)'));
  assert.ok(deny.includes('Read(./bot/bot.key)'));
  assert.ok(s.hooks && s.hooks.PreToolUse && s.hooks.PreToolUse.length === 1);
});

test('the protect-files hook names Windows, jq, and the secret paths, and still allows the example env file', () => {
  const hook = fs.readFileSync(path.join(ROOT, '.claude/hooks/protect-files.sh'), 'utf8');
  assert.match(hook, /winget install jqlang\.jq/);
  assert.match(hook, /Git Bash/);
  assert.match(hook, /\.env\.example/);
  for (const p of ['.env', '.key', 'bot/config.json', '.dev.vars']) assert.ok(hook.includes(p), p);
});

test('.gitignore keeps .env ignored and allows .env.example', () => {
  const g = fs.readFileSync(path.join(ROOT, '.gitignore'), 'utf8');
  const env = g.indexOf('\n.env\n');
  const star = g.indexOf('\n.env.*\n');
  const keep = g.indexOf('\n!.env.example\n');
  assert.ok(env !== -1 && star !== -1 && keep !== -1 && star < keep);
});

test('new docs do not repeat a contract id or fee wallet from the pools config', () => {
  const cfg = fs.readFileSync(path.join(ROOT, 'js/pools-config.js'), 'utf8');
  const ids = new Set();
  for (const m of cfg.matchAll(/['"](1[1-9A-HJ-NP-Za-km-z]{20,})['"]/g)) ids.add(m[1]);
  for (const m of cfg.matchAll(/0x[a-fA-F0-9]{40}/g)) ids.add(m[0]);
  assert.ok(ids.size >= 5, 'setup: config should contain several ids');
  const files = [
    path.join(ROOT, 'AGENTS.md'),
    path.join(ROOT, '.env.example'),
    ...walk(path.join(ROOT, 'ai-engine')),
    ...walk(path.join(ROOT, '.cursor')),
    ...walk(path.join(ROOT, '.github')),
  ];
  const hits = [];
  for (const f of files) {
    if (!fs.statSync(f).isFile()) continue;
    const text = fs.readFileSync(f, 'utf8');
    if (/-----BEGIN [A-Z ]*PRIVATE KEY-----/.test(text)) hits.push(path.relative(ROOT, f) + ' private-key block');
    for (const id of ids) if (text.includes(id)) hits.push(path.relative(ROOT, f));
  }
  assert.deepStrictEqual(hits, []);
});
