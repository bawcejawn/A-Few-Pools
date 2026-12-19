// RUN 5 AB-116: Baskets v3 (and the fixed Votes) wait 24 hours after an announcement and say so in get_upgrade
// (allowed_from). The upgrade watch keeps that time; for Baskets v2 and older Votes (no allowed_from) the upload is
// allowed at once, so allowed_from falls back to the announcement time. The pool's answer is used as it is.
const test = require('node:test');
const assert = require('node:assert');
const { upgradeView } = require('../src/chain');

test('Baskets v3: allowed_from (24 hours later) is kept', () => {
  const u = upgradeView('baskets', { announced_at: '1000', allowed_from: '86401000', allowed_until: '691201000', code_sha256: 'q83v' });
  assert.strictEqual(u.allowed_from, '86401000');
  assert.strictEqual(u.code_sha256, 'q83v');
});

test('Baskets v2 / older Votes: no allowed_from means at once (the announcement time)', () => {
  assert.strictEqual(upgradeView('baskets', { announced_at: '1000', allowed_until: '86401000' }).allowed_from, '1000');
  assert.strictEqual(upgradeView('votes', { announced_at: '5', allowed_until: '9' }).allowed_from, '5');
});

test('fixed Votes (RUN 5): allowed_from and the named code are kept', () => {
  const u = upgradeView('votes', { announced_at: '1000', allowed_from: '86401000', allowed_until: '691201000', code_sha256: 'q83v' });
  assert.strictEqual(u.allowed_from, '86401000');
  assert.strictEqual(u.code_sha256, 'q83v');
});

test('the pool answer is untouched, and no answer stays no answer', () => {
  const p = { announced_at: '1', allowed_from: '2', allowed_until: '3' };
  assert.strictEqual(upgradeView('pool', p), p);
  assert.strictEqual(upgradeView('baskets', null), null);
});

// RUN 5 review: an announcement email names the code it allows, so Carl can check it is his own build
const fs = require('fs');
const path = require('path');
test('the ANNOUNCED emails (state and on-chain event) show the named code when there is one', () => {
  const src = fs.readFileSync(path.join(__dirname, '..', 'src', 'bot.js'), 'utf8');
  assert.match(src, /st\.named \? ` It names new code \\`\$\{st\.named\}\\`/);
  assert.match(src, /a\.code_sha256 \? ` It names new code \\`\$\{Buffer\.from\(String\(a\.code_sha256\), 'base64url'\)\.toString\('hex'\)\}\\`/);
  const chain = fs.readFileSync(path.join(__dirname, '..', 'src', 'chain.js'), 'utf8');
  assert.match(chain, /named: hex\(u && u\.code_sha256\)/);
});
