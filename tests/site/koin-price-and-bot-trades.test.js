// 2026-12-03: a provider pulled ~99% of the KoinDX KOIN/vUSDT pool (about $10,000 down to $77), a $4 sale then moved
// KOIN's price there from 0.0152 to 0.0126, and our bot closed the gap 5 seconds later. The site showed a "crash"
// (it read KOIN's USD price from that one pool) and nowhere showed the bot's trades. These tests pin both fixes:
// js/koinprice.js (deepest KOIN/stablecoin pool) and js/bottrades.js (the bot's trades from its on-chain history).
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

test('KOIN price comes from the deepest KOIN/stablecoin pool, not the drained one', () => {
  // reserves right after the $4 sale (chain, 2026-12-03 10:11:49 UTC) and the KOIN/vUSDC pool that day
  const p = KoinPrice.pick([
    { id: USDT_POOL, label: 'KoinDX KOIN/vUSDT', koin: 2779.37, stable: 35.03 },
    { id: USDC_POOL, label: 'KoinDX KOIN/vUSDC', koin: 15609.69, stable: 233.59 },
  ]);
  assert.strictEqual(p.id, USDC_POOL);
  assert.ok(Math.abs(p.price - 0.014964) < 1e-5, String(p.price));
  assert.ok(p.depthUsd > 400 && p.depthUsd < 500);
  // before the drain, KOIN/vUSDT was the deep one and still wins
  assert.strictEqual(KoinPrice.pick([{ id: USDT_POOL, koin: 337084, stable: 5127 }, { id: USDC_POOL, koin: 15609, stable: 233 }]).id, USDT_POOL);
});

test('empty, broken or missing pools are skipped; nothing usable gives null', () => {
  assert.strictEqual(KoinPrice.pick([]), null);
  assert.strictEqual(KoinPrice.pick([null, { id: 'x', koin: 0, stable: 5 }, { id: 'y', koin: 5, stable: NaN }]), null);
  assert.strictEqual(KoinPrice.pick([{ id: 'x', koin: 0, stable: 5 }, { id: 'y', koin: 100, stable: 2 }]).id, 'y');
});

// get_reserves answer: field 2 = reserve0, field 3 = reserve1 (raw, 8 decimals)
function varint(n) { const out = []; let v = BigInt(n); do { let b = Number(v & 127n); v >>= 7n; if (v) b |= 128; out.push(b); } while (v); return out; }
const reservesB64 = (r0, r1) => Buffer.from([0x10, ...varint(r0), 0x18, ...varint(r1)]).toString('base64');
const ABC = '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz';
function unb58(s) { let n = 0n; for (const c of s) n = n * 58n + BigInt(ABC.indexOf(c)); const out = []; while (n > 0n) { out.unshift(Number(n & 255n)); n >>= 8n; } for (const c of s) { if (c !== '1') break; out.unshift(0); } return out; }
const tokensB64 = (t0, t1) => { const a = unb58(t0), b = unb58(t1); return Buffer.from([0x0a, a.length, ...a, 0x12, b.length, ...b]).toString('base64'); };

test('read() finds the KOIN side by address in every pool (also with no decoder passed) and survives one pool failing', async () => {
  const state = {
    [USDT_POOL]: { r: [277937000000n, 3503000000n], t: [KOIN, VUSDT] },
    [USDC_POOL]: { r: [23359000000n, 1560969000000n], t: [VUSDC, KOIN] }, // vUSDC listed first: must flip, not read 66.8 $/KOIN
  };
  const call = async (m, q) => {
    assert.strictEqual(m, 'chain.read_contract');
    const s = state[q.contract_id];
    if (q.entry_point === 0x6d0c5abf) return { result: reservesB64(...s.r) };
    return { result: tokensB64(...s.t) };
  };
  assert.strictEqual(KoinPrice.base58(unb58(KOIN)), KOIN);
  for (const p of [await KoinPrice.read(call), await KoinPrice.read(call, KoinPrice.base58)]) {
    assert.strictEqual(p.id, USDC_POOL);
    assert.ok(Math.abs(p.price - 233.59 / 15609.69) < 1e-9, String(p.price));
  }
  const failing = async (m, q) => { if (q.contract_id === USDC_POOL) throw new Error('node down'); return call(m, q); };
  assert.strictEqual((await KoinPrice.read(failing)).id, USDT_POOL);
  // a pool without KOIN, or whose token list can't be read, is skipped instead of guessed
  state[USDC_POOL].t = [VUSDC, VUSDT];
  assert.strictEqual((await KoinPrice.read(call)).id, USDT_POOL);
});

test('every USD price reader uses the deepest-pool helper', () => {
  const rd = f => fs.readFileSync(path.join(ROOT, f), 'utf8');
  assert.match(rd('js/pools.js'), /KoinPrice\.read\(/);
  assert.match(rd('js/vhp.js'), /KoinPrice\.read\(/);
  assert.match(rd('scripts/check-alerts.mjs'), /KoinPrice\.read\(rpc\)/);
  assert.ok(!/USDT_POOL/.test(rd('scripts/check-alerts.mjs')), 'the cross-chain alert reads the drained pool alone again');
  assert.match(rd('js/route.js'), /stable\(p\.b\)/);
  // the helper loads before the code that uses it
  for (const [page, user] of [['index.html', 'js/pools.js'], ['vhp.html', 'js/vhp.js']]) {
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
