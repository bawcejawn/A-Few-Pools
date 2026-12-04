// "Check any address" on the Pools page: reads any wallet's pool shares read-only (the pool has no LP tokens),
// reuses the "Your positions" rows, and has a slot in the phone app.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const ROOT = path.join(__dirname, '..', '..');
const src = f => fs.readFileSync(path.join(ROOT, f), 'utf8');

const T = { KOIN: { id: 'koinId', dec: 8 }, vUSDT: { id: 'usdtId', dec: 6 } };
const POOL = { A: 'KOIN', B: 'vUSDT', ra: 1000n * 10n ** 8n, rb: 500n * 10n ** 6n, total: 10000n, fee: 30 };
function load(afp, checksumOk = true) {
  const ctx = { console, setTimeout: () => 0, setInterval: () => 0, AFP_TEST: true,
    utils: { isChecksumAddress: () => checksumOk, encodeBase58: () => '' },
    document: { getElementById: () => null, addEventListener() {}, querySelectorAll: () => [] } };
  ctx.window = ctx; ctx.AFP = afp;
  vm.createContext(ctx);
  vm.runInContext(src('js/pools-insights.js'), ctx, { filename: 'pools-insights.js' });
  return ctx.AFPLookupTest;
}
const fakeAfp = extra => Object.assign({ T, pools: [POOL], fmt: (x, d) => (+x).toFixed(d), fromRaw: (v, d) => Number(v) / 10 ** d,
  usd: x => '$' + x.toFixed(2), pxOf: s => (s === 'KOIN' ? 0.5 : 1), esc: s => String(s) }, extra);

test('only real Koinos addresses are checked', () => {
  const L = load(fakeAfp());
  assert.equal(L.checkAddress(' 1AWBxXXqUyc5Rs1tGr6xkvdoFtLYfUs5yE '), '1AWBxXXqUyc5Rs1tGr6xkvdoFtLYfUs5yE');
  for (const bad of ['', '0x12ab', '1AWBx', '<img src=x>', '1AWBxXXqUyc5Rs1tGr6xkvdoFtLYfUs5y0', null]) assert.equal(L.checkAddress(bad), null, String(bad));
  assert.equal(load(fakeAfp(), false).checkAddress('1AWBxXXqUyc5Rs1tGr6xkvdoFtLYfUs5yE'), null, 'bad checksum is refused');
});

test('a wallet with 10% of the shares holds 10% of each reserve, valued in USD', () => {
  const L = load(fakeAfp());
  const r = L.positionRows([{ p: POOL, mine: 1000n }], {});
  assert.match(r.html, /<td>10\.00%<\/td>/);
  assert.match(r.html, /100\.000000 KOIN<br>50\.000000 vUSDT/);
  assert.equal(r.totAll, 100); // 100 KOIN * $0.5 + 50 vUSDT * $1
});

test('shares are read with the contract\'s read-only get_shares for the typed address; one failed pool is reported, not hidden', async () => {
  const calls = [];
  const pool = { functions: { get_shares: async a => { calls.push(a); if (a.token_a === 'bad') throw new Error('node'); return { result: { value: '1000' } }; } } };
  const L = load(fakeAfp({ pool, T: { ...T, X: { id: 'bad', dec: 8 } } }));
  const r = await L.readShares('1Someone', [POOL, { A: 'X', B: 'KOIN' }]);
  assert.deepEqual(calls[0], { token_a: 'koinId', token_b: 'usdtId', account: '1Someone' });
  assert.equal(r.shares['KOIN/vUSDT'], 1000n);
  assert.deepEqual(r.failed, ['X/KOIN']);
  // read only: the lookup never builds or sends a transaction
  const lookup = src('js/pools-insights.js').split('Check any address (read only)')[1].split('Pool chart')[0];
  assert.ok(!/\b(send|op|ensureConnected|review)\(/.test(lookup.replace(/A\(\)\.(esc|usd)\(/g, '')), 'no signing calls in the lookup');
});

test('the page has the box and the phone app has a slot for it', () => {
  const h = src('index.html');
  assert.match(h, /<section class="sec" id="lookup">[\s\S]*id="lkAddr"[\s\S]*id="lkBody"/);
  const a = src('js/app.js');
  assert.match(a, /\['\.\/#lookup', 'Check an address'/);
  assert.match(a, /h === 'lookup'/);
  const c = src('css/app.css');
  assert.match(c, /body\[data-view=trade\] :is\([^)]*#lookup/);
  assert.match(c, /body\[data-view=pools\] :is\([^)]*#lookup/);
});
