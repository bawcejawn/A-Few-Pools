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

// Our own files may only carry our own SPDX tag. Third-party folders keep theirs (listed at the end of LICENSE).
const OUR_SPDX = 'LicenseRef-AFewPools-SourceAvailable';
// Only the exact third-party files are skipped, so a file of ours added to bot/guard or integration/fixtures is still checked.
const THIRD_PARTY = new Set(['contracts/pool/LICENSE-third-party', 'bot/guard/LICENSE', 'bot/guard/bot-guard-abi.json',
  'integration/fixtures/LICENSE-koinosbox', 'integration/fixtures/bot-guard-abi.json', 'integration/fixtures/kcs4-token-abi.json',
  // licenses.html quotes the third-party notices word for word (tests/site/legal-pages.test.js checks each against its file)
  'licenses.html']);
const isThirdParty = f => THIRD_PARTY.has(f) || f.startsWith('vendor/') || /(^|\/)package-lock\.json$/.test(f);
// Every tracked file is read except binaries (wasm, images, fonts, archives).
const BINARY = /\.(wasm|png|jpe?g|gif|ico|webp|svg|woff2?|ttf|zip|pdf)$/i;

test('LICENSE names our SPDX tag', () => {
  assert.ok(LICENSE.includes(`SPDX-License-Identifier: ${OUR_SPDX}`));
});

test('no file of ours claims an open-source license (MIT, Apache, GPL ...)', () => {
  const bad = [];
  for (const f of tracked) {
    if (isThirdParty(f) || BINARY.test(f) || f === 'tests/site/license.test.js') continue;
    const src = fs.readFileSync(path.join(ROOT, f), 'utf8');
    for (const m of src.matchAll(/SPDX-License-Identifier:\s*([^\s*"'`]+)/g)) if (m[1] !== OUR_SPDX) bad.push(`${f}: ${m[1]}`);
  }
  assert.deepStrictEqual(bad, []);
});

test('contract sources start with our copyright header', () => {
  for (const f of ['contracts/pool/assembly/Pool.ts', 'contracts/evil-token/assembly/Evil.ts']) {
    const head = fs.readFileSync(path.join(ROOT, f), 'utf8').split('\n').slice(0, 2).join('\n');
    assert.ok(head.includes(`SPDX-License-Identifier: ${OUR_SPDX}`), f);
    assert.match(head, /Copyright \(c\) 2026 A Few Pools.*All rights reserved/, f);
  }
});

test('libraries compiled into our contract wasm keep their license texts', () => {
  const n = fs.readFileSync(path.join(ROOT, 'contracts/pool/LICENSE-third-party'), 'utf8');
  for (const s of ['Apache License', 'AssemblyScript', '@koinos/sdk-as', '@koinos/proto-as', '@koinos/as-proto', 'koinos-precompiler-as', 'as-bignum'])
    assert.ok(n.includes(s), s);
  assert.ok(LICENSE.includes('contracts/pool/LICENSE-third-party'));
});

// Carl, 2026-12-06: three parts are ALSO released under MIT (LICENSE section 8). Only those, and the files must exist.
test('MIT release covers only the three listed parts, and the files exist', () => {
  const sec = LICENSE.split('8. Parts also released under the MIT License')[1].split('-----')[0];
  for (const f of ['contracts/votes/', 'js/pools-insights.js']) {
    assert.ok(sec.includes(f), f);
    assert.ok(fs.existsSync(path.join(ROOT, f)), f);
  }
  // the KoinCity viewer moved to Koinos Tools on 2026-12-08: its release stays, for the versions in the history
  assert.ok(sec.includes('koincity.html and js/koincity.js, as they were up to December 8, 2026'));
  assert.ok(!/contracts\/pool\/|bot\/|contracts\/baskets\/|js\/swap\.js/.test(sec), 'nothing else is released');
  const mit = fs.readFileSync(path.join(ROOT, 'LICENSE-MIT'), 'utf8');
  assert.match(mit, /^MIT License/);
  assert.match(mit, /ONLY to the files listed in section 8/);
  assert.match(LICENSE, /NOT AN OPEN-SOURCE LICENSE/); // the rest stays all rights reserved
});
