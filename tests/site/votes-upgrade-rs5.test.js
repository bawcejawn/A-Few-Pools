// RUN 5 AB-124 (+ AB-116/AB-123): the repo's path from the LIVE Roadmap votes code (129ef5a9..., set up 2026-12-06) to
// the fixed build, in place. contracts/votes/deploy.js has an upgrade command that runs only over that code, send and
// confirm take votes-upgrade files, and the Owner page has its own announce / cancel / send buttons for Votes with the
// same from-check. deploy.js is read from the source (the site tests run without koilib).
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const root = path.join(__dirname, '..', '..');
const SRC = fs.readFileSync(path.join(root, 'contracts', 'votes', 'deploy.js'), 'utf8');
const JS = fs.readFileSync(path.join(root, 'js', 'pools.js'), 'utf8');
const HTML = fs.readFileSync(path.join(root, 'index.html'), 'utf8');
const LIVE = '129ef5a9cf7d9212b48e3443548718fb303ee8de580cfd948252060bbb659c2f';
const m = SRC.match(/\nfunction announceProblem\(up, wasm, now\) \{[\s\S]*?\n\}\n/);
const announceProblem = new Function('Buffer', `${m && m[0]} return announceProblem;`)(Buffer);
const f = SRC.match(/const UPGRADE_FROM_SHA256 = '([0-9a-f]{64})';\n(const fromCheck = [\s\S]*?\);)\n/);
const fromCheck = new Function(`const UPGRADE_FROM_SHA256 = '${f && f[1]}'; ${f && f[2]} return fromCheck;`)();
const WASM = 'ab'.repeat(32), T = 1700000000000, H = 3600e3;
const b64 = hex => Buffer.from(hex, 'hex').toString('base64url');

test('the rehearsal fixture is exactly the live Votes code, and both deploy.js and the page upgrade only from it', () => {
  assert.strictEqual(crypto.createHash('sha256').update(fs.readFileSync(path.join(root, 'integration', 'fixtures', 'votes-live.wasm'))).digest('hex'), LIVE);
  assert.ok(f, 'deploy.js defines UPGRADE_FROM_SHA256 and fromCheck');
  assert.strictEqual(f[1], LIVE);
  assert.match(JS, new RegExp(`const VOTES_UPGRADE_FROM = '${LIVE}';`));
  assert.strictEqual(fromCheck(LIVE), null);
  assert.match(fromCheck('cd'.repeat(32)), /is not the Roadmap votes code set up on 2026-12-06/);
  assert.match(fromCheck(''), /does not show the live code fingerprint/);
});

test('deploy.js upgrade: from-check, announcement check, owner payer; send and confirm take votes-upgrade files', () => {
  const up = SRC.slice(SRC.indexOf('async function upgrade('), SRC.indexOf('async function status('));
  assert.match(up, /const bad = fromCheck\(v\.live\); if \(bad\) throw/);
  assert.match(up, /const why = announceProblem\(up, wasm, now\); if \(why\) throw/);
  assert.match(up, /options: \{ payer: owner, rcLimit \}/);
  assert.match(up, /what: 'votes-upgrade'/);
  assert.match(SRC, /const isUp = !!\(f && f\.what === 'votes-upgrade'\);/);
  assert.match(SRC, /const why = announceProblem\(up, local, Date\.now\(\)\); if \(why\) no\(why\);/);
  assert.match(SRC, /const bad = fromCheck\(hashHex\(m\.hash\)\); if \(bad\) no\(bad\);/);
  assert.match(SRC, /if \(f\.what === 'votes-upgrade' && isAddr\(f\.contract\)\) return confirmUpgrade\(f, rpc\);/);
  assert.match(SRC, /if \(cmd === 'upgrade'\) return upgrade\(a, b\);/);
});

test('announceProblem: the live code (no allowed_from) opens at once; the fixed code waits 24 hours and must name this build', () => {
  assert.strictEqual(announceProblem({ announced_at: String(T), allowed_until: String(T + 24 * H) }, WASM, T + 1), '');
  const up = { announced_at: String(T), allowed_from: String(T + 24 * H), allowed_until: String(T + 192 * H), code_sha256: b64(WASM) };
  assert.match(announceProblem(up, WASM, T + H), /opens at/);
  assert.match(announceProblem(up, 'cd'.repeat(32), T + 25 * H), /names code abababab/);
  assert.match(announceProblem({ ...up, code_sha256: undefined }, WASM, T + 25 * H), /names no code/);
  assert.strictEqual(announceProblem(up, WASM, T + 25 * H), '');
  assert.match(announceProblem({ announced_at: '0' }, WASM, T), /No upgrade is announced/);
});

test('Owner page: a Roadmap votes upgrade card with its own announce, cancel and send', () => {
  for (const id of ['vtUp', 'vtUpNow', 'vtAnnounce', 'vtCancel', 'vtUpSend', 'vtUpFile']) assert.ok(HTML.includes(`id="${id}"`), id);
  assert.match(JS, /\$\('vtUp'\)\.hidden = !CFG\.votes;/);
  assert.match(JS, /op\(vtC\(\), 'announce_upgrade', \{ code_sha256: b64url\(VOTES_WASM_SHA256\), authorizes_call_contract: true, authorizes_transaction_application: true, authorizes_upload_contract: true \}\)/);
  assert.match(JS, /op\(vtC\(\), 'cancel_upgrade', \{\}\)/);
  assert.match(JS, /doSendPrepared\(fo, VOTES_TARGET\(\)\)/);
  assert.match(JS, /kinds: \['votes-upgrade'\], wasm: VOTES_WASM_SHA256/);
});

test('the page sends a prepared Baskets or Votes upgrade only inside the window, from allowed_from (24 hours later on the fixed code)', () => {
  const src = JS.match(/function upWindowOpen\(up, now = Date\.now\(\)\) \{[\s\S]*?\n  \}/);
  assert.ok(src);
  const open = new Function(`${src[0]} return upWindowOpen;`)();
  assert.strictEqual(open({ announced_at: String(T), allowed_until: String(T + 24 * H) }, T + 1), true, 'live code: at once');
  assert.strictEqual(open({ announced_at: String(T), allowed_from: String(T + 24 * H), allowed_until: String(T + 192 * H) }, T + H), false, 'fixed code: not before 24 hours');
  assert.strictEqual(open({ announced_at: String(T), allowed_from: String(T + 24 * H), allowed_until: String(T + 192 * H) }, T + 25 * H), true);
  assert.strictEqual(open({ announced_at: String(T), allowed_until: String(T + 24 * H) }, T + 25 * H), false, 'closed after allowed_until');
  assert.strictEqual(open({ announced_at: '0' }, T), false);
  assert.match(JS, /window: async \(\) => upWindowOpen\(\(await bkC\(\)\.functions\.get_upgrade\(\)\)\.result \|\| \{\}\)/);
  assert.match(JS, /window: async \(\) => upWindowOpen\(\(await vtC\(\)\.functions\.get_upgrade\(\)\)\.result \|\| \{\}\)/);
});
