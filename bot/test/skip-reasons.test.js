// "skipped": 4387 in a night's summary looked like 4387 missed loops (Carl, 2026-12-02). It never counted loops:
// it counts VHP buys the bot could not make (no free KOIN, or no mana to move it) and trades dropped because the
// nodes disagreed. The summary now says which, and the watching line says when other-token loops can't run at all.
const test = require('node:test');
const assert = require('node:assert');
const os = require('os');
const fs = require('fs');
const path = require('path');
const { Bot } = require('../src/bot');
const { ADDR } = require('../src/chain');

const E8 = 100000000n;
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'kcbot-skip-'));
const fakeSigner = { getAddress: () => '1BotAddressxxxxxxxxxxxxxxxxxxxxxx' };
const notifier = { async send() {} };
const cfg = (over = {}) => ({
  mode: 'live', rpc: [], producerAddress: '1DAHmrQJMAbn4FmMMrew78wPUizjVdbBrd', reserveKoin: 100, lowBalanceKoin: 150, pollMs: 3000, remotePause: false,
  vhp: { enabled: true, minEdgePct: 0.005, slippagePct: 0.5, minTradeKoin: 1, sweepMinVhp: 1, alertEdgePct: 0 },
  loops: { enabled: false, starts: ['koin'], minProfitKoin: 0.001 }, paper: { startKoin: 1000 }, ...over,
});
// VHP 2% under burn, 300k KOIN deep
const vhpPool = { a: BigInt(Math.round(300000 * 1.02 / 0.9975)) * E8, b: 300000n * E8 };
function chain({ koin, mana }) {
  return {
    async head() { return { height: Date.now() } }, async reserves() { return { ...vhpPool } }, async token0() { return ADDR.VHP },
    async balance(t) { return t === 'koin' ? koin * E8 : 0n }, async mana() { return mana * E8 }, async allowance() { return 0n },
    verifyResult: { ok: true, sources: 3, bad: [] }, async verify() { return this.verifyResult },
  };
}
const mk = w => new Bot(cfg(), { chain: chain(w), dataDir: tmp(), notifier, signer: fakeSigner });

test('a VHP gap with no KOIN free above the reserve is counted as vhpNoKoin', async () => {
  const bot = mk({ koin: 100n, mana: 100000n });
  assert.strictEqual(await bot.vhpPlan(), null);
  assert.strictEqual(bot.stats.skipped, 1);
  assert.deepStrictEqual(bot.summary().skippedWhy, { vhpNoKoin: 1 });
});

test('a VHP gap with KOIN but no mana to move it is counted as vhpNoMana, and the log says mana is the limit', async () => {
  const bot = mk({ koin: 700n, mana: 30n });
  for (let i = 0; i < 3; i++) assert.strictEqual(await bot.vhpPlan(), null);
  assert.strictEqual(bot.stats.skipped, 3);
  assert.deepStrictEqual(bot.summary().skippedWhy, { vhpNoMana: 3 });
  const log = fs.readFileSync(path.join(bot.dataDir, 'bot.log'), 'utf8');
  assert.match(log, /limit is mana: 0 usable of 30 mana, it refills by itself/);
});

test('KOIN all taken by the reserve and loop money is vhpNoKoin even when mana is also short; mana short with KOIN free is vhpNoMana', async () => {
  // loops on: 500 KOIN bankroll kept. 650 KOIN: 550 above the reserve, 50 after the bankroll.
  const loops = { enabled: true, starts: ['koin'], minProfitKoin: 0.001, bankrollKoin: 500 };
  const a = new Bot(cfg({ loops }), { chain: chain({ koin: 600n, mana: 20n }), dataDir: tmp(), notifier, signer: fakeSigner });
  await a.vhpPlan(); // 500 above reserve, all kept for loops: KOIN is the limit
  assert.deepStrictEqual(a.summary().skippedWhy, { vhpNoKoin: 1 });
  const b = new Bot(cfg({ loops }), { chain: chain({ koin: 650n, mana: 500n }), dataDir: tmp(), notifier, signer: fakeSigner });
  await b.vhpPlan(); // 50 KOIN free after the bankroll, but 465 usable mana - 500 kept leaves nothing: mana is the limit
  assert.deepStrictEqual(b.summary().skippedWhy, { vhpNoMana: 1 });
});

test('nodes disagreeing is counted as nodesDisagree; the total stays the sum of the reasons', async () => {
  const c = chain({ koin: 100n, mana: 100000n });
  const bot = new Bot(cfg(), { chain: c, dataDir: tmp(), notifier, signer: fakeSigner });
  await bot.vhpPlan();
  c.verifyResult = { ok: false, sources: 2, bad: [ADDR.VHP_PAIR] };
  assert.strictEqual(await bot.verified([ADDR.VHP_PAIR], [vhpPool], 'VHP buy'), false);
  const s = bot.summary();
  assert.deepStrictEqual(s.skippedWhy, { vhpNoKoin: 1, nodesDisagree: 1 });
  assert.strictEqual(s.skipped, 2);
});

test('a bot with the KOIN and mana to buy does not count a skip', async () => {
  const bot = mk({ koin: 100000n, mana: 100000n });
  const plan = await bot.vhpPlan();
  assert.ok(plan && plan.amountIn > 0n);
  assert.strictEqual(bot.stats.skipped, 0);
  assert.deepStrictEqual(bot.summary().skippedWhy, {});
});

// a vETH loop: vETH > KOIN > X > vETH, ~10% edge
const VETH = '1Tf1QKv3gVYLjq34yURSHw5ErTYbFjqTG', X = '1XtokenXXXXXXXXXXXXXXXXXXXXXXXXXXX';
const pairs = [
  { id: 'P1', t0: VETH, t1: 'koin', r0: 100, r1: 10000, usd: 5000, feeBps: 25, d0: 8, d1: 8 },
  { id: 'P2', t0: 'koin', t1: X, r0: 10000, r1: 10000, usd: 5000, feeBps: 25, d0: 8, d1: 8 },
  { id: 'P3', t0: X, t1: VETH, r0: 10000, r1: 110, usd: 5000, feeBps: 25, d0: 8, d1: 8 },
];
function loopBot(vethHeld) {
  const res = { P1: { a: 100n * E8, b: 10000n * E8 }, P2: { a: 10000n * E8, b: 10000n * E8 }, P3: { a: 10000n * E8, b: 110n * E8 } };
  const t0 = { P1: VETH, P2: ADDR.KOIN, P3: X };
  const c = {
    async head() { return { height: Date.now() } }, async reserves(id) { return { ...res[id] } }, async token0(id) { return t0[id] },
    async balance(t) { return t === 'koin' ? 100n * E8 : t === VETH ? vethHeld : 0n }, async mana() { return 100000n * E8 }, async allowance() { return 0n },
    async verify() { return { ok: true, sources: 3, bad: [] } },
  };
  const bot = new Bot(cfg({ vhp: { enabled: false }, loops: { enabled: true, starts: ['koin'], alsoStart: [VETH], minProfitKoin: 0.001, keepProfitPct: 50, minPoolUsd: 1, scanEverySec: 60, everyBlock: true } }),
    { chain: c, dataDir: tmp(), notifier, signer: fakeSigner });
  bot.scan = { koindx: pairs, listed: new Set([VETH, X, 'koin', ADDR.KOIN]) };
  bot.guardOffToken = () => true; bot.guardOffCodeNow = async () => true; // not a Bot Guard test (AB-068 has its own)
  bot.lastLoopScan = Date.now();
  return bot;
}

test('other-token loops: the watching line says when none could be priced because the bot holds none of the start token', async () => {
  const realFetch = globalThis.fetch;
  globalThis.fetch = async () => { throw new Error('offline in tests'); }; // price book: unknown price, loop never paid
  try {
    const none = loopBot(0n);
    await none.loopFind(0);
    assert.ok(none.lastWatchedOther >= 1, 'the vETH loop is watched');
    assert.strictEqual(none.lastOtherPriced, 0);
    await none.tick();
    assert.match(fs.readFileSync(path.join(none.dataDir, 'bot.log'), 'utf8'), /other-token loops watched \d+, paying 0 \(none priced: the bot holds none of their start tokens, mana is low, or they are parked after a refusal\)/);

    const some = loopBot(1n * E8);
    await some.loopFind(0);
    assert.ok(some.lastOtherPriced >= 1, 'holding vETH: its loop is really priced');
    await some.tick();
    assert.doesNotMatch(fs.readFileSync(path.join(some.dataDir, 'bot.log'), 'utf8'), /none priced/);
  } finally { globalThis.fetch = realFetch; }
});
