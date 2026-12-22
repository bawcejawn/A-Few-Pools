// RUN 6 AB-212 + AB-219 (deploy side): `deploy.js status` is what Carl reads right after the pool v5 upload, so it must
// show everything that can still take effect later (next owner, fee settings, Share lock, announced code), and nothing
// may be prepared that is too big for the pool's own upload check to read again. The script itself is never run (it
// loads the contract key): its functions are lifted out and run against a fake chain.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const ROOT = path.join(__dirname, '..', '..');
const SRC = fs.readFileSync(path.join(ROOT, 'contracts', 'pool', 'deploy.js'), 'utf8');
const lift = name => { const i = SRC.search(new RegExp(`(async )?function ${name}\\(`)); assert.ok(i > 0, name); return SRC.slice(i, SRC.indexOf('\n}\n', i) + 3); };

const A = '1FkSxrCK6D3ELi2taw8QLgxPMBUnnoxfgy', OWNER = '1AWBxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx', T1 = '12VoHz41a4HtfiyhTWbg9RXqGMRbYk6pXh', T2 = '19dG7aZ6oTVCmTPrLWAd3tbKeyG4jk1bAC';
const LOCAL = 'ab'.repeat(32), b64 = hex => Buffer.from(hex, 'hex').toString('base64url');
async function run(chain = {}, { code = 'new', env = {}, missing = [] } = {}) {
  const out = [], asked = [];
  const base = { get_owner: { value: OWNER }, get_upgrade_delay: {}, get_paused: {}, get_upgrade: {}, get_pending_owner: {}, get_fee_settings: {}, get_guardian: {}, get_share_lock: {}, get_limits: {}, get_pending_fee_settings: {}, get_pending_share_lock: {}, get_token_paused: {}, ...chain };
  const functions = new Proxy({}, { get: (_, n) => async a => { if (n === 'get_token_paused') asked.push(a.token); if (missing.includes(n)) throw new Error('no such entry point'); const v = base[n]; if (v === undefined) throw new Error('unexpected read ' + n); return { result: typeof v === 'function' ? v(a) : v }; } });
  const mk = new Function('Contract', 'Provider', 'verify', 'codeOf', 'poolBooks', 'retry', 'ABI', 'E8', 'isAddr', 'console', 'process', 'Buffer',
    `${lift('status')}; return status;`);
  const status = mk(function () { return { functions }; }, function () {}, async () => ({ local: LOCAL }), async () => code, async () => ({ names: { [T2]: 'TWO' }, pools: [] }),
    f => f(), {}, 1e8, a => /^1[1-9A-HJ-NP-Za-km-z]{25,34}$/.test(a || ''), { log: s => out.push(s) }, { env }, Buffer);
  const r = await status(A, 'http://x'); return { out: out.join('\n'), r, asked };
}
const DAY = 86400000, from = String(Date.now() + DAY), until = String(Date.now() + 8 * DAY);

test('nothing waiting: every line says none and nothing asks for help', async () => {
  const { out, r } = await run();
  for (const l of ['Pending owner: none', 'Paused: no', 'Upgrade announcement: none open', 'Fee settings: off (only the owner can claim)', 'Waiting fee settings: none', 'Waiting Share lock: none', 'Guardian (pause only): none', 'Share lock contract: none', 'Safety limits: off', 'Paused tokens: none']) assert.ok(out.includes(l), l + '\n' + out);
  assert.doesNotMatch(out, /send Claude|Announced code/);
  assert.deepStrictEqual([r.pendingOwner, r.v5.pendingFees, r.v5.pendingLock], ['', false, '']);
});

test('a waiting owner, fee setting and Share lock are each named, and the owner is told to stop', async () => {
  const { out } = await run({ get_pending_owner: { value: T1 }, get_pending_fee_settings: { fee_to: T1, collector: T2, allowed_from: from, allowed_until: until }, get_pending_share_lock: { value: A, allowed_from: from, allowed_until: until } });
  assert.match(out, new RegExp(`Pending owner: ${T1}  <- can take over`));
  assert.match(out, new RegExp(`Waiting fee settings: fee wallet ${T1}, collector ${T2}, can be switched on .* to .*`));
  assert.match(out, new RegExp(`Waiting Share lock: ${A}, can be switched on`));
  assert.match(out, /If you did not set these yourself after the upgrade, stop and send Claude this output/);
});

test('what waits is flagged next to an upgrade announcement too, and an expired one says so', async () => {
  const w = { get_pending_fee_settings: { fee_to: T1, collector: T1, allowed_from: from, allowed_until: until }, get_upgrade: { announced_at: String(Date.now() - 1000), allowed_from: from, allowed_until: until, code_sha256: b64(LOCAL) } };
  assert.match((await run(w)).out, /If you did not set these yourself/);
  const old = String(Date.now() - DAY);
  assert.match((await run({ get_pending_fee_settings: { fee_to: T1, collector: T1, allowed_from: '1000', allowed_until: old } })).out, /Waiting fee settings: .*expired .* \(it can't be switched on any more\)/);
});

test('the announced code is compared with this build', async () => {
  const open = sha => ({ get_upgrade: { announced_at: String(Date.now() - 1000), allowed_from: from, allowed_until: until, ...(sha ? { code_sha256: b64(sha) } : {}) } });
  assert.match((await run(open(LOCAL))).out, new RegExp(`Announced code: ${LOCAL}  MATCHES BUILD`));
  assert.match((await run(open('cd'.repeat(32)))).out, /DIFFERENT from this build  <- stop/);
  assert.match((await run(open(''))).out, /Announced code: not named/);
});

test('the pause check also asks tokens without a pool: the known ones and POOL_TOKENS', async () => {
  const { out, asked } = await run({ get_token_paused: a => ({ value: a.token === T1 }) }, { env: { POOL_TOKENS: `${T1},junk` } });
  assert.deepStrictEqual(asked.sort(), [T1, T2].sort());
  assert.match(out, /Paused tokens: 12VoHz41/);
});

test('pool v4 (no v5 reads): no v5 lines and no error; on v5 a failed read is said out loud', async () => {
  const missing = ['get_guardian', 'get_share_lock', 'get_limits', 'get_pending_fee_settings', 'get_pending_share_lock', 'get_token_paused'];
  assert.doesNotMatch((await run({}, { code: 'v4', missing })).out, /Could not read|Waiting/);
  assert.match((await run({}, { missing: ['get_pending_fee_settings'] })).out, /Could not read the v5 switches \(guardian, Share lock, waiting changes/);
});

test('an upload that is too big is refused before anything is signed, and every contract is far below the limit', () => {
  const max = Number((SRC.match(/const MAX_UPLOAD = (\d+) \* 1024;/) || [])[1]) * 1024;
  assert.ok(max > 0 && max <= 400 * 1024, 'limit well under the 512 KB buffer');
  assert.match(fs.readFileSync(path.join(ROOT, 'contracts', 'pool', 'assembly', 'Pool.ts'), 'utf8'), /BIG_BUFFER[^\n]*= (512 \* 1024|524288)/);
  const size = new Function('fs', 'WASM', 'ABI', 'MAX_UPLOAD', 'Buffer', `${lift('uploadSize')}; return uploadSize;`)(fs, '', {}, max, Buffer);
  assert.strictEqual(size(Buffer.alloc(100), {}), 102);
  assert.throws(() => size(Buffer.alloc(max), {}), /too big to upload safely.*Nothing was prepared/);
  const pf = lift('prepareFile'); assert.ok(pf.indexOf('uploadSize()') > 0 && pf.indexOf('uploadSize()') < pf.indexOf('new Transaction('));
  for (const c of fs.readdirSync(path.join(ROOT, 'contracts'))) {
    const rel = path.join(ROOT, 'contracts', c, 'build', 'release'); if (!fs.existsSync(rel)) continue;
    const abi = fs.readdirSync(path.join(ROOT, 'contracts', c, 'build')).filter(x => x.endsWith('-abi.json')).reduce((n, x) => n + fs.statSync(path.join(ROOT, 'contracts', c, 'build', x)).size, 0);
    for (const w of fs.readdirSync(rel).filter(x => x.endsWith('.wasm'))) assert.ok(fs.statSync(path.join(rel, w)).size + abi < max, `${c}/${w}`);
  }
});
