// Carl, 2026-12-02: buying VHP at every 0.005% gap makes many tiny buys for almost no extra VHP. vhp.stopEdgePct
// (off by default) buys only down to a chosen gap, so each KOIN goes in at a better price. The report now
// groups VHP buys by gap size so the trigger (vhp.minEdgePct) and the stop can be chosen from the bot's own data.
const test = require('node:test');
const assert = require('node:assert');
const os = require('os');
const fs = require('fs');
const path = require('path');
const { Bot } = require('../src/bot');
const { ADDR } = require('../src/chain');
require('../../js/loopcore.js');
const LoopCore = globalThis.LoopCore;

const E8 = 100000000n;
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'kcbot-stop-'));
const notifier = { async send() {} };
const cfg = (vhp = {}) => ({
  mode: 'paper', rpc: [], producerAddress: '1DAHmrQJMAbn4FmMMrew78wPUizjVdbBrd', reserveKoin: 100, lowBalanceKoin: 150, pollMs: 3000, remotePause: false,
  vhp: { enabled: true, minEdgePct: 0.005, slippagePct: 0.5, minTradeKoin: 1, sweepMinVhp: 1, ...vhp },
  loops: { enabled: false, starts: ['koin'], minProfitKoin: 0.001 }, paper: { startKoin: 1000000 },
});
const pool = pct => ({ a: BigInt(Math.round(300000 * (1 + pct / 100) / 0.9975)) * E8, b: 300000n * E8 });
const chain = res => ({ async head() { return { height: 1 } }, async reserves() { return { ...res } }, async token0() { return ADDR.VHP },
  verifyResult: { ok: true, sources: 3, bad: [] }, async verify() { return this.verifyResult } });
const mk = (vhp, pct) => new Bot(cfg(vhp), { chain: chain(pool(pct)), dataDir: tmp(), notifier });
const edgeAfter = (r, m) => { const out = LoopCore.simulate([{ rin: r.b, rout: r.a }], m); return (Number(r.a - out) * 0.9975 / Number(r.b + m) - 1) * 100; };

test('off by default: the buy is the full best size, exactly as before', async () => {
  const p = await mk({}, 2).vhpPlan();
  const r = pool(2);
  assert.strictEqual(p.amountIn, LoopCore.bestSize([{ rin: r.b, rout: r.a }], r.b).amountIn);
});

test('stopEdgePct 0.3 on a 2% gap: buys only down to 0.3%, at a better price per KOIN', async () => {
  const full = await mk({}, 2).vhpPlan();
  const p = await mk({ stopEdgePct: 0.3 }, 2).vhpPlan();
  const r = pool(2);
  assert.ok(p.amountIn > 0n && p.amountIn < full.amountIn);
  const after = edgeAfter(r, p.amountIn);
  assert.ok(after >= 0.3 && after < 0.3001, `gap left ${after}`);
  assert.ok(edgeAfter(r, p.amountIn + E8) < 0.3, 'one more KOIN would go under the stop');
  assert.ok(Number(p.gain) / Number(p.amountIn) > Number(full.gain) / Number(full.amountIn), 'more extra VHP per KOIN');
});

test('a gap at or just above the stop: no buy, and it is not counted as a skip or a top-up', async () => {
  for (const pct of [0.2, 0.3, 0.3001]) {
    const bot = mk({ stopEdgePct: 0.3 }, pct);
    assert.strictEqual(await bot.vhpPlan(), null, `gap ${pct}%`);
    assert.strictEqual(bot.stats.skipped, 0);
  }
});

test('report: VHP buys are grouped by gap size, with extra VHP per KOIN', () => {
  const { stats, block, edgeBucket } = require('../src/report');
  assert.strictEqual(edgeBucket(0.005), 'under 0.1%');
  assert.strictEqual(edgeBucket(0.7), '0.5-1%');
  assert.strictEqual(edgeBucket(12), '3% or more');
  const rows = [
    { kind: 'vhp-buy', edgePct: 0.01, koinIn: 10, vhpOut: 10.001, extraVhp: 0.001 },
    { kind: 'vhp-buy', edgePct: 0.02, koinIn: 10, vhpOut: 10.001, extraVhp: 0.001 },
    { kind: 'vhp-buy', edgePct: 1.5, koinIn: 1000, vhpOut: 1007, extraVhp: 7 },
  ];
  const s = stats(rows);
  assert.deepStrictEqual(s.byEdge['under 0.1%'], { buys: 2, koinIn: 20, extraVhp: 0.002 });
  assert.deepStrictEqual(s.byEdge['1-3%'], { buys: 1, koinIn: 1000, extraVhp: 7 });
  const out = block('Today', s);
  assert.match(out, /gap under 0\.1%\s+2 buys/);
  assert.match(out, /gap 1-3%\s+1 buys .*\(0\.70% per KOIN\)/);
});

// Carl, 2026-12-02: start at 1%, buy down to 0.25%; but when mana is over 70% and KOIN over 20,000, down to 0.001%
const carl = { minEdgePct: 1, stopEdgePct: 0.25, richStopEdgePct: 0.001, richManaPct: 70, richKoin: 20000 };
const W = (koin, mana) => ({ koin: BigInt(koin) * E8, mana: BigInt(mana) * E8, vhp: 0n });

test('rich rule: deeper stop only when mana is over 70% AND KOIN over 20,000', () => {
  const bot = mk(carl, 2);
  assert.strictEqual(bot.vhpStopFor(W(30000, 30000)), 0.001, 'flush: 100% mana, 30k KOIN');
  assert.strictEqual(bot.vhpStopFor(W(30000, 21001)), 0.001, '70.003% mana');
  assert.strictEqual(bot.vhpStopFor(W(30000, 21000)), 0.25, 'exactly 70% is not over 70%');
  assert.strictEqual(bot.vhpStopFor(W(30000, 15000)), 0.25, 'mana 50%');
  assert.strictEqual(bot.vhpStopFor(W(20000, 20000)), 0.25, 'exactly 20,000 KOIN is not over');
  assert.strictEqual(bot.vhpStopFor(W(15000, 15000)), 0.25, 'under 20,000 KOIN');
  assert.strictEqual(bot.vhpStopFor(W(0, 0)), 0.25, 'empty wallet: no divide by zero');
  assert.strictEqual(mk({ stopEdgePct: 0.25 }, 2).vhpStopFor(W(30000, 30000)), 0.25, 'rich rule unset: off');
  assert.strictEqual(mk({}, 2).vhpStopFor(W(30000, 30000)), 0, 'nothing set: buys to 1:1 as before');
  assert.strictEqual(mk({ stopEdgePct: 0.25, richStopEdgePct: 0 }, 2).vhpStopFor(W(30000, 30000)), 0, 'rich 0 = all the way to 1:1 when flush');
  for (const bad of [{ richKoin: '20k' }, { richKoin: -1 }, { richManaPct: 'lots' }, { richStopEdgePct: -1 }, { richStopEdgePct: 'x' }])
    assert.strictEqual(mk({ ...carl, ...bad }, 2).vhpStopFor(W(30000, 30000)), 0.25, `typo ${JSON.stringify(bad)}: normal stop, no crash`);
});

test('Carl\'s settings end to end: a 2% gap buys down to 0.25%, or to 0.001% when flush; a 0.8% gap waits', async () => {
  const r = pool(2);
  const poor = new Bot({ ...cfg(carl), paper: { startKoin: 15000 } }, { chain: chain(r), dataDir: tmp(), notifier });
  const p1 = await poor.vhpPlan();
  const a1 = edgeAfter(r, p1.amountIn);
  assert.ok(a1 >= 0.25 && a1 < 0.2501, `15k KOIN: gap left ${a1}`);
  const rich = mk(carl, 2); // paper: 1,000,000 KOIN, mana = KOIN (100%)
  const p2 = await rich.vhpPlan();
  const a2 = edgeAfter(r, p2.amountIn);
  assert.ok(a2 >= 0.001 && a2 < 0.0011, `flush: gap left ${a2}`);
  assert.ok(p2.amountIn > p1.amountIn);
  const wait = mk(carl, 0.8);
  assert.strictEqual(await wait.vhpPlan(), null, 'under the 1% trigger: no buy');
  assert.strictEqual(wait.stats.skipped, 0);
});
