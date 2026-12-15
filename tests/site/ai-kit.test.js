// The AI working kit (AGENTS.md, .cursor/rules, docs/ai, the protect-files hook), harvested 2026-12-15 from the Cursor
// kit in PR 298. Guards: the hook refuses secret files (and input it cannot read); the kit docs copy no contract id or wallet;
// and no tracked file holds a word from the local, untracked .private-words list (the repo is public; the owner is "Carl").
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');
const ROOT = path.join(__dirname, '..', '..');
const HOOK = path.join(ROOT, '.claude', 'hooks', 'protect-files.mjs');
const KIT = ['AGENTS.md', '.cursor/rules/00-project.mdc', '.cursor/rules/10-security.mdc', '.cursor/rules/20-workflow.mdc',
  '.github/pull_request_template.md', '.claude/commands/review-pr.md', 'docs/ai/README.md', 'docs/ai/prompts.md',
  'docs/ai/grok-routines.md', 'docs/ai/checklist-done.md', 'docs/ai/worktrees.md', 'docs/ai/decisions.md', 'docs/ai/architecture.md'];

test('the kit files exist', () => {
  for (const f of KIT) assert.ok(fs.existsSync(path.join(ROOT, f)), f);
  assert.ok(fs.existsSync(HOOK));
});

const run = (input) => spawnSync(process.execPath, [HOOK], { input, encoding: 'utf8' });
const hookOn = (file) => run(JSON.stringify({ tool_name: 'Edit', tool_input: { file_path: file } })).status;

test('the protect-files hook blocks secret files (exit 2) and lets normal files through (exit 0)', () => {
  for (const f of ['.env', 'bot/.env.local', 'C:\\koin-chart\\bot\\bot.key', 'D:/keys/pool-contract.key', 'bot/config.json',
    'BOT/Config.json', 'bot/data/ledger.json', 'bot/backups/x.json', '.dev.vars', 'workers/alerts/.dev.vars', 'certs/a.pem',
    '.git/config', '/home/u/.ssh/id_ed25519', '/home/u/.config/gh/hosts.yml', 'bot/./config.json', 'bot/x/../config.json',
    'bot//config.json', 'bot/bot.key.', 'bot/bot.key ', 'bot/bot.key::$DATA', 'C:/koin/.env:stream', 'C:bot.key', 'c:bot/config.json', 'bot/. /config.json'])
    assert.strictEqual(hookOn(f), 2, f + ' must be blocked');
  for (const f of ['.env.example', 'js/envelope.js', 'docs/ai/prompts.md', '.github/pull_request_template.md',
    'bot/config.example.json', 'bot/package-lock.json', 'contracts/pool/keys.md', '.env.sample', 'C:/Users/x/repo/js/pools.js'])
    assert.strictEqual(hookOn(f), 0, f + ' must stay editable');
});

test('the hook fails closed on input it cannot read, and also covers notebook paths', () => {
  assert.strictEqual(run('not json').status, 2);
  assert.strictEqual(run(JSON.stringify({ tool_input: { notebook_path: 'bot/bot.key' } })).status, 2);
});

test('the exact command in settings.json runs the hook from a shell with CLAUDE_PROJECT_DIR set', (t) => {
  const s = JSON.parse(fs.readFileSync(path.join(ROOT, '.claude', 'settings.json'), 'utf8'));
  const cmd = s.hooks.PreToolUse[0].hooks[0].command;
  const bash = spawnSync('bash', ['-c', 'true']);
  if (bash.status !== 0) return t.skip('no bash here');
  const go = (file) => spawnSync('bash', ['-c', cmd], { input: JSON.stringify({ tool_input: { file_path: file } }),
    env: { ...process.env, CLAUDE_PROJECT_DIR: ROOT }, encoding: 'utf8' }).status;
  assert.strictEqual(go('bot/bot.key'), 2);
  assert.strictEqual(go('README.md'), 0);
});

test('settings run the hook before every edit and deny .env and .pem reads/edits', () => {
  const s = JSON.parse(fs.readFileSync(path.join(ROOT, '.claude', 'settings.json'), 'utf8'));
  const pre = (s.hooks && s.hooks.PreToolUse) || [];
  const h = pre.find((x) => /Edit/.test(x.matcher) && /Write/.test(x.matcher));
  assert.ok(h && h.hooks.some((c) => /protect-files\.mjs/.test(c.command) && /^node /.test(c.command)), 'hook wired with node (no jq needed on Windows)');
  for (const d of ['Read(.env)', 'Read(./.env)', 'Edit(.env)', 'Edit(./.env.*)', 'Read(*.pem)', 'Edit(*.pem)'])
    assert.ok(s.permissions.deny.includes(d), d);
});

test('kit docs copy no contract id, wallet address or Ethereum address', () => {
  for (const f of KIT) {
    const t = fs.readFileSync(path.join(ROOT, f), 'utf8');
    assert.doesNotMatch(t, /\b1[1-9A-HJ-NP-Za-km-z]{32,33}\b/, f + ' has a Koinos address');
    assert.doesNotMatch(t, /\b0x[0-9a-fA-F]{40}\b/, f + ' has an Ethereum address');
  }
});

// Words that must never be in a tracked file (the owner's full name, emails). They live in an UNTRACKED, gitignored
// .private-words file (one per line) on the machines that have it, because writing them here, even hashed, would
// publish them. Without that file this test is skipped.
test('no tracked file contains a word from the local .private-words list', (t) => {
  const list = path.join(ROOT, '.private-words');
  if (!fs.existsSync(list)) return t.skip('no local .private-words file');
  const words = fs.readFileSync(list, 'utf8').split(/\r?\n/).map((w) => w.trim().toLowerCase()).filter((w) => w.length >= 4);
  const r = spawnSync('git', ['ls-files', '-z'], { cwd: ROOT, encoding: 'utf8' });
  if (r.status !== 0) return t.skip('not a git checkout');
  const hits = [];
  for (const f of r.stdout.split('\0').filter(Boolean)) {
    if (/\.(png|jpe?g|gif|webp|ico|wasm|woff2?|ttf|zip|pdf)$/i.test(f)) continue;
    let text; try { text = fs.readFileSync(path.join(ROOT, f), 'utf8').toLowerCase(); } catch { continue; }
    if (words.some((w) => text.includes(w))) hits.push(f);
  }
  assert.deepStrictEqual(hits, [], 'remove the private word (the owner is "Carl")');
});
