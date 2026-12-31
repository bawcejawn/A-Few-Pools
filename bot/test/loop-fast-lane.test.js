// 2026-12-31 (block 42391189): a 25,000 KOIN sale opened a +24,107 KOIN loop. The bot rebuilt its whole loop list and
// priced every loop and its extras before sending (~780 ms), and the other bot's trade landed ahead of ours in that
// block. With loops.fastLaneKoin set, the short KOIN loops through the pools that just moved are priced first, with the
// same pricing and rules; one paying fastLaneKoin+ goes out alone at once (same checks), and the other loops follow in
// the second transaction. Also: the bot's balances are read alongside its own pools, not after every pool read.
// Each test fails on the code before the change.
const test = require('node:test');
const assert = require('node:assert');
const os = require('os');
const fs = require('fs');
const path = require('path');
const { Bot } = require('../src/bot');
const { ADDR } = require('../src/chain');

const E8 = 100000000n;
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'kcbot-fast-'));
const notifier = { async send() { return true }, dailyDue() { return null } };
const fakeSigner = { getAddress: () => '1BotAddressxxxxxxxxxxxxxxxxxxxxxx' };
const X = '1Xtokenxxxxxxxxxxxxxxxxxxxxxxxxxx', Y = '1Ytokenxxxxxxxxxxxxxxxxxxxxxxxxxx';

// A, B: KOIN/X; C, D: KOIN/Y with a small gap that pays now. Someone sells hard into B: A>B pays a lot
function setup(loops = {}) {
  const res = { A: [10000n, 10000n], B: [10000n, 10000n], C: [10000n, 10000n], D: [10100n, 9900n] };
  const pair = (id, t) => ({ id, token0: { id: 'koin', decimals: 8 }, token1: { id: t, decimals: 8 }, reserve0: String(res[id][0]), reserve1: String(res[id][1]), reserveUSD: '1000' });
  const api = { result: [pair('A', X), pair('B', X), pair('C', Y), pair('D', Y)] };
  const origFetch = global.fetch;
  global.fetch = async url => ({ ok: true, json: async () => (String(url).includes('tokens.koindx') ? { tokens: [{ address: X }, { address: Y }, { address: 'koin' }] } : api) });
  let height = 100;
  const moved = new Map(), calls = [];
  const chain = {
    async head() { this.lastHead = { height, id: '0xh' + height }; return this.lastHead; },
    async reserves(id) { calls.push('reserves:' + id); const r = res[id]; return { a: r[0] * E8, b: r[1] * E8 }; },
    async token0() { return ADDR.KOIN; },
    async ownPools() { calls.push('ownPools'); return []; },
    async balance(t) { calls.push('balance:' + t); return t === 'koin' || t === ADDR.KOIN ? 5000n * E8 : 0n; },
    async mana() { calls.push('mana'); return 1000n * E8; },
    async poolMoves() { const m = new Map(moved); moved.clear(); m.movers = []; m.gains = new Map(); return m; },
  };
  const bot = new Bot({
    mode: 'live', rpc: ['http://127.0.0.1:8080'], producerAddress: '1DAHmrQJMAbn4FmMMrew78wPUizjVdbBrd', reserveKoin: 100, lowBalanceKoin: 150, pollMs: 3000, remotePause: false,
    vhp: { enabled: false, minEdgePct: 1, slippagePct: 0.5, minTradeKoin: 1, sweepMinVhp: 1 },
    loops: { enabled: true, starts: ['koin'], alsoStart: [], minProfitKoin: 0.001, keepProfitPct: 50, includeUnlisted: false, allowTokens: [], minPoolUsd: 1, scanEverySec: 60, maxRounds: 10, nearEdge: 0.995, chainExtras: true, ...loops },
    paper: { startKoin: 1000 },
  }, { chain, dataDir: tmp(), notifier, signer: fakeSigner });
  bot.guardOffToken = () => true; bot.guardOffCodeNow = async () => true;
  const dump = () => { height++; res.B = [11000n, 9100n]; moved.set('B', { a: res.B[0] * E8, b: res.B[1] * E8 }); };
  const warm = async () => { await chain.head(); await bot.loopFind(0); height++; await chain.head(); };
  return { bot, chain, calls, dump, warm, done: () => { global.fetch = origFetch; } };
}
const ids = l => l.edges.map(e => e.p.id).join('>');

test('a big gap in a pool that just moved is priced and handed on before the rest of the loop list', async () => {
  const { bot, calls, dump, warm, done } = setup({ fastLaneKoin: 10 });
  try {
    await warm(); dump(); await bot.chain.head(); calls.length = 0;
    const f = await bot.loopFind(0);
    assert.ok(f && f.fastLane, 'the fast lane took it');
    assert.match(ids(f.best.l), /^(A>B|B>A)$/);
    assert.ok(f.best.plan.profit >= 10n * E8);
    assert.deepStrictEqual(f.best.extra || [], [], 'it goes alone');
    assert.ok(!calls.includes('reserves:C') && !calls.includes('reserves:D'), 'the loops through pools that did not move are not priced first');
    assert.strictEqual(bot.cycles, null, 'the full loop list is built after, not before');
  } finally { done(); }
});

test('the fast lane prices the loop exactly as the full pass does; off (0) or under its size, nothing changes', async () => {
  const a = setup({ fastLaneKoin: 10 }), b = setup({ fastLaneKoin: 0 }), c = setup({ fastLaneKoin: 1e9 });
  try {
    const r = [];
    for (const s of [a, b, c]) { await s.warm(); s.dump(); await s.bot.chain.head(); r.push(await s.bot.loopFind(0)); }
    assert.ok(r[0].fastLane && !r[1].fastLane && !r[2].fastLane);
    for (const k of ['amountIn', 'amountOut', 'profit']) {
      assert.strictEqual(r[0].best.plan[k], r[1].best.plan[k]);
      assert.strictEqual(r[2].best.plan[k], r[1].best.plan[k]);
    }
    assert.strictEqual(ids(r[0].best.l), ids(r[1].best.l));
    assert.ok(r[1].best.extra.length >= 1, 'the full pass still has its extra loop (C/D)');
    assert.deepStrictEqual(r[2].best.extra.map(x => ids(x.l)), r[1].best.extra.map(x => ids(x.l)), 'under the fast lane size: same group as before');
  } finally { a.done(); b.done(); c.done(); }
});

test('the fast-lane loop goes first and alone; the extras go behind it in the second transaction', async () => {
  const { bot, dump, warm, done } = setup({ fastLaneKoin: 10 });
  try {
    await warm(); dump(); await bot.chain.head();
    const f = await bot.loopFind(0);
    const sent = [];
    bot.loopReady = async it => ({ ...it, pathIds: ['koin'], minOut: it.plan.amountIn, info: {} });
    bot.loopReconcile = async () => {}; bot.loopBook = async () => {};
    const lf = bot.loopFind.bind(bot); let fullAfter = null;
    bot.loopFind = async (...a) => { fullAfter = sent.length; return lf(...a); };
    bot.loopTrade = async ({ best, ready, ch }) => {
      const group = ready || [best, ...(best.extra || [])];
      sent.push({ loops: group.map(g => ids(g.l)), after: ch && ch.after ? ch.after.id : null });
      if (ch && ch.onSubmitted) ch.onSubmitted({ id: '0xtx1' });
      return 'sent';
    };
    await bot.loopCheck(0, f);
    assert.strictEqual(sent.length, 2);
    assert.deepStrictEqual(sent[0], { loops: [ids(f.best.l)], after: null }, 'first: the big loop alone');
    assert.strictEqual(fullAfter, 1, 'the rest of the loops were priced once the big one was with the node');
    assert.strictEqual(sent[1].after, '0xtx1', 'second: right behind it');
    assert.ok(sent[1].loops.length >= 1 && !sent[1].loops.includes(ids(f.best.l)), 'the extras, never the big loop again');
  } finally { done(); }
});

test('the fast lane looks only at KOIN loops through pools that moved, and not when nothing moved', () => {
  const { bot, done } = setup({ fastLaneKoin: 10 });
  try {
    bot.scan = { peg: new Map() };
    const P = (id, t0, t1) => ({ id, t0, t1, r0: 1000, r1: 1000, usd: 1000 });
    const pools = [P('A', 'koin', X), P('B', 'koin', X), P('C', 'koin', Y), P('D', 'koin', Y), P('E', X, Y)];
    const got = bot.fastLaneLoops(new Set(['B']), pools, () => true, bot.cfg.loops);
    assert.ok(got.length >= 1);
    for (const l of got) { assert.strictEqual(l.start, 'koin'); assert.ok(l.edges.some(e => e.p.id === 'B')); assert.ok(l.edges.length <= 3); }
    assert.deepStrictEqual(bot.fastLaneLoops(new Set(), pools, () => true, bot.cfg.loops), []);
    assert.ok(!bot.fastLaneOn({ fastLaneKoin: 0 }) && bot.fastLaneOn({}) && bot.fastLaneOn({ fastLaneKoin: 10 }), 'on at 100 KOIN unless set (Carl 2026-12-31), 0 = off');
  } finally { done(); }
});

test('the bot balances are read alongside its own pools, before the pool reads', async () => {
  const { bot, calls, warm, done } = setup({});
  try {
    await warm(); calls.length = 0;
    bot.cycles = null; await bot.loopFind(0);
    const firstPool = calls.findIndex(x => x.startsWith('reserves:')), wallet = calls.indexOf('mana');
    assert.ok(wallet >= 0 && firstPool >= 0 && wallet < firstPool, calls.join(' '));
  } finally { done(); }
});

test('no fast lane when KOIN loops are off (loops.starts without koin)', async () => {
  const { bot, dump, warm, done } = setup({ fastLaneKoin: 10, starts: ['1Ztokenxxxxxxxxxxxxxxxxxxxxxxxxxx'] });
  try {
    assert.ok(!bot.fastLaneOn(bot.cfg.loops));
    await warm(); dump(); await bot.chain.head();
    const f = await bot.loopFind(0);
    assert.ok(!(f && f.fastLane));
  } finally { done(); }
});

test('the extras wait for the next round when the full pass no longer prices the very loop that was sent', async () => {
  const { bot, dump, warm, done } = setup({ fastLaneKoin: 10 });
  try {
    await warm(); dump(); await bot.chain.head();
    const f = await bot.loopFind(0);
    const sent = [];
    bot.loopReady = async it => ({ ...it, pathIds: ['koin'], minOut: it.plan.amountIn, info: {} });
    bot.loopReconcile = async () => {}; bot.loopBook = async () => {};
    const lf = bot.loopFind.bind(bot);
    // a new block came in while the big loop was with the node: its pools read differently now
    bot.loopFind = async (...a) => { await bot.chain.head(); bot.chain.lastHead = { ...bot.chain.lastHead, height: bot.chain.lastHead.height + 1 }; return lf(...a); };
    bot.loopTrade = async ({ best, ready, ch }) => { sent.push((ready || [best]).map(g => ids(g.l))); if (ch && ch.onSubmitted) ch.onSubmitted({ id: '0xtx1' }); return 'sent'; };
    await bot.loopCheck(0, f);
    assert.deepStrictEqual(sent, [[ids(f.best.l)]], 'only the big loop went');
  } finally { done(); }
});
