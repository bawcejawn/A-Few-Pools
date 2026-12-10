'use strict';
// AB-060 (audit round 3): the jobs that push to the stats branch retry their push after a rebase (a collision used
// to lose a day's stats). They keep separate concurrency groups: one shared group would let a newer pending run
// replace the daily pool-stats run (GitHub keeps only one pending run per group); the dependency audit covers every contract folder; CI
// installs exact lockfile versions only.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const WF = path.join(__dirname, '..', '..', '.github', 'workflows');
const read = f => fs.readFileSync(path.join(WF, f), 'utf8');

test('AB-060: every job that pushes to stats retries its push after a rebase, in its own concurrency group', () => {
  const pushers = fs.readdirSync(WF).filter(f => /\.ya?ml$/.test(f) && /push -q origin stats\b/.test(read(f)));
  assert.ok(pushers.length >= 3, 'harness: ' + pushers.join(','));
  for (const f of pushers) {
    const y = read(f);
    assert.match(y, /^concurrency: \{ group: [a-z-]+, cancel-in-progress: false \}/m, f);
    for (const line of y.split('\n').filter(l => /push -q origin stats\b/.test(l))) assert.match(line, /for i in 1 2 3; do git pull -q --rebase origin stats && git push -q origin stats/, f + ': ' + line.trim());
  }
});

test('AB-060: the weekly dependency audit covers every contract folder (found, not listed: sharelock was skipped)', () => {
  assert.match(read('kit-watch.yml'), /for d in bot contracts\/\*\/ tests\/eth integration; do\s*\n\s*d=\$\{d%\/\}/);
  const root = path.join(__dirname, '..', '..', 'contracts');
  const withLock = fs.readdirSync(root).filter((d) => fs.existsSync(path.join(root, d, 'package-lock.json')));
  for (const c of ['baskets', 'votes', 'sharelock', 'pool', 'offers']) assert.ok(withLock.includes(c), c);
});

test('AB-060: CI never uses npm install (exact lockfile versions only)', () => {
  assert.ok(!/npm install\b/.test(read('ci.yml')));
});
