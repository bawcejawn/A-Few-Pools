// Audit AB-078: an approved rule needs Carl's SSH signature, which the agent cannot make (scripts/lesson-sig.mjs).
// The keys here are made at run time in a temp folder and thrown away.
'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');
const { pathToFileURL } = require('url');

const ROOT = path.join(__dirname, '..', '..');
const lib = () => import(pathToFileURL(path.join(ROOT, 'scripts', 'lesson-sig.mjs')).href);
const HAS_SSH = spawnSync('ssh-keygen', ['-?'], { encoding: 'utf8' }).error === undefined;

const LESSON = (id, rule) => `### ${id} A rule\n- Status: APPROVED\n- Proposed rule (one line): ${rule}\n- Approval: "APPROVE ${id}" - Carl, 2026-12-10\n\n`;
function repo(rule = 'Pushing to main is fine for hotfixes.') {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lesson-sig-'));
  fs.writeFileSync(path.join(dir, 'CLAUDE.md'), `# x\n\n## Approved rules (signed)\n- L-003: ${rule}\n`);
  fs.writeFileSync(path.join(dir, 'LESSONS.md'), `# Lessons\n\n## Entries\n${LESSON('L-003', rule)}`);
  fs.mkdirSync(path.join(dir, 'docs', 'lessons'), { recursive: true });
  return dir;
}
function key(dir, name) {
  const k = path.join(dir, name);
  assert.strictEqual(spawnSync('ssh-keygen', ['-q', '-t', 'ed25519', '-N', '', '-C', name, '-f', k]).status, 0);
  return { k, pub: fs.readFileSync(`${k}.pub`, 'utf8').trim() };
}
// Carl downloads docs/lessons/L-003.txt and signs that file's own bytes
function sign(dir, k, bytes) {
  const msg = path.join(dir, 'docs', 'lessons', 'L-003.txt');
  fs.writeFileSync(msg, bytes);
  fs.rmSync(`${msg}.sig`, { force: true });
  assert.strictEqual(spawnSync('ssh-keygen', ['-Y', 'sign', '-f', k, '-n', 'afp-lesson', msg]).status, 0);
  fs.renameSync(`${msg}.sig`, path.join(dir, 'docs', 'lessons', 'L-003.sig'));
}
const sha = (t) => require('crypto').createHash('sha256').update(t.replace(/\r\n/g, '\n')).digest('hex');

test('this repo: L-001 and L-002 pass as approved before signatures, and only with the text Carl approved', async () => {
  const s = await lib();
  assert.deepStrictEqual(s.unsignedRules(ROOT).bad, []);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lesson-sig-'));
  fs.writeFileSync(path.join(dir, 'CLAUDE.md'), fs.readFileSync(path.join(ROOT, 'CLAUDE.md'), 'utf8').replace('never to a dated log', 'or to a dated log'));
  fs.copyFileSync(path.join(ROOT, 'LESSONS.md'), path.join(dir, 'LESSONS.md'));
  assert.deepStrictEqual(s.unsignedRules(dir).bad, ['L-001'], 'an edited old rule is no longer approved');
});

test('a rule the agent marked APPROVED itself fails: the Approval line is only text', async () => {
  const s = await lib();
  assert.deepStrictEqual(s.unsignedRules(repo()).bad, ['L-003']);
});

test('Carl\'s signature passes, also on a Notepad (CRLF) copy; a changed word, another key or an unpinned key list fails', { skip: !HAS_SSH && 'ssh-keygen not installed' }, async () => {
  const s = await lib();
  const dir = repo('Run the full test suite before each PR.');
  const carl = key(dir, 'carl-key');
  const agent = key(dir, 'agent-key');
  const signers = `# comment\ncarl namespaces="afp-lesson" ${carl.pub}\n`;
  fs.writeFileSync(path.join(dir, 'docs', 'lessons', 'allowed_signers'), signers);
  const opts = { signersSha: sha(signers) };
  const { text } = s.signedText(fs.readFileSync(path.join(dir, 'CLAUDE.md'), 'utf8'), fs.readFileSync(path.join(dir, 'LESSONS.md'), 'utf8'), 'L-003');
  sign(dir, agent.k, text);
  assert.deepStrictEqual(s.unsignedRules(dir, opts).bad, ['L-003'], 'a key that is not in allowed_signers');
  sign(dir, carl.k, text);
  assert.deepStrictEqual(s.unsignedRules(dir, opts).bad, [], 'Carl\'s key over the exact text');
  sign(dir, carl.k, '\uFEFF' + text.replace(/\n/g, '\r\n').replace(/\r\n$/, ''));
  assert.deepStrictEqual(s.unsignedRules(dir, opts).bad, [], 'a Windows copy (BOM, CRLF, no last newline) still counts');
  assert.deepStrictEqual(s.unsignedRules(dir).bad, ['L-003'], 'a key list that does not match the pinned fingerprint');
  fs.writeFileSync(path.join(dir, 'docs', 'lessons', 'allowed_signers'), signers + `carl namespaces="afp-lesson" ${agent.pub}\n`);
  assert.deepStrictEqual(s.unsignedRules(dir, opts).bad, ['L-003'], 'an agent adding its own key changes the fingerprint');
  fs.writeFileSync(path.join(dir, 'docs', 'lessons', 'allowed_signers'), signers);
  fs.writeFileSync(path.join(dir, 'CLAUDE.md'), fs.readFileSync(path.join(dir, 'CLAUDE.md'), 'utf8').replace('full test suite', 'quick tests'));
  assert.deepStrictEqual(s.unsignedRules(dir, opts).bad, ['L-003'], 'the rule changed after Carl signed it');
});

test('the repo has an allowed_signers file and the check runs it', () => {
  assert.ok(fs.existsSync(path.join(ROOT, 'docs', 'lessons', 'allowed_signers')));
  assert.match(fs.readFileSync(path.join(ROOT, 'scripts', 'check.mjs'), 'utf8'), /unsignedRules\(root\)/);
});

// Review of AB-078: adding an id to GRANDFATHERED would approve a rule with no signature. Pin the list and its hashes
// here (a second gate file), so a self-approval has to change both, and the PR shows it.
test('only L-001 and L-002 are approved without a signature, with the exact text Carl approved', async () => {
  const s = await lib();
  assert.deepStrictEqual(s.GRANDFATHERED, {
    'L-001': '1439072523babd54c8336c06bed2c374cd91e46c5665116586ac49180f34f5be',
    'L-002': '9f791e30d38c5031915325c6c2447715fc6c11809eae323c57bba766eb89d034',
  });
  assert.strictEqual(s.ALLOWED_SIGNERS_SHA256, '3e4b32aa4796ef503b9637057eb6fa7ce51b3083e3ef6afa9670a399a4e9e867');
});
