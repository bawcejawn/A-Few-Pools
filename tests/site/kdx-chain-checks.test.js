// AB-072: KoinDX API data may only add: the first-deposit start price and the pairs that price a swap are checked
// against the chain (or come only from pairs with KOIN / a $1 token, never from KoinDX's own dollar figure).
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const ROOT = path.join(__dirname, '..', '..');
const src = f => fs.readFileSync(path.join(ROOT, f), 'utf8');

function loadMarketFn() {
  const s = src('js/pools.js');
  const start = s.indexOf('  async function loadMarket() {');
  const end = s.indexOf('// ---------- any token', start);
  assert.ok(start > 0 && end > start);
  // (js/koindx-pools.js gets the list: the real one, with this test's fetch)
  const run = new Function('T', 'CFG', 'window', 'localStorage',
    'let MARKET = {}, KDX_DONE = false, KDX_RAW = []; const useKdx = () => {}; const slimTok = t => t;\n' + s.slice(start, end) + '\nreturn async () => { await loadMarket(); return MARKET; };');
  const K = require('../../js/koindx-pools.js');
  return (T, CFG, fetch, ls) => run(T, CFG, { AFPKoindx: { pairs: o => K.pairs({ ...o, fetch }) } }, ls);
}
const KOIN = '19GYjDBVXU7keLbYvMLazsGQn3GTWHjHkK', USDT = '12VoHz41a4HtfiyhTWbg9RXqGMRbYk6pXh';
const TKN = '1TKNTKNTKNTKNTKNTKNTKNTKNTKNTKNTKN', JUNK = '1JunkJunkJunkJunkJunkJunkJunkJunk1';
const tk = (id, symbol) => ({ id, symbol, name: symbol, decimals: 8 });

test('the start price of a token comes from its deepest KOIN pair, KOIN from a $1 pair; a junk pair\'s dollar figure is ignored', async () => {
  const CFG = { tokens: [{ sym: 'KOIN', id: KOIN, dec: 8 }, { sym: 'vUSDT', id: USDT, dec: 8, usd: 1 }, { sym: 'TKN', id: TKN, dec: 8 }] };
  const T = Object.fromEntries(CFG.tokens.map(t => [t.sym, t]));
  const pairs = [
    { id: 'p1', token0: tk('koin', 'KOIN'), token1: tk(USDT, 'vUSDT'), reserve0: '100000', reserve1: '10000', reserveUSD: '20000' },
    { id: 'p2', token0: tk(TKN, 'TKN'), token1: tk('koin', 'KOIN'), reserve0: '10000', reserve1: '1000', reserveUSD: '200' },
    { id: 'p3', token0: tk(TKN, 'TKN'), token1: tk(JUNK, 'JUNK'), reserve0: '10', reserve1: '1000000000', reserveUSD: '5000' },
    // a fake "KOIN/USDT" pair against a junk token claiming to be $1 is not a $1 token of the site: ignored
    { id: 'p4', token0: tk('koin', 'KOIN'), token1: tk(JUNK, 'JUNK'), reserve0: '9000000', reserve1: '1', reserveUSD: '99999999' },
  ];
  const fetch = async url => ({ ok: true, json: async () => ({ result: /page=1(\D|$)/.test(String(url)) ? pairs : [] }) });
  const M = await loadMarketFn()(T, CFG, fetch, { setItem() {}, getItem() { return null; } })();
  assert.strictEqual(M.vUSDT, 1);
  assert.ok(Math.abs(M.KOIN - 0.1) < 1e-12, `KOIN ${M.KOIN}`);
  assert.ok(Math.abs(M.TKN - 0.01) < 1e-12, `TKN ${M.TKN}`);
  // no $1 pair at all: no KOIN price, so no start prices from KoinDX (the page falls back to the chain or none)
  const M2 = await loadMarketFn()(T, CFG, async () => ({ ok: true, json: async () => ({ result: [pairs[1], pairs[2]] }) }), { setItem() {}, getItem() { return null; } })();
  assert.strictEqual(M2.KOIN, 0); assert.strictEqual(M2.TKN, 0);
});

test('the first-deposit fill and the far-from-market warning use the chain-read price; the list price needs the median KOIN price', () => {
  const s = src('js/pools.js');
  // AB-112: the fill and the warning use KOIN prices read from the chain (chainRatio), never pxOf's KoinDX list fallback
  assert.match(s, /const pa = pxOf\(s\.p\.A\), pb = pxOf\(s\.p\.B\), ref = chainRatio\(s\.p\.A, s\.p\.B\);\s*if \(s\.first && ref > 0\)/);
  assert.match(s, /try \{ await loadChainKoin\(\); \} catch \(e\) \{[^}]*\}\s*const ref = chainRatio\(s\.p\.A, s\.p\.B\);/);
  // run mkt(): the KoinDX ratio to KOIN, rescaled to the on-chain median KOIN price; nothing without that median
  const code = s.slice(s.indexOf('  const mkt = sym => {'), s.indexOf('  };', s.indexOf('  const mkt = sym => {')) + 4);
  const run = (KOIN_USD) => new Function('T', 'MARKET', 'MARKET_KOINPX', 'KOIN_USD', code + '\nreturn mkt;')({ KOIN: {}, TKN: {}, vUSDT: { usd: 1 } }, { KOIN: 0.5, TKN: 0.05, vUSDT: 1 }, 0.5, KOIN_USD);
  assert.ok(Math.abs(run(0.1)('TKN') - 0.01) < 1e-12, 'TKN is 0.1 KOIN on KoinDX; KOIN is $0.10 on chain: $0.01');
  assert.strictEqual(run(0.1)('KOIN'), 0.1);
  assert.strictEqual(run(0.1)('vUSDT'), 1);
  assert.strictEqual(run(0)('TKN'), 0, 'no median KOIN price: no list price (one KoinDX pool can not set it)');
});

test('route.js: a pair whose own tokens differ, or that can not be checked, is not priced on the API reserves', async () => {
  const s = src('js/route.js');
  const from = s.indexOf('  const pbDec = buf =>');
  const code = s.slice(from, s.indexOf('// ---------- exact Ethereum quotes'));
  const { Signer, utils } = (() => { globalThis.window = globalThis; globalThis.self = globalThis; require('../../vendor/koilib-9.4.1.min.js'); return globalThis; })();
  const A1 = Signer.fromSeed('afp-test-route-a').address, B1 = Signer.fromSeed('afp-test-route-b').address, C1 = Signer.fromSeed('afp-test-route-c').address;
  const varint = n => { const o = []; let v = BigInt(n); do { let b = Number(v & 127n); v >>= 7n; if (v) b |= 128; o.push(b); } while (v); return o; };
  const bytesField = (f, b) => [(f << 3) | 2, ...varint(b.length), ...b];
  const b64 = a => Buffer.from(Uint8Array.from(a)).toString('base64');
  const answers = {
    good: { r: b64([16, ...varint(500n * 10n ** 8n), 24, ...varint(700n * 10n ** 8n)]), t: b64([...bytesField(1, utils.decodeBase58(A1)), ...bytesField(2, utils.decodeBase58(B1))]) },
    swapped: { r: b64([16, ...varint(5n), 24, ...varint(7n)]), t: b64([...bytesField(1, utils.decodeBase58(B1)), ...bytesField(2, utils.decodeBase58(A1))]) },
    other: { r: b64([16, ...varint(5n), 24, ...varint(7n)]), t: b64([...bytesField(1, utils.decodeBase58(A1)), ...bytesField(2, utils.decodeBase58(C1))]) },
  };
  class Provider { async call(m, a) { const x = answers[a.contract_id]; if (!x) throw new Error('node down'); return { result: a.entry_point === 0x7d5b5ed7 ? x.t : x.r }; } }
  const verifyKoinos = new Function('Provider', 'CFG', 'utils', 'atob', 'let KPROV = null;\n' + code + '\nreturn verifyKoinos;')(Provider, {}, utils, x => Buffer.from(x, 'base64').toString('binary'));
  const pool = id => ({ venue: 'KoinDX', id, a: A1, b: B1, d0: 8, d1: 8, ra: 1, rb: 999, live: false });
  const ps = ['good', 'swapped', 'other', 'down'].map(pool);
  const n = await verifyKoinos([{ steps: [{ kind: 'swap', chain: 'koinos', hops: ps.map(p => ({ p })) }] }]);
  assert.strictEqual(n, 4, 'every change is counted, so the routes are priced again');
  assert.deepStrictEqual([ps[0].ra, ps[0].rb, ps[0].live], [500, 700, true]);
  for (const p of ps.slice(1)) assert.deepStrictEqual([p.ra, p.rb, p.bad], [0, 0, true], p.id);
});
