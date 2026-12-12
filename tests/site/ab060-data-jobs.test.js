'use strict';
// AB-060 (audit round 3; regressed 2026-12-11 when its checks lived in dead GitHub workflows). The data jobs run on
// Carl's PC jobs runner and upload to Cloudflare R2: they never push to a git branch, so two runs can't collide on one.
// The dependency audit runs in the merge gate (scripts/pr-check.mjs) for every lockfile, contracts found not listed,
// and the gate installs exact lockfile versions only.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const { pathToFileURL } = require('url');
const ROOT = path.join(__dirname, '..', '..');
const read = (f) => fs.readFileSync(path.join(ROOT, f), 'utf8');
const gate = () => import(pathToFileURL(path.join(ROOT, 'scripts', 'pr-check.mjs')).href);

test('AB-060: the data job scripts never push to git', () => {
  for (const f of ['pool-stats.mjs', 'token-holders.mjs', 'market-history.mjs', 'pool-summary.mjs']) {
    if (!fs.existsSync(path.join(ROOT, 'scripts', f))) continue;
    assert.doesNotMatch(read(`scripts/${f}`), /git['",\s]+push|'push'/, f);
  }
});

test('AB-060: the dependency audit covers every lockfile, every contract folder found (not listed)', async () => {
  const g = await gate();
  const dirs = g.AUDIT_DIRS(ROOT);
  for (const d of ['bot', 'contracts/baskets', 'contracts/votes', 'contracts/sharelock', 'contracts/pool', 'contracts/offers', 'tests/eth', 'integration']) assert.ok(dirs.includes(d), d);
  const withLock = fs.readdirSync(path.join(ROOT, 'contracts')).filter((d) => fs.existsSync(path.join(ROOT, 'contracts', d, 'package-lock.json')));
  for (const c of withLock) assert.ok(dirs.includes(`contracts/${c}`), c);
  assert.match(read('scripts/pr-check.mjs'), /\['audit', '--omit=dev', '--audit-level=high'\]/, 'what ships must have no high or critical advisory');
});

test('AB-060: the gate never uses npm install (exact lockfile versions only)', () => {
  assert.doesNotMatch(read('scripts/pr-check.mjs'), /'install'|npm install/);
});
