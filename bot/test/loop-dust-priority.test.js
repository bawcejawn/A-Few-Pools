// 2027-01-02 (Carl: small loops down to dust while mana is plentiful, "always the most profitable are priority first"):
// 1) a transaction of small loops alone goes at most every loops.manaRichEverySec (default 60 s), because each send
//    keeps the bot busy until its block, and a big gap must not wait behind dust more often than that;
// 2) the watch list also takes the loops that pay the most further down (edge over 1), so dust in small pools with a
//    bigger gap can't push the best loop out;
// 3) the heartbeat's period totals read the ledger once and then only what was added (it re-read the whole file).
// Tests 2, 3, 4 and 6 fail on the code before the change; test 1 is a setup check and test 5 checks the new reader
// gives the same numbers as the old one.
const test = require('node:test');
const assert = require('node:assert');
const os = require('os');
const fs = require('fs');
const path = require('path');
const { Bot } = require('../src/bot');
const { ADDR } = require('../src/chain');

const E8 = 100000000n;
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'kcbot-tiny-'));
const notifier = { async send() { return true }, dailyDue() { return null } };
const fakeSigner = { getAddress: () => '1BotAddressxxxxxxxxxxxxxxxxxxxxxx' };
const X = '1Xtokenxxxxxxxxxxxxxxxxxxxxxxxxxx', Y = '1Ytokenxxxxxxxxxxxxxxxxxxxxxxxxxx', Z = '1Ztokenxxxxxxxxxxxxxxxxxxxxxxxxxx';

function setup({ mana = 60000, big = true, mid = false, loops = {} } = {}) {
  // (reserves in tenths of a token, 8 decimals)
  const res = { A: [100000n, 100000n], B: big ? [101000n, 99000n] : [100000n, 100000n], C: [100000n, 100000n], D: [100275n, 99725n], E: [100000n, 100000n], F: mid ? [100600n, 99400n] : [100000n, 100000n] };
  const pair = (id, t) => ({ id, token0: { id: 'koin', decimals: 8 }, token1: { id: t, decimals: 8 }, reserve0: String(Number(res[id][0]) / 10), reserve1: String(Number(res[id][1]) / 10), reserveUSD: '1000' });
  const api = { result: [pair('A', X), pair('B', X), pair('C', Y), pair('D', Y), pair('E', Z), pair('F', Z)] };
  const origFetch = global.fetch;
  global.fetch = async url => ({ ok: true, json: async () => (String(url).includes('tokens.koindx') ? { tokens: [{ address: X }, { address: Y }, { address: Z }, { address: 'koin' }] } : api) });
  const state = { mana: BigInt(mana) * E8 };
  const chain = {
    async head() { this.lastHead = { height: 100, id: '0xh100' }; return this.lastHead; },
    async reserves(id) { const r = res[id]; return { a: r[0] * E8 / 10n, b: r[1] * E8 / 10n }; },
    async token0() { return ADDR.KOIN; },
    async ownPools() { return []; },
    async balance(t) { return t === 'koin' || t === ADDR.KOIN ? 5000n * E8 : 0n; },
    async mana() { return state.mana; },
    async poolMoves() { const m = new Map(); m.movers = []; m.gains = new Map(); return m; },
  };
  const bot = new Bot({
    mode: 'live', rpc: ['http://127.0.0.1:8080'], producerAddress: '1DAHmrQJMAbn4FmMMrew78wPUizjVdbBrd', reserveKoin: 100, lowBalanceKoin: 150, pollMs: 3000, remotePause: false,
    vhp: { enabled: false, minEdgePct: 1, slippagePct: 0.5, minTradeKoin: 1, sweepMinVhp: 1 },
    loops: { enabled: true, starts: ['koin'], alsoStart: [], minProfitKoin: 0.0005, keepProfitPct: 50, includeUnlisted: false, allowTokens: [], minPoolUsd: 1, scanEverySec: 60, maxRounds: 10, nearEdge: 0.99, chainExtras: true, fastLaneKoin: 0, ...loops },
    paper: { startKoin: 1000 },
  }, { chain, dataDir: tmp(), notifier, signer: fakeSigner });
  bot.guardOffToken = () => true; bot.guardOffCodeNow = async () => true;
  return { bot, chain, state, done: () => { global.fetch = origFetch; } };
}
const ids = l => l.edges.map(e => e.p.id).sort().join('');
const { LoopCore } = require('../src/chain');
const { loopProfitOf } = require('../src/notify');

test('setup: with nothing bigger, the small loop is sent alone (loops.manaRichAlone true)', async () => {
  const { bot, done } = setup({ mana: 60000, big: false, loops: { manaRichAlone: true } });
  try { await bot.chain.head(); const f = await bot.loopFind(0); assert.strictEqual(ids(f.best.l), 'CD'); } finally { done(); }
});

test('small loops alone go at most every manaRichEverySec (60 s by default); a big loop is never held back by that', async () => {
  const { bot, done } = setup({ mana: 60000, big: false, loops: { manaRichAlone: true } });
  try {
    await bot.chain.head();
    bot.lastTinySendAt = Date.now() - 10e3;
    assert.ok(Math.abs(bot.tinyWaitMs(bot.cfg.loops) - 50e3) < 1000);
    let f = await bot.loopFind(0);
    assert.ok(!f || !f.best, 'a small-loop transaction went 10 s ago: the next waits');
    bot.lastTinySendAt = Date.now() - 61e3;
    f = await bot.loopFind(0);
    assert.strictEqual(ids(f.best.l), 'CD', 'after 60 s it goes again');
    bot.cfg.loops.manaRichEverySec = 0; bot.lastTinySendAt = Date.now();
    assert.strictEqual(bot.tinyWaitMs(bot.cfg.loops), 0, '0 = no spacing');
  } finally { done(); }
  const s2 = setup({ mana: 60000, big: true, loops: { manaRichAlone: true } });
  try {
    await s2.bot.chain.head();
    s2.bot.lastTinySendAt = Date.now();
    const f = await s2.bot.loopFind(0);
    assert.strictEqual(ids(f.best.l), 'AB', 'the big loop goes at once');
  } finally { s2.done(); }
});

test('the spacing clock starts only when a transaction holds nothing but small loops', async () => {
  const { bot, done } = setup({ mana: 60000, big: true, loops: { manaRichAlone: true, chainExtras: false } });
  try {
    await bot.chain.head();
    bot.loopReady = async it => ({ ...it, minOut: it.plan.amountOut, pathIds: ['koin', 'X', 'koin'], info: { venues: ['koindx'] } });
    bot.spendOp = async () => ({}); bot.chain.swapOp = async () => ({});
    bot.sign = async () => ({ id: '0xs', included: true });
    bot.loopBook = async () => {}; bot.loopReconcile = async () => {}; bot.markGaps = () => {}; bot.pinClean = () => {}; bot.loopCheck = async () => {};
    const f = await bot.loopFind(0);
    await bot.loopTrade({ ...f, best: { ...f.best, extra: [] } });
    assert.ok(!bot.lastTinySendAt, 'a normal loop does not start it');
    const small = { ...f.best, tiny: true, extra: [] };
    await bot.loopTrade({ ...f, best: small });
    assert.ok(Date.now() - bot.lastTinySendAt < 2000, 'a small-loop transaction starts it');
  } finally { done(); }
});

test('watch list: the loop that pays the most is watched even when 120 dust loops have a bigger gap', () => {
  const T = '1Ttokenxxxxxxxxxxxxxxxxxxxxxxxxxx', U = '1Utokenxxxxxxxxxxxxxxxxxxxxxxxxxx';
  const pool = (id, t0, t1, r0, r1) => ({ id, t0, t1, r0, r1, d0: 8, d1: 8, feeBps: 30, usd: 0 });
  // dust: 0.02 KOIN pools with a 20% gap, worth nothing
  const dust = Array.from({ length: 120 }, (_, i) => {
    const a = pool('D' + i + 'a', 'koin', T, 0.01, 0.01), b = pool('D' + i + 'b', T, 'koin', 0.01, 0.012);
    return { start: 'koin', end: 'koin', edges: [{ p: a, from: 'koin', to: T }, { p: b, from: T, to: 'koin' }], edge: 1.19 - i / 10000 };
  });
  // a 3-pool loop through deep pools with a 5% gap: pays about 1.5 KOIN
  const d1 = pool('P1', 'koin', T, 10000, 10000), d2 = pool('P2', T, U, 10000, 10000), d3 = pool('P3', U, 'koin', 10000, 10500);
  const good = { start: 'koin', end: 'koin', edges: [{ p: d1, from: 'koin', to: T }, { p: d2, from: T, to: U }, { p: d3, from: U, to: 'koin' }], edge: 1.041 };
  const sorted = [...dust, good].sort((x, y) => y.edge - x.edge);
  assert.ok(sorted.indexOf(good) >= 120 && LoopCore.estimate(good).profit > 100000000n, 'last by gap, yet it pays over 1 KOIN');
  const picked = Bot.watchPick(sorted, 60);
  assert.ok(picked.includes(good), 'it is watched');
  assert.strictEqual(picked.slice(0, 60).every((l, i) => l === sorted[i]), true, 'the first 60 by gap stay as before');
  assert.ok(picked.length <= 70);
});

// the totals the way they were worked out before (the whole file, every time): the new reader must give the same
function oldTotals(file, mode) {
  let rows = [];
  try { rows = fs.readFileSync(file, 'utf8').split('\n').filter(Boolean).map(l => { try { return JSON.parse(l); } catch (e) { return null; } }).filter(r => r && r.mode === mode); } catch (e) {}
  const now = Date.now();
  const one = days => {
    const since = days ? now - days * 864e5 : 0;
    const o = { buys: 0, koinOnVhp: 0, vhpGot: 0, extraVhp: 0, loops: 0, loopProfitKoin: 0, other: {} };
    for (const r of rows) {
      const t = new Date(r.t).getTime();
      if (!(t >= since)) continue;
      if (r.kind === 'vhp-buy') { o.buys++; o.koinOnVhp += +r.koinIn || 0; o.vhpGot += +r.vhpOut || 0; o.extraVhp += +r.extraVhp || 0; }
      else if (r.kind === 'loop') {
        const start = Array.isArray(r.path) ? r.path[0] : 'koin';
        if (start === 'koin') { o.loops++; o.loopProfitKoin += loopProfitOf(r); }
        else { const x = o.other[start] = o.other[start] || { loops: 0, profit: 0 }; x.loops++; x.profit += +r.profit || 0; }
      }
    }
    return o;
  };
  const first = rows.find(r => r.kind === 'vhp-buy' || r.kind === 'loop');
  return { d1: one(1), d7: one(7), d30: one(30), all: one(0), since: first ? first.t : null };
}
const near = (a, b, msg) => {
  for (const k of ['d1', 'd7', 'd30', 'all']) for (const f of ['buys', 'koinOnVhp', 'vhpGot', 'extraVhp', 'loops', 'loopProfitKoin']) assert.ok(Math.abs(a[k][f] - b[k][f]) < 1e-9, `${msg} ${k}.${f}: ${a[k][f]} vs ${b[k][f]}`);
  for (const k of ['d1', 'd7', 'd30', 'all']) {
    assert.deepStrictEqual(Object.keys(a[k].other).sort(), Object.keys(b[k].other).sort(), msg);
    for (const t of Object.keys(b[k].other)) { assert.strictEqual(a[k].other[t].loops, b[k].other[t].loops, `${msg} ${k} ${t}`); assert.ok(Math.abs(a[k].other[t].profit - b[k].other[t].profit) < 1e-9, `${msg} ${k} ${t} profit`); }
  }
  assert.strictEqual(a.since, b.since, msg);
};

test('period totals: the same numbers as reading the whole ledger (old rows, other modes, bad lines, half-written lines, a replaced file)', () => {
  const { bot, done } = setup();
  done();
  const file = path.join(bot.dataDir, 'ledger.jsonl');
  const ago = d => new Date(Date.now() - d * 864e5).toISOString();
  const row = (d, extra) => JSON.stringify({ t: ago(d), mode: 'live', ...extra });
  const lines = [
    row(45, { kind: 'loop', path: ['koin', 'X', 'koin'], profit: 2 }), row(40, { kind: 'vhp-buy', koinIn: 10, vhpOut: 11, extraVhp: 1 }),
    JSON.stringify({ t: ago(3), mode: 'paper', kind: 'loop', path: ['koin'], profit: 9 }), 'not json',
    row(20, { kind: 'loop', path: ['UP', 'koin', 'UP'], profit: 0.5 }), row(5, { kind: 'loop', path: ['koin', 'Y', 'koin'], profit: 1, bookedProfit: 0.25 }),
    row(0.5, { kind: 'loop', path: ['koin', 'Z', 'koin'], profit: 0.0001 }), row(0.2, { kind: 'fee-claim', amount: 3 }), JSON.stringify({ t: 'bad', mode: 'live', kind: 'loop', profit: 7 }),
  ];
  fs.writeFileSync(file, lines.join('\n') + '\n');
  near(bot.periodTotals(), oldTotals(file, 'live'), 'first read');
  // more rows, the last one still being written
  const more = row(0.1, { kind: 'loop', path: ['koin', 'W', 'koin'], profit: 0.003 });
  fs.appendFileSync(file, row(0.3, { kind: 'vhp-buy', koinIn: 1, vhpOut: 1.2, extraVhp: 0.2 }) + '\n' + more.slice(0, 20));
  near(bot.periodTotals(), oldTotals(file, 'live'), 'half-written line');
  fs.appendFileSync(file, more.slice(20) + '\n');
  near(bot.periodTotals(), oldTotals(file, 'live'), 'line finished');
  // an old row after newer ones, and a row with non-ASCII text cut in the middle of a character between two reads
  fs.appendFileSync(file, row(50, { kind: 'loop', path: ['UP', 'koin', 'UP'], profit: 0.7 }) + '\n');
  near(bot.periodTotals(), oldTotals(file, 'live'), 'old row late');
  const uni = Buffer.from(row(0.05, { kind: 'loop', path: ['koin', 'Ä', 'koin'], profit: 0.002, note: 'Ünïcode ✓' }) + '\n');
  const at = uni.indexOf(Buffer.from('✓')) + 1;
  fs.appendFileSync(file, uni.subarray(0, at));
  near(bot.periodTotals(), oldTotals(file, 'live'), 'cut inside a character');
  fs.appendFileSync(file, uni.subarray(at));
  near(bot.periodTotals(), oldTotals(file, 'live'), 'character finished');
  // restored from a backup (shorter): read again from the start
  fs.writeFileSync(file, lines.slice(0, 3).join('\n') + '\n');
  near(bot.periodTotals(), oldTotals(file, 'live'), 'shorter file');
  // replaced in place by a different, longer file (same name): noticed by its first bytes
  fs.writeFileSync(file, [row(2, { kind: 'loop', path: ['koin', 'Q', 'koin'], profit: 5 }), ...lines].join('\n') + '\n');
  near(bot.periodTotals(), oldTotals(file, 'live'), 'replaced by a longer file');
});

test('period totals read only what was added: the whole file is not read again at each heartbeat', () => {
  const { bot, done } = setup();
  done();
  const file = path.join(bot.dataDir, 'ledger.jsonl');
  const big = Array.from({ length: 2000 }, (_, i) => JSON.stringify({ t: new Date(Date.now() - i * 60e3).toISOString(), mode: 'live', kind: 'loop', path: ['koin', 'X', 'koin'], profit: 0.0001 })).reverse().join('\n') + '\n';
  fs.writeFileSync(file, big);
  bot.periodTotals();
  const realRead = fs.readFileSync, realReadSync = fs.readSync;
  let whole = 0, bytes = 0;
  fs.readFileSync = function (p, ...a) { if (String(p) === file) whole++; return realRead.call(this, p, ...a); };
  fs.readSync = function (fd, buf, off, len, pos) { const n = realReadSync.call(this, fd, buf, off, len, pos); bytes += n; return n; };
  try {
    const add = JSON.stringify({ t: new Date().toISOString(), mode: 'live', kind: 'loop', path: ['koin', 'X', 'koin'], profit: 1 }) + '\n';
    fs.appendFileSync(file, add);
    const t = bot.periodTotals(); bot.todayTotals();
    assert.strictEqual(whole, 0, 'the ledger is not read whole');
    // the new line, plus the file's first 256 bytes once per call (to notice a replaced file); the file is ~200 KB
    assert.ok(bytes <= Buffer.byteLength(add) + 2 * 256, 'only the new line (and the first bytes) were read: ' + bytes);
    assert.strictEqual(t.all.loops, 2001);
  } finally { fs.readFileSync = realRead; fs.readSync = realReadSync; }
});
