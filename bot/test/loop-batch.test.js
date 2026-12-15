// Carl, 2026-12-07: "do a full audit of the bot ... find ways to make it better without taking away profitability".
// Audit (chain scan 12-04..12-08): after one outside trade the bot closed ~160 small loops one per transaction, one per
// block, so a burst took ~50 minutes while others traded the same pools. Now loops that pay at the same moment and
// share no pool go out together in one transaction, each with its own minimum return. Also: a "quiet market" note in
// the watching line, so a long stretch with no trades on the whole chain reads as the market, not the bot.
const test = require('node:test');
const assert = require('node:assert');
const os = require('os');
const fs = require('fs');
const path = require('path');
const { Bot } = require('../src/bot');
const { ADDR } = require('../src/chain');

const E8 = 100000000n;
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'kcbot-batch-'));
const notifier = { async send() { return true }, dailyDue() { return null } };
const fakeSigner = { getAddress: () => '1BotAddressxxxxxxxxxxxxxxxxxxxxxx' };
const TOK = ['1Xtokenxxxxxxxxxxxxxxxxxxxxxxxxxx', '1Ytokenxxxxxxxxxxxxxxxxxxxxxxxxxx', '1Ztokenxxxxxxxxxxxxxxxxxxxxxxxxxx'];

// each token has two KOIN pools, A_<t> (token cheap) and B_<t> (token dear): one paying loop per token, no shared pool.
// shared: true adds the same pool to two loops (Y's cheap pool is X's cheap pool)
function setup({ rpc = ['http://127.0.0.1:8080'], loops = {}, wallet = {}, shared = false, apiGap = false } = {}) {
  const pools = [];
  const pid = (side, t) => (shared && side === 'A' && t === TOK[1] ? 'A_' + TOK[0] : side + '_' + t);
  for (const t of TOK) for (const side of ['A', 'B']) if (!pools.some(p => p.id === pid(side, t) && p.token1.id === t)) pools.push({ id: pid(side, t), token0: { id: 'koin', decimals: 8 }, token1: { id: t, decimals: 8 }, reserve0: apiGap && side === 'B' ? '10500' : '10000', reserve1: apiGap && side === 'A' ? '10500' : '10000', reserveUSD: '1000' });
  const api = { result: pools };
  const origFetch = global.fetch;
  global.fetch = async url => ({ ok: true, json: async () => (String(url).includes('tokens.koindx') ? { tokens: [...TOK.map(address => ({ address })), { address: 'koin' }] } : api) });
  const sent = [];
  const w = { koin: 1000n * E8, mana: 1000n * E8, ...wallet };
  const chain = {
    sent,
    async head() { return { height: Date.now() } },
    async reserves(id) { return id.startsWith('A_') ? { a: 10000n * E8, b: 10500n * E8 } : { a: 10500n * E8, b: 10000n * E8 } },
    async token0() { return ADDR.KOIN },
    async ownPools() { return [] },
    async balance(t) { return t === 'koin' ? w.koin : 0n },
    async mana() { return w.mana },
    async approveOp(t, o, v) { return { kind: 'approve', t, v } },
    async swapOp(o, i, m, p) { return { kind: 'swap', amountIn: i, minOut: m, path: p } },
    async send(signer, ops, rc) { sent.push({ ops, rc }); if (chain.fail && chain.fail(ops)) throw new Error(chain.fail(ops)); return { id: '0xtx' + sent.length, receipt: { rc_used: '500000000' } } },
    async verify() { return { ok: true, sources: 1, bad: [] } },
  };
  const bot = new Bot({
    mode: 'live', rpc, producerAddress: '1DAHmrQJMAbn4FmMMrew78wPUizjVdbBrd', reserveKoin: 100, lowBalanceKoin: 150, pollMs: 3000, remotePause: false,
    vhp: { enabled: false, minEdgePct: 1, slippagePct: 0.5, minTradeKoin: 1, sweepMinVhp: 1 },
    loops: { enabled: true, starts: ['koin'], minProfitKoin: 0.001, keepProfitPct: 50, includeUnlisted: false, allowTokens: [], minPoolUsd: 1, scanEverySec: 60, maxRounds: 1, ...loops },
    paper: { startKoin: 1000 },
  }, { chain, dataDir: tmp(), notifier, signer: fakeSigner });
  bot.guardOffToken = () => true; bot.guardOffCodeNow = async () => true; // not a Bot Guard test (AB-068 has its own)
  bot.records = [];
  const rec = bot.record.bind(bot); bot.record = e => { bot.records.push(e); return rec(e); };
  return { bot, chain, done: () => { global.fetch = origFetch; } };
}
const swapsIn = ops => ops.filter(o => o.kind === 'swap');

test('own node: loops that pay at once and share no pool go out in ONE transaction, each with its own minimum', async () => {
  const { bot, chain, done } = setup();
  try {
    await bot.loopCheck();
    assert.strictEqual(chain.sent.length, 1, 'one transaction');
    const swaps = swapsIn(chain.sent[0].ops);
    assert.strictEqual(swaps.length, 3, 'three loops in it');
    for (const s of swaps) assert.ok(s.minOut > s.amountIn, 'every loop must come back with more than it put in, or the whole transaction cancels');
    assert.strictEqual(chain.sent[0].rc, 3n * 20n * E8, 'mana ceiling: one loop\'s 20 KOIN for each loop');
    assert.strictEqual(bot.stats.loops, 3, 'each loop is counted');
    const loops = bot.records.filter(r => r.kind === 'loop');
    assert.strictEqual(loops.length, 3);
    assert.ok(loops.every(r => r.tx === '0xtx1' && r.batch === 3), 'same transaction id on each row');
    assert.strictEqual(loops.filter(r => r.manaUsed).length, 1, 'the transaction\'s mana is counted once, not three times');
    assert.strictEqual(new Set(loops.map(r => r.path[1])).size, 3, 'one loop per token');
  } finally { done(); }
});

test('two loops through the same pool: the second is priced on the pool as the first leaves it (here its gap is gone, so it waits)', async () => {
  const { bot, chain, done } = setup({ shared: true });
  try {
    await bot.loopCheck();
    assert.ok(chain.sent.length >= 1);
    for (const s of chain.sent) {
      const used = swapsIn(s.ops).map(o => o.path[1]);
      assert.ok(!(used.includes(TOK[0]) && used.includes(TOK[1])), 'X and Y share pool A_X: the first loop closes its gap, so the second no longer pays');
    }
    assert.strictEqual(swapsIn(chain.sent[0].ops).length, 2, 'the best of X/Y plus Z');
  } finally { done(); }
});

test('public node (no exact reserves every block): one loop per transaction, as before', async () => {
  const { bot, chain, done } = setup({ rpc: ['https://api.koinos.io'], apiGap: true });
  try {
    await bot.loopCheck();
    for (const s of chain.sent) assert.strictEqual(swapsIn(s.ops).length, 1);
    assert.strictEqual(chain.sent.length, 1, 'maxRounds 1: one loop');
  } finally { done(); }
});

test('loops.batchMax 1 turns it off', async () => {
  const { bot, chain, done } = setup({ loops: { batchMax: 1 } });
  try {
    await bot.loopCheck();
    assert.strictEqual(chain.sent.length, 1);
    assert.strictEqual(swapsIn(chain.sent[0].ops).length, 1);
    assert.strictEqual(chain.sent[0].rc, undefined, 'single loop keeps the normal ceiling');
  } finally { done(); }
});

test('batch size is capped by loops.batchMax and by the mana room (each loop keeps its own 20 KOIN ceiling)', async () => {
  let t = setup({ loops: { batchMax: 2 } });
  try { await t.bot.loopCheck(); assert.strictEqual(swapsIn(t.chain.sent[0].ops).length, 2); } finally { t.done(); }
  // mana 100: the best loop is sized to all the KOIN the mana allows, so a group's bigger ceiling would not fit next to it
  t = setup({ wallet: { mana: 100n * E8 } });
  try { await t.bot.loopCheck(); assert.strictEqual(t.chain.sent.length, 1); assert.strictEqual(swapsIn(t.chain.sent[0].ops).length, 1, 'capital + mana: no group'); } finally { t.done(); }
});

test('a refused group: nothing is parked, the best loop goes again alone at once, and groups pause for a while', async () => {
  const { bot, chain, done } = setup();
  chain.fail = ops => (swapsIn(ops).length > 1 ? 'transaction reverted (min-return not met); nothing traded' : null);
  try {
    await bot.loopCheck();
    assert.strictEqual(chain.sent.length, 2, 'group tried, then the best loop alone');
    assert.strictEqual(swapsIn(chain.sent[1].ops).length, 1);
    assert.strictEqual(bot.stats.loops, 1, 'only the loop that went through is counted');
    assert.ok(!bot.badLoops || bot.badLoops.size === 0, 'no loop parked: the group failing does not say which one was bad');
    assert.ok(bot.batchOffUntil > Date.now(), 'groups pause');
    assert.ok(bot.records.some(r => r.kind === 'loop-batch-refused' && r.n === 3));
    // next block: one loop per transaction while paused
    chain.sent.length = 0; chain.fail = null; bot.blockRes = new Map();
    await bot.loopCheck();
    assert.ok(chain.sent.every(s => swapsIn(s.ops).length === 1));
  } finally { done(); }
});

test('a refused single loop is still parked as before', async () => {
  const { bot, chain, done } = setup({ loops: { batchMax: 1 } });
  chain.fail = () => 'from has not authorized transfer';
  try {
    await bot.loopCheck();
    assert.strictEqual(bot.badLoops.size, 1);
    assert.strictEqual(bot.stats.loops, 0);
  } finally { done(); }
});

test('an extra loop that fails its checks is left out; the rest still go', async () => {
  const { bot, chain, done } = setup();
  const v = bot.verified.bind(bot);
  bot.verified = async (pairs, reals, what) => (what.includes(TOK[2]) ? false : v(pairs, reals, what));
  try {
    await bot.loopCheck();
    assert.strictEqual(chain.sent.length, 1);
    const paths = swapsIn(chain.sent[0].ops).map(o => o.path.join('>'));
    assert.ok(!paths.some(p => p.includes(TOK[2])), 'Z loop (nodes disagree) not sent');
    assert.strictEqual(paths.length, 2);
  } finally { done(); }
});

test('paper mode: each loop in a group moves its own shadow pools and is booked once', async () => {
  const { bot, done } = setup();
  bot.live = false; bot.cfg.mode = 'paper'; bot.paper = { koin: 1000n * E8, vhp: 0n, tokens: {} };
  try {
    const before = bot.paper.koin;
    await bot.loopCheck();
    assert.strictEqual(bot.stats.loops, 3);
    assert.ok(bot.paper.koin > before);
    bot.blockRes = new Map();
    await bot.loopCheck();
    assert.strictEqual(bot.stats.loops, 3, 'shadow pools moved: the same gaps are not taken twice');
  } finally { done(); }
});

test('quiet market: the watching line says how long no watched pool has moved', async () => {
  const { bot, done } = setup();
  try {
    const t0 = 1_000_000_000_000;
    bot.blockRes = new Map([['P1', Promise.resolve({ a: 1n, b: 2n })], ['P2', Promise.reject(new Error('x'))]]);
    bot.blockRes.get('P2').catch(() => {});
    await bot.noteMoves(t0);
    assert.strictEqual(bot.quietLine(t0 + 10 * 60e3), '', 'under 30 min: nothing');
    assert.match(bot.quietLine(t0 + 95 * 60e3), /quiet market: no watched pool has moved for 1 h 35 min \(since the bot started\)/);
    bot.blockRes = new Map([['P1', Promise.resolve({ a: 1n, b: 2n })]]);
    await bot.noteMoves(t0 + 60 * 60e3);
    assert.match(bot.quietLine(t0 + 95 * 60e3), /1 h 35 min/, 'same reserves: still quiet');
    bot.blockRes = new Map([['P1', Promise.resolve({ a: 2n, b: 1n })]]);
    await bot.noteMoves(t0 + 90 * 60e3);
    assert.strictEqual(bot.quietLine(t0 + 100 * 60e3), '', 'a pool moved 10 min ago');
    assert.match(bot.quietLine(t0 + 150 * 60e3), /for 1 h 0 min; nobody has traded/);
    assert.doesNotMatch(bot.quietLine(t0 + 150 * 60e3), /since the bot started/);
  } finally { done(); }
});

test('group size counts the node\'s half-the-mana limit per transaction and leaves mana for the biggest loop', () => {
  const { bot, done } = setup();
  try {
    const mk = (id, inK) => ({ l: { start: 'koin' }, hops: [{ pool: 'A' + id }, { pool: 'B' + id }], plan: { amountIn: BigInt(inK) * E8 }, value: BigInt(10 - id) });
    const pays = [mk(1, 1), mk(2, 1), mk(3, 1), mk(4, 1)];
    // mana 85: 80 above the 5 reserve would fit 4 ceilings of 20, but one transaction may reserve only half (42): 2 loops
    assert.strictEqual(bot.batchExtras(pays[0], pays, { koin: 10000n * E8, mana: 85n * E8 }).length, 1);
    assert.strictEqual(bot.batchExtras(pays[0], pays, { koin: 10000n * E8, mana: 1000n * E8 }).length, 3, 'plenty of mana: batchMax 4');
    // a big extra loop that would leave no room for the group's extra mana ceiling is skipped, a small one still joins
    const big = [mk(1, 1), mk(2, 950), mk(3, 1)];
    const ex = bot.batchExtras(big[0], big, { koin: 10000n * E8, mana: 1000n * E8 });
    assert.deepStrictEqual(ex.map(p => p.hops[0].pool), ['A3']);
    bot.batchOffUntil = Date.now() + 60e3;
    assert.strictEqual(bot.batchExtras(pays[0], pays, { koin: 10000n * E8, mana: 1000n * E8 }).length, 0, 'paused after a refusal');
    bot.batchOffUntil = Date.now() - 1;
    assert.strictEqual(bot.batchExtras(pays[0], pays, { koin: 10000n * E8, mana: 1000n * E8 }).length, 3, 'back by itself once the pause is over');
  } finally { done(); }
});

test('with the Bot Guard on, every loop in a group gets its own one-time KOIN allowance right before its swap', async () => {
  const { bot, chain, done } = setup();
  bot.guardOn = true; bot.address = fakeSigner.getAddress();
  chain.guardAllowanceOp = async (b, token, caller) => ({ kind: 'guard', token, caller });
  try {
    await bot.loopCheck();
    const ops = chain.sent[0].ops;
    assert.strictEqual(swapsIn(ops).length, 3);
    ops.forEach((o, i) => { if (o.kind === 'swap') assert.strictEqual(ops[i - 1].kind, 'guard', 'allowance directly before each swap'); });
    assert.strictEqual(ops.filter(o => o.kind === 'guard').length, 3);
  } finally { done(); }
});

test('a group that does not fit next to a pending transaction (mana busy) resends the best loop alone at once', async () => {
  const { bot, chain, done } = setup();
  chain.fail = ops => (swapsIn(ops).length > 1 ? '{"error":"insufficient pending account resources","code":104}' : null);
  try {
    await bot.loopCheck();
    assert.strictEqual(chain.sent.length, 2);
    assert.strictEqual(bot.stats.loops, 1);
    assert.ok(!bot.badLoops || bot.badLoops.size === 0);
    assert.ok(!bot.records.some(r => r.kind === 'loop-batch-refused'), 'not a refusal of the group');
  } finally { done(); }
});

test('paused during the pass: nothing signed, nothing parked, no refusal lines', async () => {
  const { bot, chain, done } = setup();
  bot.isPaused = async () => true;
  const lines = []; const log = bot.log.bind(bot); bot.log = (m, x) => { lines.push(m); return log(m, x); };
  try {
    await bot.loopCheck();
    assert.strictEqual(chain.sent.length, 0);
    assert.ok(!bot.badLoops || bot.badLoops.size === 0);
    assert.ok(!lines.some(l => /refused/.test(l)));
    assert.ok(!bot.records.some(r => /refused/.test(r.kind)));
  } finally { done(); }
});

test('groups never switch off for good: each refusal in a row doubles the pause (30 min, 1 h, 2 h ... max 24 h), single loops keep trading, and groups come back by themselves', async () => {
  const { bot, chain, done } = setup();
  const refuse = ops => (swapsIn(ops).length > 1 ? 'transaction reverted (min-return not met); nothing traded' : null);
  chain.fail = refuse;
  const pauseMin = () => Math.round((bot.batchOffUntil - Date.now()) / 60e3);
  try {
    const seen = [];
    for (let i = 0; i < 8; i++) {
      bot.batchOffUntil = 0; bot.blockRes = new Map(); chain.sent.length = 0;
      const loopsBefore = bot.stats.loops;
      await bot.loopCheck();
      seen.push(pauseMin());
      assert.strictEqual(bot.stats.loops, loopsBefore + 1, 'the best loop still traded alone right away');
      assert.ok(!bot.badLoops || bot.badLoops.size === 0, 'nothing parked');
    }
    assert.deepStrictEqual(seen, [30, 60, 120, 240, 480, 960, 1440, 1440], 'doubles, capped at 24 h, never off for good');
    // while paused: one loop per transaction, no group tried
    bot.blockRes = new Map(); chain.sent.length = 0;
    await bot.loopCheck();
    assert.ok(chain.sent.length >= 1 && chain.sent.every(x => swapsIn(x.ops).length === 1), 'one loop per transaction while paused');
    // pause over (no restart, nobody at the PC): groups are tried again, and one that goes through resets the count
    chain.fail = null; bot.batchOffUntil = Date.now() - 1; bot.blockRes = new Map(); chain.sent.length = 0;
    await bot.loopCheck();
    assert.strictEqual(swapsIn(chain.sent[0].ops).length, 3, 'group again');
    assert.strictEqual(bot.batchRefusals, 0, 'count starts again');
    chain.fail = refuse; bot.blockRes = new Map();
    await bot.loopCheck();
    assert.strictEqual(pauseMin(), 30, 'next refusal is back to the short pause');
  } finally { done(); }
});

test('odd pause settings (0, negative, not a number) fall back to the defaults, so groups always pause after a refusal', async () => {
  for (const loops of [{ failCooldownMin: 0, batchMaxPauseHours: 'x' }, { failCooldownMin: -5, batchMaxPauseHours: 0 }, { failCooldownMin: 'abc', batchMaxPauseHours: -1 }]) {
    const { bot, chain, done } = setup({ loops });
    chain.fail = ops => (swapsIn(ops).length > 1 ? 'transaction reverted (min-return not met); nothing traded' : null);
    try {
      await bot.loopCheck();
      assert.ok(Number.isFinite(bot.batchOffUntil) && bot.batchOffUntil > Date.now() + 29 * 60e3, JSON.stringify(loops));
      assert.strictEqual(bot.stats.loops, 1, 'best loop still traded alone');
    } finally { done(); }
  }
});

// Carl 2026-12-08: the window said "best +0.0010 KOIN, min 0.001" and nothing traded. The best was just under the
// minimum (shown rounded to 4 decimals). A loop paying exactly the minimum IS taken; one a hair under is not; the
// window now shows small amounts with 8 decimals so the two can't look the same.
test('minimum profit: exactly the minimum is taken, a hair under is not, and the window shows the real best', async () => {
  const probe = setup({ loops: { batchMax: 1, minProfitKoin: 1e6 } });
  let best;
  try { await probe.bot.loopFind(0); best = probe.bot.lastLoopBest; } finally { probe.done(); }
  assert.ok(best > 0);
  const at = setup({ loops: { batchMax: 1, minProfitKoin: best } });
  try { await at.bot.loopCheck(); assert.strictEqual(at.bot.stats.loops, 1, 'exactly the minimum: taken'); } finally { at.done(); }
  const under = setup({ loops: { batchMax: 1, minProfitKoin: best + 1e-6 } });
  try { await under.bot.loopCheck(); assert.strictEqual(under.bot.stats.loops, 0, 'just under: not taken'); } finally { under.done(); }
  const { amt } = require('../src/bot');
  assert.strictEqual(amt(0.00096), '0.00096000', 'shown as 0.00096000, not rounded up to 0.0010');
  assert.match(fs.readFileSync(path.join(__dirname, '..', 'src', 'bot.js'), 'utf8'), /best \+\$\{this\.lastLoopBest == null \? '\?' : amt\(this\.lastLoopBest\)\}/, 'watching line uses amt()');
});
