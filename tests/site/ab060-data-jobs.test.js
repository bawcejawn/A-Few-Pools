'use strict';
// AB-060 (audit round 3): the jobs that push to the stats branch share one concurrency group and retry their push
// after a rebase (a collision used to lose a day's stats); the dependency audit covers every contract folder; CI
// installs exact lockfile versions only.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const WF = path.join(__dirname, '..', '..', '.github', 'workflows');
const read = f => fs.readFileSync(path.join(WF, f), 'utf8');

test('AB-060: every job that pushes to stats is in the stats-branch group and retries its push', () => {
  const pushers = fs.readdirSync(WF).filter(f => /\.ya?ml$/.test(f) && /push -q origin stats\b/.test(read(f)));
  assert.ok(pushers.length >= 3, 'harness: ' + pushers.join(','));
  for (const f of pushers) {
    const y = read(f);
    assert.match(y, /^concurrency: \{ group: stats-branch, cancel-in-progress: false \}/m, f);
    for (const line of y.split('\n').filter(l => /push -q origin stats\b/.test(l))) assert.match(line, /for i in 1 2 3; do git pull -q --rebase origin stats && git push -q origin stats/, f + ': ' + line.trim());
  }
});

test('AB-060: the weekly dependency audit covers the Baskets and Votes contracts', () => {
  assert.match(read('kit-watch.yml'), /for d in [^;]*contracts\/baskets[^;]*contracts\/votes/);
});

test('AB-060: CI never uses npm install (exact lockfile versions only)', () => {
  assert.ok(!/npm install\b/.test(read('ci.yml')));
});
