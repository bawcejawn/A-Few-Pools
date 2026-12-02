// T2.2: regression tests for how the bot's KOIN rules work TOGETHER (PRs #36-#48 were tested one rule at a time).
// Rules: loops first (#36/#38), loop float only while loops pay (#38/#40), 500 KOIN standing bankroll (#46),
// mana kept for VHP buys (#39/#43/#47). The question each test answers: does one rule hold back money or mana
// for something another rule has already made impossible?
const test = require('node:test');
const assert = require('node:assert');
const os = require('os');
const fs = require('fs');
const path = require('path');
const { Bot } = require('../src/bot');
const { ADDR } = require('../src/chain');

const E8 = 100000000n;
const K = n => BigInt(n) * E8;
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'kcbot-rules-'));
const notifier = { async send() { return true }, dailyDue() { return null } };
function cfg(over = {}, loops = {}) {
  return {
    mode: 'paper', rpc: [], producerAddress: '1DAHmrQJMAbn4FmMMrew78wPUizjVdbBrd', reserveKoin: 100, lowBalanceKoin: 150, pollMs: 3000, remotePause: false,
    vhp: { enabled: true, minEdgePct: 1, slippagePct: 0.5, minTradeKoin: 1, sweepMinVhp: 1, bigEdgePct: 3 },
    loops: { enabled: true, starts: ['koin'], alsoStart: [], minProfitKoin: 0.5, keepProfitPct: 50, includeUnlisted: false, allowTokens: [], minPoolUsd: 1, scanEverySec: 60,
      loopManaKoin: 0, loopsFirstMinKoin: 1, bankrollKoin: 500, floatKoin: 1000, floatHoldMin: 30, floatOverrideEdgePct: 15, ...loops },
    paper: { startKoin: 1500 }, vhpManaReserveKoin: 2000, ...over,
  };
}
// ~9.7% VHP edge pool (330k VHP / 300k KOIN)
function mockChain(res = { a: 330000n * E8, b: 300000n * E8 }) {
  return {
    async head() { return { height: Date.now() } }, async reserves() { return { ...res } }, async token0() { return ADDR.VHP },
    async balance() { return 0n }, async mana() { return 0n }, async allowance() { return 0n },
    verifyResult: { ok: true, sources: 3, bad: [] }, async verify() { return this.verifyResult },
  };
}
const mk = (over, loops, res) => new Bot(cfg(over, loops), { chain: mockChain(res), dataDir: tmp(), notifier });
const hot = b => { b.lastGoodLoopAt = Date.now(); return b; };

test('mana kept for VHP is never more than the VHP buy could really spend (loop float held while loops pay)', async () => {
  // 1,500 KOIN, 100 reserve, loops paying: the buy may only spend 1,500 - 100 - 1,000 float = 400
  const b = hot(mk());
  const plan = await b.vhpPlan();
  assert.strictEqual(plan.amountIn, K(400), 'what the buy really spends');
  const w = { koin: K(1500), mana: K(1500), vhp: 0n };
  assert.strictEqual(b.vhpManaReserve(w), K(400), 'mana held for VHP = what the buy can spend, not 900');
  // mana at 410: 10 above a 400 hold would pause loops, but at 910 (510 above) loops must run.
  // Before this fix the hold was 900 (it ignored the float), so loops paused at 910 for a buy that could not happen.
  assert.strictEqual(b.manaHeld({ koin: K(1500), mana: K(910) }, 'KOIN loops'), false);
  assert.strictEqual(b.manaHeld({ koin: K(1500), mana: K(410) }, 'KOIN loops'), true, 'still held at the real reserve');
});

test('when loops are quiet the float is released, and the mana hold grows to match (#47 behaviour kept)', async () => {
  const b = mk(); // no good loop yet: only the 500 bankroll is kept
  await b.vhpPlan();
  assert.strictEqual(b.vhpManaReserve({ koin: K(1500), mana: K(1500) }), K(900));
  const off = mk({}, { enabled: false }); // loops off: nothing kept for loops
  await off.vhpPlan();
  assert.strictEqual(off.vhpManaReserve({ koin: K(1500), mana: K(1500) }), K(1400));
  // loops off but small buys still leave loopManaKoin: the hold leaves it out too (small gap, ~1.7%)
  const offKeep = mk({}, { enabled: false, loopManaKoin: 300 }, { a: 306000n * E8, b: 300000n * E8 });
  assert.strictEqual((await offKeep.vhpPlan()).amountIn, K(1100));
  assert.strictEqual(offKeep.vhpManaReserve({ koin: K(1500), mana: K(1500) }), K(1100));
  // no cfg.loops at all: no crash, nothing kept for loops
  const bare = mk(); delete bare.cfg.loops;
  assert.strictEqual(bare.loopFloat(1), 0n);
});

test('a very big VHP gap may use the float: the mana hold follows it', async () => {
  const b = hot(mk({}, {}, { a: 400000n * E8, b: 300000n * E8 })); // ~33% gap, over floatOverrideEdgePct 15
  const plan = await b.vhpPlan();
  assert.strictEqual(plan.amountIn, K(900), 'float released, bankroll kept');
  assert.strictEqual(b.vhpManaReserve({ koin: K(1500), mana: K(1500) }), K(900));
});

test('loops.loopManaKoin kept by small VHP buys is not held for VHP either', async () => {
  // a small (~1.7%) gap, under vhp.bigEdgePct 3: buys leave loopManaKoin 1,200 for loops (loops quiet)
  const b = mk({}, { loopManaKoin: 1200 }, { a: 306000n * E8, b: 300000n * E8 });
  const plan = await b.vhpPlan();
  assert.strictEqual(plan.amountIn, K(200), '1,500 - 100 - 1,200');
  assert.strictEqual(b.vhpManaReserve({ koin: K(1500), mana: K(1500) }), K(200));
  // a big gap (9.7%) may use that KOIN: the hold grows back to 900
  const big = mk({}, { loopManaKoin: 1200 });
  assert.strictEqual((await big.vhpPlan()).amountIn, K(900));
  assert.strictEqual(big.vhpManaReserve({ koin: K(1500), mana: K(1500) }), K(900));
});

test('vhpPlan and the mana hold always agree on what a buy may spend', async () => {
  for (const [label, loops, res, isHot] of [
    ['quiet', {}, undefined, false], ['hot', {}, undefined, true], ['hot, no float', { floatKoin: 0 }, undefined, true],
    ['hot, big gap', {}, { a: 400000n * E8, b: 300000n * E8 }, true], ['no bankroll', { bankrollKoin: 0 }, undefined, false],
  ]) {
    const b = mk({ vhpManaReserveKoin: 100000 }, loops, res); // a hold bigger than any buy, so it equals what the buy can spend
    if (isHot) hot(b);
    const plan = await b.vhpPlan();
    assert.strictEqual(b.vhpManaReserve({ koin: K(1500), mana: K(1500) }), plan.amountIn, label);
  }
});

test('the loop float lasts loops.floatHoldMin after the last good KOIN loop, then only the bankroll stays', async () => {
  const b = mk();
  b.lastGoodLoopAt = Date.now() - 29 * 60e3;
  assert.strictEqual(b.loopFloat(9.7), K(1000), '29 min after a good loop: float held');
  b.lastGoodLoopAt = Date.now() - 31 * 60e3;
  assert.strictEqual(b.loopFloat(9.7), K(500), '31 min: float released, bankroll stays');
  assert.strictEqual(b.loopFloat(15), K(500), 'gap at floatOverrideEdgePct: bankroll only');
  assert.strictEqual(mk({}, { floatKoin: 200 }).loopFloat(1), K(500), 'a float smaller than the bankroll never lowers it');
});

test('before the first price read the hold assumes a small gap (keeps loop money out of the hold, never more mana than a buy could use)', () => {
  const b = hot(mk()); // paper mode: the hold does not depend on the mode, and no key is ever needed
  assert.strictEqual(b.lastEdge, undefined);
  assert.strictEqual(b.vhpManaReserve({ koin: K(1500), mana: K(1500) }), K(400));
});
