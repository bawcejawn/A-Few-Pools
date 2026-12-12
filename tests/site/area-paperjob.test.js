'use strict';
// Audit round 3 proof test for AB-051 (failed on b8b3564; passes since the fix).
// Audit fix-check (area H, AB-029 cheap bypass). bot-paper.yml now installs with `npm ci --ignore-scripts`, but the
// same job then RUNS the bot (`node src/index.js`), which loads koilib and its dependency tree, while the job holds
// contents:write + actions:write. Dependency code that runs at require time does not need install scripts: it can
// write .git/hooks/* or `git config --global url.<x>.insteadOf`, and the later "Save results" step (git checkout /
// commit / push with GH_TOKEN in its env) then hands it the write token (push to main = the live site).
// SAFE behaviour asserted: the job that runs third-party code (npm ci / node src/index.js) asks for no write
// permission; pushing to paper-results and re-dispatching happen in a separate job that runs no npm code.
// Static check only (reads the YAML text). ROOT = repo root (runner places this file at <repo>/audit-bot-tests/).
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..', '..');
// bot-paper.yml was removed with GitHub Actions (2026-12-12). The job checks stay for the day a paper-run workflow comes
// back; tests/site/no-host-ci.test.js fails first if one does.
const YML = path.join(ROOT, '.github', 'workflows', 'bot-paper.yml');
const yml = fs.existsSync(YML) ? fs.readFileSync(YML, 'utf8') : null;

// split the `jobs:` block into jobs by their 2-space-indented keys
function jobs(text) {
  const after = text.split(/^jobs:\s*$/m)[1] || '';
  const out = {}; let name = null;
  for (const line of after.split(/\r?\n/)) {
    const m = line.match(/^  ([A-Za-z0-9_-]+):\s*$/);
    if (m) { name = m[1]; out[name] = ''; continue; }
    if (/^\S/.test(line)) break;
    if (name) out[name] += line + '\n';
  }
  return out;
}

test('bot-paper: the job that runs npm dependencies holds no write token', () => {
  if (yml === null) return; // no paper-run workflow exists
  const js = jobs(yml);
  assert.ok(Object.keys(js).length, 'harness: no jobs parsed from bot-paper.yml');
  const runners = Object.entries(js).filter(([, body]) => /node\s+src\/index\.js|npm\s+(ci|install|i)\b/.test(body));
  assert.ok(runners.length, 'harness: no job runs the bot any more (re-check this test)');
  for (const [name, body] of runners) {
    const perm = (body.match(/^\s{4}permissions:\s*(.*)$/m) || [])[1] || '';
    const block = (body.match(/^\s{4}permissions:\s*\n((?:\s{6}.*\n)*)/m) || [])[1] || '';
    assert.ok(!/write/.test(perm + block),
      `RISK: job "${name}" runs third-party npm code (koilib tree) and holds a write token: ${perm.trim() || block.trim()}. ` +
      'Split it: run the paper bot with permissions {} and upload-artifact; push/re-dispatch in a second job that runs no npm code.');
    assert.ok(!/GH_TOKEN|secrets\.GITHUB_TOKEN|github\.token/.test(body),
      `RISK: job "${name}" runs third-party npm code and also uses the GitHub token in a later step`);
  }
});

test('AB-051: pool-stats.mjs reads paper-results with no shell and only run-stamp folder names', () => {
  const src = fs.readFileSync(path.join(ROOT, 'scripts', 'pool-stats.mjs'), 'utf8');
  assert.ok(!/execSync\(/.test(src), 'no execSync (shell) left');
  assert.match(src, /filter\(r => \/\^\[0-9\]\{8\}T\[0-9\]\{4\}Z\$\/\.test\(r\)\)/);
});
test('AB-051: the save job runs no npm code and no checkout of the repo code; git hooks are off', () => {
  if (yml === null) return; // no paper-run workflow exists
  const save = jobs(yml).save || '';
  assert.ok(save, 'a save job exists');
  assert.ok(!/npm |node |actions\/checkout|actions\/setup-node/.test(save));
  assert.match(save, /core\.hooksPath=\/dev\/null/);
});

test('AB-051: the next run starts only after a paper run that succeeded (cancel stops the chain)', () => {
  if (yml === null) return; // no paper-run workflow exists
  assert.match(yml, /if: \$\{\{ needs\.paper\.result == 'success' && github\.event\.inputs\.runs != '0' \}\}/);
});
