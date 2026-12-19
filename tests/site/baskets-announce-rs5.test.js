// RUN 5 (AB-116/AB-123) on the Baskets deploy script and Owner page: an announcement of Baskets v3 names the code and
// opens the upload only 24 hours later. deploy.js refuses to prepare or send an upload before allowed_from or of other
// code than the announced one; it still works over the running v2 (no code named, no allowed_from). The function is
// read from the source (the site tests run without koilib) and run against fake announcements.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');

const root = path.join(__dirname, '..', '..');
const SRC = fs.readFileSync(path.join(root, 'contracts', 'baskets', 'deploy.js'), 'utf8');
const m = SRC.match(/\nfunction announceProblem\(up, wasm, now\) \{[\s\S]*?\n\}\n/);
const announceProblem = new Function('Buffer', `${m && m[0]} return announceProblem;`)(Buffer);
const WASM = 'ab'.repeat(32), OTHER = 'cd'.repeat(32), T = 1700000000000, H = 3600e3;
const b64 = hex => Buffer.from(hex, 'hex').toString('base64url');

test('setup: deploy.js defines announceProblem and uses it in upgrade (prepare) and send', () => {
  assert.ok(m, 'announceProblem found');
  assert.strictEqual((SRC.match(/const why = announceProblem\(up, (wasm|local), (now|Date\.now\(\))\)/g) || []).length, 2);
});

test('v3: refused before allowed_from, after allowed_until, and for other code; allowed in the window for this build', () => {
  const up = { announced_at: String(T), allowed_from: String(T + 24 * H), allowed_until: String(T + 192 * H), code_sha256: b64(WASM) };
  assert.match(announceProblem(up, WASM, T + H), /opens at/);
  assert.match(announceProblem(up, WASM, T + 193 * H), /closed/);
  assert.match(announceProblem(up, OTHER, T + 25 * H), /names code abababab/);
  assert.strictEqual(announceProblem(up, WASM, T + 25 * H), '');
  assert.match(announceProblem({ ...up, code_sha256: undefined }, WASM, T + 25 * H), /names no code/);
});

test('v2 (running today): no code named and no allowed_from, open at once within 24 hours; nothing announced refused', () => {
  assert.strictEqual(announceProblem({ announced_at: String(T), allowed_until: String(T + 24 * H) }, WASM, T + 1), '');
  assert.match(announceProblem({ announced_at: '0' }, WASM, T), /No upgrade is announced/);
});

test('the Owner page announces Baskets with this build\'s sha256 and all three flags', () => {
  const pools = fs.readFileSync(path.join(root, 'js', 'pools.js'), 'utf8');
  assert.match(pools, /op\(bkC\(\), 'announce_upgrade', \{ code_sha256: b64url\(BASKETS_WASM_SHA256\), authorizes_call_contract: true, authorizes_transaction_application: true, authorizes_upload_contract: true \}\)/);
});
