// Pool stats (pools.html "Pool stats" table) come from the daily snapshot in scripts/pool-stats.mjs. Pools made from
// the Owner panel (KOIN/UP) are not in js/pools-config.js, so the snapshot must find them from the owner wallet's
// history like the pools page does; before this, KOIN/UP said "first snapshot pending" forever.
// Also: alert emails must link to the page that really has the section (vhp.html), not the home page.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');
const { pathToFileURL } = require('url');
const ROOT = path.join(__dirname, '..', '..');

const B58 = '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz';
function b58d(s) { let n = 0n; for (const c of s) n = n * 58n + BigInt(B58.indexOf(c)); const b = []; while (n > 0n) { b.unshift(Number(n & 255n)); n >>= 8n; } for (const c of s) { if (c !== '1') break; b.unshift(0); } return Buffer.from(b); }
const bytesField = (f, buf) => Buffer.concat([Buffer.from([(f << 3) | 2, buf.length]), buf]);
const varField = (f, n) => { const o = [(f << 3) | 0]; let v = BigInt(n); do { let b = Number(v & 127n); v >>= 7n; if (v) b |= 128; o.push(b); } while (v); return Buffer.from(o); };

const cfg = fs.readFileSync(path.join(ROOT, 'js', 'pools-config.js'), 'utf8');
const CONTRACT = cfg.match(/contract:\s*'([^']*)'/)[1];
const OWNER = cfg.match(/owner:\s*'([^']*)'/)[1];
const KOIN = '19GYjDBVXU7keLbYvMLazsGQn3GTWHjHkK', UP = '17t977jJZ7DYKPQsjqtStbpvmde1DditXW', JUNK = '1BoGusTokenXXXXXXXXXXXXXXXXXXXXXX'.replace(/X/g, '2');
const ABI = JSON.parse(fs.readFileSync(path.join(ROOT, 'contracts', 'pool', 'build', 'pool-abi.json'), 'utf8'));

function runSnapshot(extraEvents = [], failUp = false, koindxDown = false, wantStatus = 0) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'afp-stats-'));
  const created = (a, b) => Buffer.concat([bytesField(1, b58d(a)), bytesField(2, b58d(b)), varField(3, 300)]).toString('base64');
  const events = [
    { source: CONTRACT, name: 'pool.pool_created_event', data: created(UP, KOIN) },
    { source: '1SomeOtherContract111111111111111', name: 'pool.pool_created_event', data: created(JUNK, KOIN) }, // not our contract
    ...extraEvents,
  ];
  // the pool reply: exists, token_a, token_b, reserves, fee, shares
  const poolReply = (a, b) => Buffer.concat([varField(1, 1), bytesField(2, b58d(a)), bytesField(3, b58d(b)), varField(4, 5000), varField(5, 7000), varField(6, 300), varField(8, 900)]).toString('base64url');
  const mock = `
    const listed = ${JSON.stringify(poolReply(KOIN, '1Tf1QKv3gVYLjq34yURSHw5ErTYbFjqTG'))}; // every listed pair answers 'exists'
    const pools = { [${JSON.stringify([UP, KOIN].sort().join('/'))}]: ${JSON.stringify(poolReply(UP, KOIN))} };
    const B58 = '${B58}';
    const b58e = buf => { let n = BigInt('0x' + (Buffer.from(buf).toString('hex') || '0')); let s = ''; while (n > 0n) { s = B58[Number(n % 58n)] + s; n /= 58n; } for (const x of buf) { if (x !== 0) break; s = '1' + s; } return s; };
    globalThis.__calls = [];
    globalThis.fetch = async (url, opts = {}) => {
      if (url.includes('koindx.com')) return ${koindxDown} ? { ok: false, status: 502, json: async () => { throw new SyntaxError('Unexpected token < in JSON'); } }
        : { ok: true, status: 200, json: async () => ({ result: [{ id: 'p1', token0: { id: 'a', symbol: 'A' }, token1: { id: 'b', symbol: 'B' }, reserveUSD: '10', volumeUSD: '5', txCount: '2' }] }) };
      const { method, params } = JSON.parse(opts.body);
      let result = {};
      if (method === 'account_history.get_account_history') {
        if (params.address !== ${JSON.stringify(OWNER)}) throw new Error('wrong owner ' + params.address);
        result = { values: [{ seq_num: '3', trx: { receipt: { events: ${JSON.stringify(events)} } } }] };
      } else if (method === 'chain.read_contract' && params.entry_point === ${ABI.methods.get_owner.entry_point}) {
        result = {}; // no answer: the script falls back to the owner in pools-config.js
      } else if (method === 'chain.read_contract' && params.entry_point === ${ABI.methods.get_pool.entry_point}) {
        const a = Buffer.from(params.args, 'base64url'); const A = a.subarray(2, 2 + a[1]); const B = a.subarray(4 + a[1]);
        if (${failUp} && [b58e(A), b58e(B)].includes(${JSON.stringify(UP)})) return { json: async () => ({ error: { message: 'node down' } }) };
        result = { result: pools[[b58e(A), b58e(B)].sort().join('/')] || ([b58e(A), b58e(B)].includes(${JSON.stringify(JUNK)}) ? '' : listed) };
      }
      return { json: async () => ({ result }) };
    };`;
  const pre = path.join(dir, 'mock.mjs'); fs.writeFileSync(pre, mock);
  const r = spawnSync(process.execPath, ['--import', pathToFileURL(pre).href, path.join('scripts', 'pool-stats.mjs')], { cwd: ROOT, env: { ...process.env, STATS_DIR: dir, DRY: '1', SCOUT: '0' }, encoding: 'utf8' });
  assert.strictEqual(r.status, wantStatus, r.stderr + r.stdout);
  const last = fs.readFileSync(path.join(dir, 'pools.jsonl'), 'utf8').trim().split('\n').pop();
  return { snap: JSON.parse(last), dir, out: r.stdout };
}

test('the daily snapshot includes pools the owner made from the Owner panel (KOIN/UP)', () => {
  const { snap, dir } = runSnapshot();
  const keys = snap.pools.map(p => [p.a, p.b].sort().join('/'));
  assert.ok(keys.includes([UP, KOIN].sort().join('/')), 'KOIN/UP missing from the snapshot');
  assert.ok(!keys.some(k => k.includes(JUNK)), 'a pool event from another contract was used');
  const up = snap.pools.find(p => p.a === UP || p.b === UP);
  assert.deepStrictEqual([up.ra, up.rb, up.fee, up.shares], ['5000', '7000', 300, '900']);
  // where the history read got to is kept for the next run
  const st = JSON.parse(fs.readFileSync(path.join(dir, 'discover.json'), 'utf8'));
  assert.strictEqual(st.owner, OWNER);
  assert.ok(st.pairs.some(p => p.includes(UP)));
});

test('a pool event naming a pool the contract does not have is skipped (the contract decides)', () => {
  const ghost = Buffer.concat([bytesField(1, b58d(JUNK)), bytesField(2, b58d(KOIN))]).toString('base64');
  const { snap } = runSnapshot([{ source: CONTRACT, name: 'pool.pool_created_event', data: ghost }]);
  assert.ok(!snap.pools.some(p => p.a === JUNK || p.b === JUNK));
});

test('alert emails link to the page that has the section', () => {
  const s = fs.readFileSync(path.join(ROOT, 'scripts', 'check-alerts.mjs'), 'utf8');
  const site = s.match(/const SITE = '([^']+)'/)[1];
  assert.strictEqual(site, 'https://' + fs.readFileSync(path.join(ROOT, 'CNAME'), 'utf8').trim() + '/');
  const page = s.match(/const PAGE = SITE \+ '([^']+)'/)[1];
  const html = fs.readFileSync(path.join(ROOT, page), 'utf8');
  const anchors = [...s.matchAll(/\$\{PAGE\}#([\w-]+)/g)].map(m => m[1]);
  assert.ok(anchors.includes('crosschain') && anchors.includes('buy'));
  for (const a of anchors) assert.ok(html.includes(`id="${a}"`), `${page} has no #${a}`);
  for (const m of s.matchAll(/\$\{SITE\}([\w.-]+\.html)/g)) assert.ok(fs.existsSync(path.join(ROOT, m[1])), m[1]);
  assert.ok(!/github\.io/.test(s), 'old github.io link (lands on the home page, which has no #crosschain)');
});

test('if a found pool (KOIN/UP) can\'t be read, the listed pools still get their snapshot', () => {
  const { snap } = runSnapshot([], true);
  assert.ok(snap.pools.length > 0, 'listed pools missing');
  assert.ok(!snap.pools.some(p => p.a === UP || p.b === UP));
});

// 2026-12-30: KoinDX's API answered 502, the script crashed (exit 1) and the runner uploaded nothing, so the Pool
// stats table went stale although our own pools were read fine. Now: our snapshot is saved, koindx.jsonl gets no
// made-up line, and the job ends with a warning (exit 10) so the runner shows [WARN] and still uploads.
test('KoinDX down: our own pool snapshot is still saved, no KoinDX line is invented, exit 10 (warning)', () => {
  const { snap, dir, out } = runSnapshot([], false, true, 10);
  assert.ok(snap.pools.some(p => p.a === UP || p.b === UP), 'our pool snapshot missing');
  assert.ok(!fs.existsSync(path.join(dir, 'koindx.jsonl')), 'a KoinDX line was written while KoinDX was down');
  assert.ok(fs.existsSync(path.join(dir, 'summary.json')), 'summary.json missing');
  assert.match(out, /KoinDX pair list NOT read \(https:\/\/api\.koindx\.com\/v2\/pairs answered 502\)/);
});

test('KoinDX up: its pair list is saved and the job ends OK (exit 0)', () => {
  const { dir } = runSnapshot();
  const line = JSON.parse(fs.readFileSync(path.join(dir, 'koindx.jsonl'), 'utf8').trim().split('\n').pop());
  assert.deepStrictEqual(line.pairs, [{ id: 'p1', vol: 5, usd: 10, tx: 2 }]);
});
