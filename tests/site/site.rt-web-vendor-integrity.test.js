'use strict';
// Audit Bot red-team (WEB ATTACKER) test, A Few Pools commit c8f4ead.
// Attack: a swapped vendored library. The site loads vendor/*.js with no Subresource Integrity, and the only pin is
// vendor/SHA256SUMS, which nothing in CI checks. vendor/lightweight-charts-4.1.3.min.js (loaded by index.html:15 and
// vhp.html:14, BEFORE the wallet code, in the same origin as Kondor/WalletConnect/MetaMask flows) is not listed in
// SHA256SUMS at all, so a modified copy (a malicious PR, a compromised update) goes unnoticed.
// Note: hashes are taken over LF-normalised bytes. The pinned hashes match the LF git blobs; a Windows checkout
// with core.autocrlf rewrites the files to CRLF (seen in the audit copy), which would otherwise give false failures.
// Asserts the SAFE behaviour: every vendor script the site can load is pinned and matches. FAILS on current code.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const ROOT = path.join(__dirname, '..', '..');
const sums = {};
for (const line of fs.readFileSync(path.join(ROOT, 'vendor', 'SHA256SUMS'), 'utf8').split(/\r?\n/)) {
  const m = line.match(/^([0-9a-f]{64})\s+\*?(\S+)$/); if (m) sums[m[2].replace(/^\.\//, '')] = m[1];
}
const lf = buf => Buffer.from(buf.toString('latin1').replace(/\r\n/g, '\n'), 'latin1');

// every vendor script referenced by a page or loaded dynamically (pools.js WC_LIB)
const used = new Set(fs.readdirSync(path.join(ROOT, 'vendor')).filter(f => f.endsWith('.js')).map(f => 'vendor/' + f));
for (const f of fs.readdirSync(ROOT).filter(n => n.endsWith('.html'))) {
  for (const m of fs.readFileSync(path.join(ROOT, f), 'utf8').matchAll(/src="(vendor\/[^"?]+)/g)) used.add(m[1]);
}
for (const m of fs.readFileSync(path.join(ROOT, 'js', 'pools.js'), 'utf8').matchAll(/'(vendor\/[^']+\.js)'/g)) used.add(m[1]);

for (const rel of used) {
  test(`attack: ${rel} must be pinned in vendor/SHA256SUMS and match`, () => {
    assert.ok(sums[rel], `ATTACK SURFACE (unpinned library): ${rel} is loaded by the site but not listed in vendor/SHA256SUMS`);
    const h = crypto.createHash('sha256').update(lf(fs.readFileSync(path.join(ROOT, rel)))).digest('hex');
    assert.strictEqual(h, sums[rel], `ATTACK (modified library): ${rel} does not match its pinned hash`);
  });
}
