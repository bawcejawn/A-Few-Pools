// Audit round 3 proof test for AB-057 (failed on b8b3564; passes since the fix). Offline: fetch is mocked.
//
// Attack (pad the owner wallet's history so new pools never get holder lists): scripts/token-holders.mjs finds the
// tokens of pools made from the Owner panel by reading the OWNER wallet's history from seq 0, oldest first, at most
// 20 pages x 500 = 10,000 entries, with no saved position (scripts/token-holders.mjs:67-84). Anyone can add entries
// to the owner's history for the price of mana: 1-satoshi KOIN transfers to the owner, pool v4 transfer_shares with
// to = owner (impacted: from, to, pool), add_liquidity with shares_to = owner, Baskets events, etc. Once the owner's
// history is longer than 10,000 entries, every pool created after that is never seen: the holders page silently
// has no list for its tokens, for good. The same class was fixed in js/pool-discovery.js (newest pages first + saved
// position, used by pool-stats.mjs and the bot), but token-holders.mjs still has its own copy of the old reader.
//
// Asserts the SAFE behaviour (fails while the attack works): a pool created after 10,500 junk entries in the owner's
// history still gets its token into holders-index.json. The first test is a harness check (short history) and passes.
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
const KOIN = '19GYjDBVXU7keLbYvMLazsGQn3GTWHjHkK';
const NEW = '1NewTokenAAAAAAAAAAAAAAAAAAAAAAAA'; // the token of a pool the owner creates later

function runHolders(total, createdAt) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'afp-rt-sab-holders-'));
  const created = Buffer.concat([bytesField(1, b58d(NEW)), bytesField(2, b58d(KOIN)), varField(3, 300)]).toString('base64');
  const mock = `
    const TOTAL = ${total}, AT = ${createdAt};
    const ev = { source: ${JSON.stringify(CONTRACT)}, name: 'pool.pool_created_event', data: ${JSON.stringify(created)}, impacted: [${JSON.stringify(OWNER)}] };
    const entry = i => ({ seq_num: String(i), trx: { transaction: { id: '0x' + i.toString(16) }, receipt: { events: i === AT ? [ev] : [] } } });
    globalThis.fetch = async (url, opts = {}) => {
      if (!opts.body) return { ok: false, status: 503, json: async () => ({}) }; // KoinosScan indexer: down
      const { method, params } = JSON.parse(opts.body);
      let result = {};
      if (method === 'account_history.get_account_history') {
        if (params.address === ${JSON.stringify(OWNER)}) {
          const lim = Math.min(Number(params.limit || 500), 500), vals = [];
          if (params.ascending) { for (let i = Number(params.seq_num || 0); i < TOTAL && vals.length < lim; i++) vals.push(entry(i)); }
          else { for (let i = params.seq_num == null ? TOTAL - 1 : Math.min(Number(params.seq_num), TOTAL - 1); i >= 0 && vals.length < lim; i--) vals.push(entry(i)); }
          result = { values: vals };
        } else result = { values: [] }; // token histories: empty
      } else if (method === 'chain.read_contract') result = { result: '' };
      return { ok: true, json: async () => ({ result }) };
    };`;
  const pre = path.join(dir, 'mock.mjs'); fs.writeFileSync(pre, mock);
  const out = path.join(dir, 'out'), state = path.join(dir, 'state');
  const r = spawnSync(process.execPath, ['--import', pathToFileURL(pre).href, path.join('scripts', 'token-holders.mjs')],
    { cwd: ROOT, env: { ...process.env, OUT: out, STATE: state, BUDGET_MIN: '1', TOKENS: '' }, encoding: 'utf8', timeout: 120e3 });
  assert.strictEqual(r.status, 0, r.stderr);
  return JSON.parse(fs.readFileSync(path.join(out, 'holders-index.json'), 'utf8')).map(x => x.token);
}

test('rt-sab-holdersowner harness: a pool created early in a short owner history is found', () => {
  assert.ok(runHolders(100, 50).includes(NEW), 'harness: the reader finds a pool_created_event in a short history');
});

test('rt-sab-holdersowner: a pool created after 10,500 junk entries in the owner history still gets a holder list', () => {
  const tokens = runHolders(10600, 10550);
  assert.ok(tokens.includes(NEW),
    'RT-SAB holdersowner: token-holders.mjs reads only the first 10,000 owner-history entries; anyone who pads the owner\'s history hides every later pool\'s token from the holders page');
});
