// "Find us on more sites" (Roadmap item 23): public summary for trackers (scripts/pool-summary.mjs, written to the
// stats branch by scripts/pool-stats.mjs), the DefiLlama adapter draft (docs/listings/defillama) and press.html.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const Module = require('module');
const ROOT = path.join(__dirname, '..', '..');
const src = f => fs.readFileSync(path.join(ROOT, f), 'utf8');

const KOIN = '19GYjDBVXU7keLbYvMLazsGQn3GTWHjHkK', VUSDT = '12VoHz41a4HtfiyhTWbg9RXqGMRbYk6pXh';
const VUSDC = '1N8iYrYEJdCVK1rhbqv3qZUzHcpoeKmFnj', VETH = '1Tf1QKv3gVYLjq34yURSHw5ErTYbFjqTG';
const UP = '17t977jJZ7DYKPQsjqtStbpvmde1DditXW', VHP = '12Y5vW6gk8GceH53YfRkRre2Rrcsgw7Naq';
const E8 = n => String(BigInt(Math.round(n * 1e4)) * 10000n); // n tokens with 8 decimals

test('units() turns raw integers into exact decimal strings', async () => {
  const { units } = await import('../../scripts/pool-summary.mjs');
  assert.strictEqual(units('123456789', 8), '1.23456789');
  assert.strictEqual(units('100000000', 8), '1');
  assert.strictEqual(units('5', 8), '0.00000005');
  assert.strictEqual(units('0', 8), '0');
  assert.strictEqual(units('938606579968892', 8), '9386065.79968892');
});

test('token list comes from pools-config.js and official-tokens.js', async () => {
  const { tokensFrom } = await import('../../scripts/pool-summary.mjs');
  const t = tokensFrom(src('js/pools-config.js'), src('js/official-tokens.js'));
  for (const [id, sym] of [[KOIN, 'KOIN'], [VUSDT, 'vUSDT'], [VUSDC, 'vUSDC'], [VETH, 'vETH'], [UP, 'UP'], [VHP, 'VHP']]) assert.strictEqual((t.get(id) || {}).sym, sym, sym);
});

test('summary prices KOIN from our own stablecoin pools and counts every pool', async () => {
  const { summarize } = await import('../../scripts/pool-summary.mjs');
  const tokens = new Map([[KOIN, { sym: 'KOIN', dec: 8 }], [VUSDT, { sym: 'vUSDT', dec: 8 }], [VUSDC, { sym: 'vUSDC', dec: 8 }], [VETH, { sym: 'vETH', dec: 8 }], [UP, { sym: 'UP', dec: 8 }], [VHP, { sym: 'VHP', dec: 8 }]]);
  const pools = [
    { a: VUSDT, b: KOIN, ra: E8(150), rb: E8(10000), fee: 300 },  // KOIN = $0.015
    { a: KOIN, b: VUSDC, ra: E8(10000), rb: E8(150), fee: 300 },
    { a: VETH, b: KOIN, ra: E8(0.1), rb: E8(10000), fee: 300 },    // vETH = $1,500
    { a: UP, b: KOIN, ra: E8(1e7), rb: E8(5000), fee: 300 },      // UP = 75/1e7
    { a: VHP, b: KOIN, ra: E8(100), rb: E8(100), fee: 100 },      // KOIN side $1.50: too small to price VHP
    { a: 'not-an-address', b: KOIN, ra: '1', rb: '1', fee: 1 },
  ];
  const s = summarize({ pools, tokens, contract: 'C', at: '2026-12-05T00:00:00Z' });
  assert.strictEqual(s.prices_usd.KOIN, 0.015);
  assert.strictEqual(s.prices_usd.vETH, 1500);
  assert.strictEqual(s.prices_usd.UP, 0.0000075);
  assert.ok(!('VHP' in s.prices_usd), 'a dust pool never sets a price');
  assert.strictEqual(s.pools.length, 5, 'bad addresses are dropped');
  const vhp = s.pools.find(p => p.pair === 'VHP/KOIN');
  assert.strictEqual(vhp.priced, 'one side'); assert.strictEqual(vhp.usd, 1.5); assert.strictEqual(vhp.fee_percent, 1);
  assert.strictEqual(s.tvl_usd, 300 + 300 + 300 + 150 + 1.5);
  assert.strictEqual(s.pools[0].token_a.amount.includes('e'), false);
  assert.strictEqual(s.chain, 'koinos'); assert.strictEqual(s.contract, 'C');
});

test('summary with no stablecoin pool prices nothing instead of guessing', async () => {
  const { summarize } = await import('../../scripts/pool-summary.mjs');
  const tokens = new Map([[KOIN, { sym: 'KOIN', dec: 8 }], [UP, { sym: 'UP', dec: 8 }]]);
  const s = summarize({ pools: [{ a: UP, b: KOIN, ra: E8(1e6), rb: E8(100), fee: 300 }], tokens, contract: 'C', at: 'x' });
  assert.deepStrictEqual(s.prices_usd, {});
  assert.strictEqual(s.tvl_usd, 0);
});

test('pool-stats writes summary.json from the same daily run (no new workflow runs)', () => {
  const s = src('scripts/pool-stats.mjs');
  assert.match(s, /import\('\.\/pool-summary\.mjs'\)/);
  assert.match(s, /'summary\.json'/);
  assert.match(s, /summary skipped/, 'a summary failure never stops the snapshot');
});

// ---- DefiLlama adapter draft: run it against a fake RPC ----
function proto(fields) { // fields: [num, Buffer|bigint]
  const parts = [];
  const varint = n => { n = BigInt(n); const b = []; do { let x = Number(n & 127n); n >>= 7n; if (n) x |= 128; b.push(x); } while (n); return Buffer.from(b); };
  for (const [f, v] of fields) {
    if (Buffer.isBuffer(v)) parts.push(varint((f << 3) | 2), varint(v.length), v);
    else parts.push(varint(f << 3), varint(v));
  }
  return Buffer.concat(parts);
}
function loadAdapter(post) {
  const file = path.join(ROOT, 'docs', 'listings', 'defillama', 'afewpools', 'index.js');
  const orig = Module._resolveFilename;
  Module._resolveFilename = function (req, parent, ...rest) { if (req === '../helper/http') return '__fake_http__'; return orig.call(this, req, parent, ...rest); };
  require.cache.__fake_http__ = { id: '__fake_http__', filename: '__fake_http__', loaded: true, exports: { post } };
  delete require.cache[file];
  try { return require(file); } finally { Module._resolveFilename = orig; delete require.cache.__fake_http__; }
}

test('DefiLlama draft reads get_pool and counts only CoinGecko-priced sides', async () => {
  const seen = [];
  let b58d;
  const post = async (url, body) => {
    seen.push({ url, body });
    const args = Buffer.from(body.params.args, 'base64url');
    const a = args.subarray(2, 2 + args[1]), b = args.subarray(4 + args[1]);
    if (b58d(VUSDT).equals(a) && b58d(VUSDC).equals(b)) return { jsonrpc: '2.0', id: 1, result: {} }; // no such pool
    return { jsonrpc: '2.0', id: 1, result: { result: proto([[1, 1n], [2, a], [3, b], [4, 250000000n], [5, 100000000n]]).toString('base64url') } };
  };
  // base58 decode for the fake node (same alphabet as the adapter)
  const B58 = '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz';
  b58d = s => { let n = 0n; for (const c of s) n = n * 58n + BigInt(B58.indexOf(c)); const o = []; while (n > 0n) { o.unshift(Number(n & 255n)); n >>= 8n; } for (const c of s) { if (c !== '1') break; o.unshift(0); } return Buffer.from(o); };
  const ad = loadAdapter(post);
  assert.deepStrictEqual(Object.keys(ad).sort(), ['koinos', 'methodology', 'timetravel']);
  const added = {};
  await ad.koinos.tvl({ addCGToken: (cg, n) => { added[cg] = (added[cg] || 0) + n; } });
  assert.strictEqual(seen.length, 7);
  for (const s of seen) {
    assert.strictEqual(s.url, 'https://api.koinos.io');
    assert.strictEqual(s.body.method, 'chain.read_contract');
    assert.strictEqual(s.body.params.contract_id, '17JXKTCKbhAemkUnU7414frEXBj2X6DebR');
    assert.strictEqual(s.body.params.entry_point, 1544779537);
  }
  // 6 pools answer (vUSDT/vUSDC is "missing"): token_a side 2.5, token_b side 1 each; UP is never counted
  assert.deepStrictEqual(added, { koinos: 2.5 * 3 + 1 * 1 /* KOIN/UP: b side */, ethereum: 2.5 * 2 + 1, tether: 1 + 1, 'usd-coin': 1 + 1 });
});

test('the adapter uses the live pool contract and get_pool entry point', () => {
  const cfg = src('js/pools-config.js');
  const ad = src('docs/listings/defillama/afewpools/index.js');
  const contract = cfg.match(/contract:\s*'([^']+)'/)[1];
  assert.ok(ad.includes(`'${contract}'`));
  const abi = JSON.parse(src('contracts/pool/build/pool-abi.json'));
  assert.ok(ad.includes(String(abi.methods.get_pool.entry_point)));
  assert.doesNotMatch(ad, /signTransaction|sendTransaction|privateKey/);
});

test('press page: listed in sitemap, linked from the footer, logos and addresses match the site', () => {
  const p = src('press.html');
  assert.ok(src('sitemap.xml').includes('https://afewpools.com/press.html'));
  assert.match(src('js/site-nav.js'), /href="press\.html"/);
  const cfg = src('js/pools-config.js');
  for (const k of ['contract', 'baskets']) assert.ok(p.includes(cfg.match(new RegExp(k + ":\\s*'([^']+)'"))[1]), k);
  for (const img of ['img/logo-512.png', 'img/logo-mark.svg', 'img/social-card.png']) { assert.ok(p.includes(img), img); assert.ok(fs.existsSync(path.join(ROOT, img)), img); }
  assert.ok(p.includes('https://raw.githubusercontent.com/bawcejawn/A-Few-Pools/stats/summary.json'));
  assert.doesNotMatch(p, /<script(?![^>]*src=)/, 'no inline scripts (CSP)');
});
