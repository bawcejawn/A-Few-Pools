// 2026-12-03: a provider pulled ~99% of the KoinDX KOIN/vUSDT pool (about $10,000 down to $77), a $4 sale then moved
// KOIN's price there from 0.0152 to 0.0126, and our bot closed the gap 5 seconds later. The site showed a "crash"
// (it read KOIN's USD price from that one pool) and nowhere showed the bot's trades. These tests pin both fixes:
// js/koinprice.js (now: liquidity-weighted median of the KOIN pools, 2026-12-04) and js/bottrades.js (the bot's trades from its on-chain history).
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const ROOT = path.join(__dirname, '..', '..');
require('../../js/koinprice.js');
require('../../js/bottrades.js');
const { KoinPrice, BotTrades } = globalThis;

const KOIN = '19GYjDBVXU7keLbYvMLazsGQn3GTWHjHkK', VUSDT = '12VoHz41a4HtfiyhTWbg9RXqGMRbYk6pXh', VUSDC = '1N8iYrYEJdCVK1rhbqv3qZUzHcpoeKmFnj';
const VETH = '1Tf1QKv3gVYLjq34yURSHw5ErTYbFjqTG', VHP = '12Y5vW6gk8GceH53YfRkRre2Rrcsgw7Naq';
const USDT_POOL = '1E8AjPZxKLJGFouXtNNkPcYxAgsTh4AUTN', USDC_POOL = '19ygpmxRiM9zU7yiVc9wnbtHEK4Aa6s2gL';
const ETH_POOL = '1PWto4ZxqG9HMiBLzesRUiBULuzosKexsg', OWN = KoinPrice.OWN;
// whole-token reserves as read from the chain on 2026-12-04 (KoinDX pairs + A Few Pools pools)
const DEC04 = () => [
  { id: USDT_POOL, label: 'KoinDX KOIN/vUSDT', a: KOIN, b: VUSDT, ra: 2484.79, rb: 39.21 },
  { id: USDC_POOL, label: 'KoinDX KOIN/vUSDC', a: KOIN, b: VUSDC, ra: 15163.10, rb: 240.50 },
  { id: ETH_POOL, label: 'KoinDX KOIN/vETH', a: KOIN, b: VETH, ra: 42698.0, rb: 0.34417 },
  { id: 'own-kt', label: 'A Few Pools KOIN/vUSDT', a: VUSDT, b: KOIN, ra: 155.23, rb: 10178.13 },
  { id: 'own-kc', label: 'A Few Pools KOIN/vUSDC', a: KOIN, b: VUSDC, ra: 11814.76, rb: 182.70 },
  { id: 'own-ke', label: 'A Few Pools KOIN/vETH', a: VETH, b: KOIN, ra: 0.089154, rb: 11374.08 },
  { id: 'own-et', label: 'A Few Pools vETH/vUSDT', a: VETH, b: VUSDT, ra: 0.03977, rb: 76.63 },
  { id: 'own-ec', label: 'A Few Pools vETH/vUSDC', a: VETH, b: VUSDC, ra: 0.042095, rb: 82.72 },
];

test('weighted median: the price where half the money is below and half above', () => {
  const m = KoinPrice.weightedMedian;
  assert.strictEqual(m([]), 0);
  assert.strictEqual(m([{ price: 1, weight: 1 }, { price: 2, weight: 1 }, { price: 100, weight: 1 }]), 2);
  assert.strictEqual(m([{ price: 1, weight: 10 }, { price: 2, weight: 1 }, { price: 100, weight: 1 }]), 1);
  assert.strictEqual(m([{ price: 1, weight: 1 }, { price: 3, weight: 1 }]), 2); // exact tie: halfway
  assert.strictEqual(m([{ price: NaN, weight: 5 }, { price: 2, weight: 0 }, { price: 3, weight: 1 }]), 3);
});

test('KOIN price on 2026-12-04: the median of 5 pools, the drained KoinDX KOIN/vUSDT pool left out', () => {
  const p = KoinPrice.fromPools(DEC04());
  assert.strictEqual(p.used, 5);
  assert.strictEqual(p.thin, false);
  assert.ok(Math.abs(p.price - 0.01546) < 0.0001, String(p.price));
  assert.ok(p.ethUsd > 1900 && p.ethUsd < 2000, String(p.ethUsd));
  const drained = p.sources.find(s => s.id === USDT_POOL);
  assert.strictEqual(drained.used, false);
  assert.match(drained.why, /too little/);
  // a KOIN/vETH pool never weighs more than the vETH/stablecoin pools that price it
  const viaEth = p.sources.find(s => s.id === ETH_POOL);
  assert.ok(viaEth.used && viaEth.depthUsd > 1000);
  assert.ok(Math.abs(p.depthUsd - (481 + 310 + 365 + 2 * (153.26 + 165.44))) < 5, String(p.depthUsd));
});

test('one pool pushed far off moves nothing; a pushed pool under the floor is ignored even when refilled a little', () => {
  const base = KoinPrice.fromPools(DEC04()).price;
  // the 2026-12-03 attack shape: a $4 sale into the drained pool, 17% lower there
  const rows = DEC04(); rows[0] = { ...rows[0], ra: 2779.37, rb: 35.03 };
  assert.strictEqual(KoinPrice.fromPools(rows).price, base);
  // the biggest single pool pushed 50% up: dropped as an outlier, the others decide
  const up = DEC04(); up[1] = { ...up[1], ra: up[1].ra / 1.22, rb: up[1].rb * 1.22 };
  const p = KoinPrice.fromPools(up);
  assert.strictEqual(p.sources.find(s => s.id === USDC_POOL).used, false);
  assert.ok(Math.abs(p.price / base - 1) < 0.02, `${p.price} vs ${base}`);
  // a pool just under the floor never votes, whatever its price
  const tiny = DEC04(); tiny[0] = { ...tiny[0], ra: 100, rb: 49 }; // $0.49 per KOIN, $98 in it
  assert.strictEqual(KoinPrice.fromPools(tiny).price, base);
});

test('thin: one pool left, or little money in total, is flagged; nothing usable gives null', () => {
  const one = KoinPrice.fromPools([DEC04()[1]]);
  assert.strictEqual(one.used, 1);
  assert.strictEqual(one.thin, true);
  assert.strictEqual(one.label, 'KoinDX KOIN/vUSDC');
  assert.strictEqual(KoinPrice.fromPools([]), null);
  assert.strictEqual(KoinPrice.fromPools([DEC04()[0]]), null); // only the drained pool: no price at all
  assert.strictEqual(KoinPrice.fromPools([null, { a: KOIN, b: VUSDT, ra: 0, rb: 5 }, { a: KOIN, b: VUSDC, ra: 5, rb: NaN }]), null);
  // pools of other tokens are not counted; KOIN/vETH without any vETH/stablecoin price is not counted
  assert.strictEqual(KoinPrice.fromPools([{ a: KOIN, b: VHP, ra: 1000, rb: 1000 }, DEC04()[2]]), null);
});

test('off-chain check: on-chain price far from the exchange price is not trusted', () => {
  const p = KoinPrice.fromPools(DEC04());
  assert.strictEqual(KoinPrice.offChainCheck(p, p.price * 1.1).ok, true);
  assert.strictEqual(KoinPrice.offChainCheck(p, p.price * 1.5).ok, false);
  assert.strictEqual(KoinPrice.offChainCheck(p, p.price / 1.5).ok, false);
  const none = KoinPrice.offChainCheck(p, 0);
  assert.strictEqual(none.ok, true); assert.strictEqual(none.checked, false); // no outside price: median alone
});

// get_reserves answer: field 2 = reserve0, field 3 = reserve1 (raw, 8 decimals)
function varint(n) { const out = []; let v = BigInt(n); do { let b = Number(v & 127n); v >>= 7n; if (v) b |= 128; out.push(b); } while (v); return out; }
const reservesB64 = (r0, r1) => Buffer.from([0x10, ...varint(r0), 0x18, ...varint(r1)]).toString('base64');
const ABC = '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz';
function unb58(s) { let n = 0n; for (const c of s) n = n * 58n + BigInt(ABC.indexOf(c)); const out = []; while (n > 0n) { out.unshift(Number(n & 255n)); n >>= 8n; } for (const c of s) { if (c !== '1') break; out.unshift(0); } return out; }
const tokensB64 = (t0, t1) => { const a = unb58(t0), b = unb58(t1); return Buffer.from([0x0a, a.length, ...a, 0x12, b.length, ...b]).toString('base64'); };
const raw = x => BigInt(Math.round(x * 1e8));
// A Few Pools get_pool answer: 1 exists, 2 token_a, 3 token_b, 4 reserve_a, 5 reserve_b
const poolB64 = (ta, tb, ra, rb) => { const a = unb58(ta), b = unb58(tb); return Buffer.from([0x08, 1, 0x12, a.length, ...a, 0x1a, b.length, ...b, 0x20, ...varint(raw(ra)), 0x28, ...varint(raw(rb))]).toString('base64'); };

function fakeChain(rows) {
  const kdx = Object.fromEntries(rows.filter(r => !r.id.startsWith('own')).map(r => [r.id, r]));
  const own = rows.filter(r => r.id.startsWith('own'));
  const seen = [];
  const call = async (m, q) => {
    assert.strictEqual(m, 'chain.read_contract');
    seen.push(q);
    if (q.contract_id === OWN) {
      assert.strictEqual(q.entry_point, 0x5c137711);
      assert.ok(!/[+/=]/.test(q.args), 'contract arguments go out as base64url');
      const buf = Buffer.from(q.args, 'base64url');
      const x = KoinPrice.base58(buf.slice(2, 2 + buf[1])), y = KoinPrice.base58(buf.slice(4 + buf[1]));
      const r = own.find(o => [o.a, o.b].sort().join() === [x, y].sort().join());
      if (!r) return { result: '' };
      return { result: poolB64(r.a, r.b, r.ra, r.rb) };
    }
    const s = kdx[q.contract_id]; if (!s) throw new Error('unknown contract');
    if (q.entry_point === 0x6d0c5abf) return { result: reservesB64(raw(s.ra), raw(s.rb)) };
    return { result: tokensB64(s.a, s.b) };
  };
  return { call, seen };
}

test('read() reads KoinDX pairs and our pools from the chain, finds KOIN by address, and survives failures', async () => {
  const { call } = fakeChain(DEC04());
  const want = KoinPrice.fromPools(DEC04()).price;
  for (const p of [await KoinPrice.read(call), await KoinPrice.read(call, KoinPrice.base58)]) {
    assert.strictEqual(p.used, 5);
    assert.ok(Math.abs(p.price / want - 1) < 1e-6, `${p.price} vs ${want}`);
  }
  assert.strictEqual(KoinPrice.base58(unb58(KOIN)), KOIN);
  assert.deepStrictEqual(KoinPrice.unbase58(KOIN), unb58(KOIN));
  // our pool contract down: KoinDX alone still gives a (thin-checked) price
  const noOwn = async (m, q) => { if (q.contract_id === OWN) throw new Error('node down'); return call(m, q); };
  const k = await KoinPrice.read(noOwn);
  assert.ok(k && k.price > 0);
  assert.strictEqual(k.used, 1); // vETH can't be priced without our vETH/stable pools; only KOIN/vUSDC is deep enough
  // own: '' skips our pools
  assert.strictEqual((await KoinPrice.read(call, undefined, { own: '' })).used, 1);
  // a KoinDX pair whose tokens are not KOIN/stable is skipped instead of guessed
  KoinPrice.forget(); // pair tokens are read once per page load; start fresh for this case
  const odd = DEC04(); odd[1] = { ...odd[1], a: VUSDC, b: VUSDT };
  const q = await KoinPrice.read(fakeChain(odd).call);
  assert.ok(!q.sources.some(s => s.id === USDC_POOL));
});

test('node down on a fresh page: read() gives null without a stray rejected read (that would crash the alert script)', async () => {
  KoinPrice.forget();
  const stray = [];
  const onRej = e => stray.push(e);
  process.on('unhandledRejection', onRej);
  try {
    assert.strictEqual(await KoinPrice.read(async () => { throw new Error('node down'); }), null);
    await new Promise(r => setTimeout(r, 20));
    assert.deepStrictEqual(stray, []);
  } finally { process.off('unhandledRejection', onRej); }
});

test('two equal pools far apart still give a price (the one nearest the middle), flagged thin', () => {
  const p = KoinPrice.fromPools([
    { id: 'x', a: KOIN, b: VUSDT, ra: 10000, rb: 150 }, // $0.015
    { id: 'y', a: KOIN, b: VUSDC, ra: 10000 / 1.5, rb: 150 }, // $0.0225, same money in it
  ]);
  assert.ok(p && p.price > 0);
  assert.strictEqual(p.used, 1);
  assert.strictEqual(p.thin, true);
});

test('every USD price reader uses the multi-pool median, with no single-pool fallback', () => {
  assert.match(fs.readFileSync(path.join(ROOT, 'js/pools-insights.js'), 'utf8'), /bestUsd/, 'the market chart follows the configured pool only again');
  const rd = f => fs.readFileSync(path.join(ROOT, f), 'utf8');
  assert.match(rd('js/pools.js'), /KoinPrice\.read\(/);
  assert.ok(!/CFG\.koinUsdPool/.test(rd('js/pools.js')), 'pools.js falls back to the configured (drained) pool again');
  assert.match(rd('js/vhp.js'), /KoinPrice\.read\(/);
  assert.ok(!/USDT_POOL/.test(rd('js/vhp.js')), 'vhp.js falls back to the drained pool again');
  assert.match(rd('scripts/check-alerts.mjs'), /KoinPrice\.read\(rpc\)/);
  assert.match(rd('scripts/check-alerts.mjs'), /src\.thin/);
  assert.match(rd('scripts/check-alerts.mjs'), /KoinPrice\.offChainCheck\(/);
  assert.ok(!/USDT_POOL/.test(rd('scripts/check-alerts.mjs')), 'the cross-chain alert reads the drained pool alone again');
  assert.match(rd('js/route.js'), /KoinPrice\.fromPools\(kp\)/);
  // the helper loads before the code that uses it
  for (const [page, user] of [['index.html', 'js/pools.js'], ['vhp.html', 'js/vhp.js'], ['route.html', 'js/route.js']]) {
    const h = rd(page);
    assert.ok(h.indexOf('js/koinprice.js') > 0 && h.indexOf('js/koinprice.js') < h.indexOf(user), page);
  }
  // Carl, 2026-12-03: no bot-trade marks on the price charts (they clutter them); the bot page keeps its trade list
  assert.ok(!rd('index.html').includes('js/bottrades.js'), 'the pools page loads the bot-trade marks again');
  assert.ok(!/setMarkers|BotTrades/.test(rd('js/pools-insights.js')), 'the pools chart draws bot-trade marks again');
  for (const [page, user] of [['bot.html', 'js/dashboard.js']]) {
    const h = rd(page);
    assert.ok(h.indexOf('js/bottrades.js') > 0 && h.indexOf('js/bottrades.js') < h.indexOf(user), page);
  }
});

// ---- the bot's trades, from its account history ----
const b58 = buf => Buffer.from(buf).toString(); // test addresses are plain text bytes
const addr = s => Buffer.from(s);
const transfer = (token, from, to, value) => ({ source: token, name: 'token.transfer_event',
  data: Buffer.from([0x0a, from.length, ...addr(from), 0x12, to.length, ...addr(to), 0x18, ...varint(value)]).toString('base64') });
const swap = pool => ({ source: pool, name: 'core.swap_event', data: '' });
const entry = (seq, id, events) => ({ seq_num: String(seq), trx: { transaction: { id }, receipt: { events } } });
const BOT = BotTrades.BOT;

test('the 2026-12-03 dip trades read as the bot saw them', () => {
  const vals = [
    // 10:11:54 UTC: 2.3848 vUSDT in, 2.6605 vUSDC out (vUSDT -> KOIN -> vUSDC)
    entry(1, 'tx1', [transfer(VUSDT, BOT, USDT_POOL, 238480000n), swap(USDT_POOL), transfer(VUSDC, USDC_POOL, BOT, 266050000n), swap(USDC_POOL)]),
    // 10:12:17 UTC: 42.8754 KOIN -> vETH -> our pool -> vUSDT -> 44.0176 KOIN
    entry(2, 'tx2', [transfer(KOIN, BOT, 'vethpool', 4287540000n), swap('vethpool'), transfer(VETH, 'vethpool', BOT, 30000n),
      transfer(VETH, BOT, 'ourpool', 30000n), { source: 'ourpool', name: 'pool.swap_event', data: Buffer.from([0x12, VETH.length, ...addr(VETH), 0x1a, VUSDT.length, ...addr(VUSDT)]).toString('base64') },
      transfer(VUSDT, 'ourpool', BOT, 64540000n), transfer(VUSDT, BOT, USDT_POOL, 64540000n), swap(USDT_POOL), transfer(KOIN, USDT_POOL, BOT, 4401760000n)]),
    // a refill (no swap): left out
    entry(3, 'tx3', [transfer(KOIN, 'someone', BOT, 100000000000n)]),
    // a VHP buy
    entry(4, 'tx4', [transfer(KOIN, BOT, 'vhppool', 1000000000n), swap('vhppool'), transfer(VHP, 'vhppool', BOT, 1010000000n)]),
  ];
  const list = BotTrades.fromHistory(vals, b58);
  assert.deepStrictEqual(list.map(x => x.id), ['tx4', 'tx2', 'tx1']); // newest first, refill left out
  const [buy, loop, peg] = list;
  assert.strictEqual(BotTrades.kind(peg.net), 'Loop'); // vUSDT -> vUSDC counts 1:1
  assert.strictEqual(BotTrades.describe(peg.net), '-2.3848 vUSDT, +2.6605 vUSDC');
  assert.strictEqual(BotTrades.kind(loop.net), 'Loop');
  assert.strictEqual(BotTrades.describe(loop.net), '+1.1422 KOIN'); // the in-between vETH/vUSDT legs net to zero
  assert.ok(loop.pools.includes(USDT_POOL) && loop.pools.includes('ourpool'));
  assert.deepStrictEqual(loop.pairs, [[VETH, VUSDT]]);
  assert.strictEqual(BotTrades.kind(buy.net), 'VHP buy');
});

test('stamp() gives each trade its block time with batched lookups', async () => {
  const calls = [];
  const call = async (m, q) => {
    calls.push(m);
    if (m === 'transaction_store.get_transactions_by_id') return { transactions: q.transaction_ids.map(id => ({ transaction: { id }, containing_blocks: ['b-' + id] })) };
    return { block_items: q.block_ids.map(id => ({ block_id: id, block: { header: { timestamp: id === 'b-tx1' ? '1796292714740' : '1796292737890' } } })) };
  };
  const items = await BotTrades.stamp(call, [{ id: 'tx1' }, { id: 'tx2' }]);
  assert.deepStrictEqual(items.map(x => x.t), [1796292714, 1796292737]);
  assert.deepStrictEqual(calls, ['transaction_store.get_transactions_by_id', 'block_store.get_blocks_by_id']);
});

test('the bot page shows the trades list without trusting any text it reads', () => {
  const d = fs.readFileSync(path.join(ROOT, 'js', 'dashboard.js'), 'utf8');
  const fn = d.slice(d.indexOf('async function renderTrades'), d.indexOf('async function refresh'));
  assert.ok(fn.length > 100, 'renderTrades is missing');
  // every value put into the table goes through esc()
  for (const m of fn.matchAll(/<td[^>]*>\$\{([^}]+)\}<\/td>/g)) assert.match(m[1], /^esc\(/, m[1]);
  assert.match(fs.readFileSync(path.join(ROOT, 'bot.html'), 'utf8'), /id="trades"/);
});

test('chart markers: one small unlabeled dot per candle, only for this pool (and for our pools, this pair); details for hover', () => {
  const tf = 900, first = 1796290200, last = 1796292900;
  const list = [
    { t: 1796292714, pools: [USDT_POOL, USDC_POOL], pairs: [], net: { [VUSDT]: -238480000n, [VUSDC]: 266050000n } }, // the three dip trades: one candle
    { t: 1796292737, pools: ['vethpool', 'ourpool', USDT_POOL], pairs: [[VETH, VUSDT]], net: { [KOIN]: 114220000n } },
    { t: 1796292745, pools: ['vethpool', USDT_POOL], pairs: [], net: { [KOIN]: 923000n } },
    { t: 1796292760, pools: [USDC_POOL], pairs: [] }, // other pool
    { t: 1796000000, pools: [USDT_POOL], pairs: [] }, // before the chart starts
    { t: 0, pools: [USDT_POOL], pairs: [] }, // no time yet
  ];
  const mk = BotTrades.markers(list, { pool: USDT_POOL }, tf, first, last);
  assert.deepStrictEqual(mk.map(m => m.time), [1796292000]);
  // no text on the chart itself (labels piled up and overlapped), a small dot
  assert.ok(mk.every(m => !m.text && m.shape === 'circle' && m.size <= 1), JSON.stringify(mk));
  const [c] = BotTrades.perCandle(list, { pool: USDT_POOL }, tf, first, last);
  assert.strictEqual(c.n, 3);
  assert.strictEqual(BotTrades.legendText(c), 'Bot: 3 trades (-2.3848 vUSDT, +2.6605 vUSDC, +1.1514 KOIN)');
  assert.strictEqual(BotTrades.legendText(null), '');
  assert.deepStrictEqual(BotTrades.perCandle(list, { pool: 'ourpool', pair: [VUSDT, VETH] }, tf, first, last).map(x => x.n), [1]);
  assert.deepStrictEqual(BotTrades.markers(list, { pool: 'ourpool', pair: [KOIN, VETH] }, tf, first, last), []);
});

test('chart day marks name the right day in US time zones (7 PM Dec 2 is not "Dec 2" right before Dec 3 morning)', () => {
  const src = fs.readFileSync(path.join(ROOT, 'js', 'pools-insights.js'), 'utf8');
  const body = src.slice(src.indexOf('function dayTick'), src.indexOf('function legend('));
  const dayTick = new Function(body + '; return dayTick;')();
  const old = process.env.TZ;
  try {
    process.env.TZ = 'America/New_York';
    const utcMidnight = Date.UTC(2026, 11, 3) / 1000; // = 7 PM Dec 2 in New York
    assert.match(dayTick(utcMidnight, 2), /Dec 2.*7/);
    assert.match(dayTick(Date.UTC(2026, 11, 3, 5) / 1000, 2), /^Dec 3$/); // local midnight: just the date
    process.env.TZ = 'UTC';
    assert.match(dayTick(utcMidnight, 2), /^Dec 3$/);
  } finally { if (old === undefined) delete process.env.TZ; else process.env.TZ = old; }
});

// swap box (js/embed.js): KOIN per token from the KoinDX KOIN/token pairs, with the token order read from the chain
test('koinRates() reads KOIN/token pairs in either token order and skips pairs it cannot place', async () => {
  KoinPrice.forget();
  const P = KoinPrice.KOIN_PAIRS;
  const UP = '17t977jJZ7DYKPQsjqtStbpvmde1DditXW', RLE = '1Ee4FLRyLWEhmhGZzwiRe82yXtJmq5J7yJ', VHP = '12Y5vW6gk8GceH53YfRkRre2Rrcsgw7Naq';
  const rows = [
    { id: P[UP], a: UP, b: KOIN, ra: 500, rb: 1000 },     // UP first: 1 UP = 2 KOIN
    { id: P[RLE], a: KOIN, b: RLE, ra: 50, rb: 5000 },    // KOIN first: 1 RLE = 0.01 KOIN
    { id: P[VHP], a: VUSDC, b: VUSDT, ra: 1, rb: 1 },     // wrong tokens: left out, never guessed
  ];
  const r = await KoinPrice.koinRates(fakeChain(rows).call); // the KOINDX pair is unknown to the fake chain: left out
  assert.deepStrictEqual(Object.keys(r).sort(), [RLE, UP].sort());
  assert.ok(Math.abs(r[UP].koin - 2) < 1e-9 && r[UP].koinSide === 1000);
  assert.ok(Math.abs(r[RLE].koin - 0.01) < 1e-9 && r[RLE].koinSide === 50);
  assert.deepStrictEqual(await KoinPrice.koinRates(async () => { throw new Error('node down'); }), {});
});
