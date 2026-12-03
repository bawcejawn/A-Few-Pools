// The repo is public but not open source: LICENSE says all rights reserved, every package.json says
// "UNLICENSED" (npm's word for "no permission to use"), and every third-party license file we ship is still
// named in LICENSE so its own terms are kept. Uses `git ls-files`, so it needs a git clone and checks committed files.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');
const ROOT = path.join(__dirname, '..', '..');
const LICENSE = fs.readFileSync(path.join(ROOT, 'LICENSE'), 'utf8');
const tracked = execFileSync('git', ['ls-files'], { cwd: ROOT, encoding: 'utf8' }).split('\n').filter(Boolean);

test('LICENSE is all rights reserved and not open source', () => {
  assert.match(LICENSE, /All Rights Reserved/i);
  assert.match(LICENSE, /NOT AN OPEN-SOURCE LICENSE/);
  assert.match(LICENSE, /prior written permission/);
});

test('every package.json says UNLICENSED and private', () => {
  const pkgs = tracked.filter(f => /(^|\/)package\.json$/.test(f));
  assert.ok(pkgs.length >= 1);
  for (const f of pkgs) {
    const j = JSON.parse(fs.readFileSync(path.join(ROOT, f), 'utf8'));
    assert.strictEqual(j.license, 'UNLICENSED', f);
    assert.strictEqual(j.private, true, f);
  }
});

test('every shipped third-party license file is listed in LICENSE', () => {
  const lic = tracked.filter(f => f !== 'LICENSE' && /(^|\/)LICENSE[^/]*$/.test(f));
  assert.ok(lic.length >= 5);
  for (const f of lic) assert.ok(LICENSE.includes(f), `${f} not named in LICENSE`);
});

test('README says the code is not open source', () => {
  assert.match(fs.readFileSync(path.join(ROOT, 'README.md'), 'utf8'), /Not open source\. All rights reserved\./);
});

test('Terms of Use do not call the code open software', () => {
  const terms = fs.readFileSync(path.join(ROOT, 'terms.html'), 'utf8');
  assert.doesNotMatch(terms, /\bopen[- ]?source\b|open software/i);
  assert.match(terms, /free-to-use software/);
});

test('no first-party source file claims an open-source license', () => {
  const ours = tracked.filter(f => /\.(ts|js|mjs)$/.test(f) && !/^vendor\//.test(f) && !/(^|\/)node_modules\//.test(f));
  for (const f of ours) {
    const head = fs.readFileSync(path.join(ROOT, f), 'utf8').slice(0, 300);
    assert.doesNotMatch(head, /SPDX-License-Identifier:\s*(MIT|Apache|BSD|GPL|ISC)/i, f);
  }
});
