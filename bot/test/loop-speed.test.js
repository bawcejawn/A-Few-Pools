// W1 (spec 2026-12-15): on Dec 13 the other loop bot landed 2 blocks ahead of us. Fixed delays between "the chain
// changed" and "our transaction is out": a 3 s head poll, the VHP pool read before loops were priced, loops priced
// twice, pool reads one after another, and koilib checking for inclusion once a second. These tests pin the faster order.
const test = require('node:test');
const assert = require('node:assert');
const os = require('os');
const fs = require('fs');
const path = require('path');
const { Bot } = require('../src/bot');
const { ADDR, makeChain } = require('../src/chain');

const E8 = 100000000n;
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'kcbot-speed-'));
const notifier = { async send() { return true }, dailyDue() { return null } };
const fakeSigner = { getAddress: () => '1BotAddressxxxxxxxxxxxxxxxxxxxxxx' };
const X = '1Xtokenxxxxxxxxxxxxxxxxxxxxxxxxxx';

function setup({ rpc = ['http://127.0.0.1:8080'], gap = 5, delay = 0 } = {}) {
  const pools = [];
  for (let i = 0; i < 6; i++) for (const side of ['A', 'B']) pools.push({ id: side + i, token0: { id: 'koin', decimals: 8 }, token1: { id: X + i, decimals: 8 }, reserve0: '10000', reserve1: '10000', reserveUSD: '1000' });
  const origFetch = global.fetch;
  global.fetch = async url => ({ ok: true, json: async () => (String(url).includes('tokens.koindx') ? { tokens: [...pools.map(p => ({ address: p.token1.id })), { address: 'koin' }] } : { result: pools }) });
  let inFlight = 0;
  const sent = [];
  const chain = {
    sent, maxInFlight: 0, lastHead: { height: 1, id: '0x1', time: Date.now() - 400 },
    async head() { return chain.lastHead },
    async reserves(id) {
      inFlight++; chain.maxInFlight = Math.max(chain.maxInFlight, inFlight);
      await new Promise(r => setTimeout(r, delay)); inFlight--;
      const g = 10000n + 100n * BigInt(gap);
      return id[0] === 'A' ? { a: 10000n * E8, b: g * E8 } : { a: g * E8, b: 10000n * E8 };
    },
    async token0() { return ADDR.KOIN },
    async ownPools() { return [] },
    async balance(t) { return t === 'koin' || t === ADDR.KOIN ? 5000n * E8 : 0n },
    async mana() { return 5000n * E8 },
    async approveOp(t, o, v) { return { kind: 'approve', t, v } },
    async swapOp(o, i, m, p) { return { kind: 'swap', amountIn: i, minOut: m, path: p } },
    async send(signer, ops) { sent.push(ops); return { id: '0xtx' + sent.length, receipt: {} } },
    async verify() { return { ok: true, sources: 1, bad: [] } },
  };
  const bot = new Bot({
    mode: 'live', rpc, producerAddress: '1DAHmrQJMAbn4FmMMrew78wPUizjVdbBrd', reserveKoin: 100, lowBalanceKoin: 150, pollMs: 3000, remotePause: false,
    vhp: { enabled: true, minEdgePct: 1, slippagePct: 0.5, minTradeKoin: 1, sweepMinVhp: 1 },
    loops: { enabled: true, starts: ['koin'], alsoStart: [], minProfitKoin: 0.001, keepProfitPct: 50, includeUnlisted: false, allowTokens: [], minPoolUsd: 1, scanEverySec: 60, maxRounds: 1, batchMax: 1 },
    paper: { startKoin: 1000 },
  }, { chain, dataDir: tmp(), notifier, signer: fakeSigner });
  bot.guardOffToken = () => true; bot.guardOffCodeNow = async () => true;
  bot.isPaused = async () => false;
  const order = [];
  const find = bot.loopFind.bind(bot); bot.loopFind = async (...a) => { order.push('price-loops'); return find(...a); };
  bot.sweepVhp = async () => { order.push('sweep'); };
  bot.vhpBuy = async () => { order.push('vhp-buy'); };
  bot.records = [];
  const rec = bot.record.bind(bot); bot.record = e => { bot.records.push(e); return rec(e); };
  return { bot, chain, order, done: () => { global.fetch = origFetch; } };
}

test('own node: a paying KOIN loop goes out first, priced once, without reading the VHP pool; VHP sweep comes after', async () => {
  const { bot, chain, order, done } = setup({ gap: 5 });
  let vhpRead = 0; bot.vhpPlan = async () => { vhpRead++; return { gain: 10n * E8 }; };
  try {
    await bot.tick();
    assert.strictEqual(vhpRead, 0, 'the VHP pool is not read while a loop pays 1+ KOIN');
    assert.strictEqual(chain.sent.length, 1, 'the loop went out');
    assert.deepStrictEqual(order, ['price-loops', 'sweep'], 'priced once, then the sweep');
  } finally { done(); }
});

test('own node, no big loop: VHP compared with the loops priced at the start (no second pricing unless a buy happened)', async () => {
  const { bot, chain, order, done } = setup({ gap: 0 });
  bot.vhpPlan = async () => null;
  try {
    await bot.tick();
    assert.deepStrictEqual(order, ['price-loops', 'sweep'], 'no VHP buy: priced once');
    assert.strictEqual(chain.sent.length, 0);
  } finally { done(); }
  const s2 = setup({ gap: 0 });
  s2.bot.vhpPlan = async () => ({ gain: 10n * E8 });
  try {
    await s2.bot.tick();
    assert.deepStrictEqual(s2.order, ['price-loops', 'vhp-buy', 'price-loops', 'sweep'], 'after a buy the pools changed: loops priced again');
  } finally { s2.done(); }
});

test('public nodes keep the old order and poll (pollMs); own node asks for the head every 500 ms', async () => {
  const pub = setup({ rpc: ['https://api.koinos.io'] });
  try { assert.strictEqual(pub.bot.tickEveryMs(), 3000); } finally { pub.done(); }
  const own = setup();
  try {
    assert.strictEqual(own.bot.tickEveryMs(), 500);
    own.bot.cfg.loops.headPollMs = 50; assert.strictEqual(own.bot.tickEveryMs(), 200, 'never faster than 200 ms');
    own.bot.cfg.loops.headPollMs = 'x'; assert.strictEqual(own.bot.tickEveryMs(), 500);
  } finally { own.done(); }
});

test('the watched loops\' pools are read in parallel, not one after another', async () => {
  const { bot, chain, done } = setup({ gap: 5, delay: 20 });
  try {
    const t0 = Date.now();
    await bot.loopFind();
    assert.ok(chain.maxInFlight >= 6, `reads overlapped (${chain.maxInFlight} at once)`);
    assert.ok(Date.now() - t0 < 200, 'twelve 20 ms reads took about one read, not twelve');
  } finally { done(); }
});

test('a loop row says how fast it went: block age at send, pricing time, send to block', async () => {
  const { bot, done } = setup({ gap: 5 });
  try {
    await bot.loopCheck();
    const row = bot.records.find(r => r.kind === 'loop');
    assert.ok(row && row.lat, 'timing on the row');
    assert.ok(row.lat.blockAgeMs >= 400, 'block age measured from the block time');
    assert.ok(row.lat.priceMs >= 0 && row.lat.toBlockMs >= 0);
  } finally { done(); }
});

test('inclusion is checked every 250 ms (not once a second), each new block read once', async () => {
  const koilib = require('koilib');
  const P = koilib.Provider.prototype, orig = P.call;
  let height = 10; const reads = [];
  const t0 = Date.now();
  P.call = async function (m, p) {
    if (m === 'chain.get_head_info') { if (Date.now() - t0 > 300) height = 11; return { head_topology: { height: String(height), id: '0x' + height }, head_block_time: String(Date.now()) }; }
    if (m === 'block_store.get_blocks_by_height') { reads.push(p.ancestor_start_height + '+' + p.num_blocks); return { block_items: [{ block_id: '0xb' + p.ancestor_start_height, block_height: p.ancestor_start_height, block: { transactions: Number(p.ancestor_start_height) === 11 ? [{ id: '0xmine' }] : [{ id: '0xother' }] }, receipt: { transaction_receipts: [{ id: Number(p.ancestor_start_height) === 11 ? '0xmine' : '0xother', reverted: false }] } }] }; }
    throw new Error('unexpected ' + m);
  };
  try {
    const r = await makeChain(['http://127.0.0.1:1']).waitIncluded('0xmine', 5000);
    assert.deepStrictEqual(r, { blockId: '0xb11', blockNumber: 11, reverted: false, receipt: { id: '0xmine', reverted: false } });
    assert.ok(Date.now() - t0 < 800, 'seen within a poll of the block');
    assert.deepStrictEqual(reads, ['10+1', '11+1'], 'each block read once');
  } finally { P.call = orig; }
});

test('review cases: loopsFirstMinKoin 0 with no loop, loopFind failing, mana busy: the VHP buy still goes ahead', async () => {
  for (const mod of [
    s => { s.bot.cfg.loops.loopsFirstMinKoin = 0; s.chain.reserves = async () => ({ a: 10000n * E8, b: 10000n * E8 }); },
    s => { s.bot.loopFind = async () => { s.order.push('price-loops'); throw new Error('node said no'); }; },
  ]) {
    const s = setup({ gap: 0 }); mod(s);
    s.bot.vhpPlan = async () => ({ gain: 10n * E8 });
    try {
      await s.bot.tick();
      assert.ok(s.order.includes('vhp-buy'), JSON.stringify(s.order)); // (a failing loop check is still counted as an error, as before)
    } finally { s.done(); }
  }
  const s = setup({ gap: 5 }); s.bot.manaShortUntil = Date.now() + 60e3;
  let vhp = 0; s.bot.vhpPlan = async () => { vhp++; return null; };
  try { await s.bot.tick(); assert.strictEqual(vhp, 0, 'mana busy: no buy plan, as before'); assert.ok(s.order.includes('sweep')); } finally { s.done(); }
});

test('the VHP sweep still runs when the loop check fails', async () => {
  const s = setup({ gap: 5 });
  s.bot.vhpPlan = async () => null;
  s.bot.loopFind = async () => { s.order.push('price-loops'); throw new TypeError('bug'); };
  try { await s.bot.tick(); assert.ok(s.order.includes('sweep')); } finally { s.done(); }
});

test('after a fail-over to a public node, the head is asked at most every pollMs (not every 500 ms)', async () => {
  const s = setup({ gap: 0 });
  s.bot.vhpPlan = async () => null;
  let heads = 0; const h0 = s.chain.head; s.chain.head = async () => { heads++; return h0(); };
  Object.defineProperty(s.chain, 'node', { value: 'https://api.koinos.io', configurable: true });
  try {
    await s.bot.tick(); await s.bot.tick(); await s.bot.tick();
    assert.strictEqual(heads, 1);
  } finally { s.done(); }
});

test('only loops the bot can start are read: other-token loops with none of their token in the wallet are not', async () => {
  const s = setup({ gap: 5 });
  const read = new Set(); const r0 = s.chain.reserves; s.chain.reserves = async id => { read.add(id); return r0(id); };
  try {
    await s.bot.loopFind();
    s.bot.cycles = s.bot.cycles.map(l => ({ ...l, start: X + 'held-none' }));
    read.clear(); s.bot.blockRes = new Map();
    await s.bot.loopFind();
    assert.strictEqual(read.size, 0);
  } finally { s.done(); }
});

test('waitIncluded: starts after the block the bot priced on, rides out a node hiccup, gives up after its time', async () => {
  const koilib = require('koilib');
  const P = koilib.Provider.prototype, orig = P.call;
  let calls = 0; const reads = [];
  P.call = async function (m, p) {
    calls++;
    if (m === 'chain.get_head_info') { if (calls === 1) throw new Error('fetch failed'); return { head_topology: { height: '12', id: '0x12' }, head_block_time: String(Date.now()) }; }
    if (m === 'block_store.get_blocks_by_height') { reads.push(p.ancestor_start_height + '+' + p.num_blocks); return { block_items: [11, 12].filter(x => x >= +p.ancestor_start_height).map(x => ({ block_id: '0xb' + x, block_height: String(x), block: { transactions: x === 11 ? [{ id: '0xmine' }] : [] }, receipt: { transaction_receipts: x === 11 ? [{ id: '0xmine', reverted: false }] : [] } })) }; }
    throw new Error('unexpected ' + m);
  };
  try {
    const ch = makeChain(['http://127.0.0.1:1']); ch.waitPollMs = 10;
    assert.deepStrictEqual(await ch.waitIncluded('0xmine', 2000, 10), { blockId: '0xb11', blockNumber: 11, reverted: false, receipt: { id: '0xmine', reverted: false } }, 'two blocks landed before the first look: both read');
    assert.deepStrictEqual(reads, ['11+2']);
    await assert.rejects(ch.waitIncluded('0xnever', 100, 12), /not in a block/);
  } finally { P.call = orig; }
});

test('AB-098 waitIncluded: a block holding the transaction but no receipt for it never counts as included; it gives up after 3 looks', async () => {
  const koilib = require('koilib');
  const P = koilib.Provider.prototype, orig = P.call;
  let reads = 0;
  P.call = async function (m, p) {
    if (m === 'chain.get_head_info') return { head_topology: { height: '11', id: '0x11' }, head_block_time: String(Date.now()) };
    if (m === 'block_store.get_blocks_by_height') { reads++; return { block_items: [{ block_id: '0xb11', block_height: '11', block: { transactions: [{ id: '0xmine' }] }, receipt: { transaction_receipts: [] } }] }; }
    throw new Error('unexpected ' + m);
  };
  try {
    const ch = makeChain(['http://127.0.0.1:1']); ch.waitPollMs = 5;
    await assert.rejects(ch.waitIncluded('0xmine', 5000, 10), /without receipts/);
    assert.strictEqual(reads, 3);
  } finally { P.call = orig; }
});
