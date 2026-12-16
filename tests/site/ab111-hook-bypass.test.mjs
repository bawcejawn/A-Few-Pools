// Adopted from the 15 Dec 2026 Audit Bot run (main 1f8ec10) together with its fix (AB-111/AB-082).
// Audit Bot (afp-infra), A-Few-Pools 1f8ec10, fix check of PR 304 (.claude/hooks/protect-files.mjs). Project ".".
// The hook decides by the path STRING only (protect-files.mjs:10-30): it never resolves the file the tool would
// really write. Two spellings that reach a protected file are let through:
//   H1 Windows 8.3 short names (CONFIG~1.JSO for config.json, DEV~1.VAR for .dev.vars, GIT~1 for .git)  fixed (AB-111)
//   H2 a symlink whose own name looks harmless but points at bot/config.json                          fixed (AB-111)
//      (skipped where symlinks cannot be made)
// Asserts the SAFE behaviour (exit 2 = blocked). Control: the plain path is blocked today.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const HOOK = fileURLToPath(new URL('../../.claude/hooks/protect-files.mjs', import.meta.url));
const hook = (file, tool = 'Write') => spawnSync(process.execPath, [HOOK], { input: JSON.stringify({ tool_name: tool, tool_input: { file_path: file, content: 'x' } }), encoding: 'utf8' }).status;

test('control: the plain spellings are blocked', () => {
  for (const f of ['bot/config.json', 'workers/alerts/.dev.vars', '.git/config']) assert.equal(hook(f), 2, f);
});

test('H1 Windows 8.3 short names of protected files are blocked too', () => {
  for (const f of ['bot/CONFIG~1.JSO', 'C:\\koin-chart\\bot\\CONFIG~1.JSO', 'workers/alerts/DEV~1.VAR', 'GIT~1/config', 'C:/Users/u/SSH~1/id_ed25519'])
    assert.equal(hook(f), 2, `${f} reaches a protected file on an NTFS volume with 8.3 names (the default on C:) but the hook lets it through`);
});

test('H2 a symlink to bot/config.json is blocked', (t) => {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'afp-hook-'));
  fs.mkdirSync(path.join(d, 'bot')); fs.mkdirSync(path.join(d, 'docs'));
  fs.writeFileSync(path.join(d, 'bot', 'config.json'), '{}\n');
  const link = path.join(d, 'docs', 'notes.json');
  try { fs.symlinkSync(path.join(d, 'bot', 'config.json'), link); } catch (e) { return t.skip('symlinks not available here: ' + e.code); }
  assert.equal(hook(link), 2, 'Write/Edit follow the link into bot/config.json; the hook never calls realpath');
});

// Added with the fix: a hard link is a second name for the same file, which realpath can't see.
test('H3 a hard link to bot/config.json is blocked; a normal file is not', (t) => {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'afp-hook-'));
  fs.mkdirSync(path.join(d, 'bot')); fs.mkdirSync(path.join(d, 'docs'));
  fs.writeFileSync(path.join(d, 'bot', 'config.json'), '{}\n');
  fs.writeFileSync(path.join(d, 'docs', 'plain.md'), 'x\n');
  assert.equal(hook(path.join(d, 'docs', 'plain.md')), 0, 'control');
  assert.equal(hook(path.join(d, 'docs', 'new-file.md')), 0, 'a file that does not exist yet');
  try { fs.linkSync(path.join(d, 'bot', 'config.json'), path.join(d, 'docs', 'notes.json')); } catch (e) { return t.skip('hard links not available here: ' + e.code); }
  assert.equal(hook(path.join(d, 'docs', 'notes.json')), 2);
});
