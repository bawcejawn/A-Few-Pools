// AB-098 (audit 2026-12-15): a loop's KOIN profit is booked only from what its block really did. A transaction that is
// not in a block yet is booked later from its block receipt (or never); a landed one books at most what the bot's KOIN
// balance really rose. (chain.js waitIncluded reading the block receipt: audit-bot-tests/bot.rt-sab-revert-in-block.)
const test = require('node:test');
const assert = require('node:assert');
const os = require('os');
const fs = require('fs');
const path = require('path');
const { Bot } = require('../src/bot');
const { LoopCore } = require('../src/chain');

const E8 = 100000000n;
const notifier = { async send() { return true }, dailyDue() { return null } };
const fakeSigner = { getAddress: () => '1BotAddressxxxxxxxxxxxxxxxxxxxxxx' };
function mkBot() {
  const bot = new Bot({
    mode: 'live', rpc: ['http://127.0.0.1:8080'], producerAddress: '1DAHmrQJMAbn4FmMMrew78wPUizjVdbBrd', reserveKoin: 100, lowBalanceKoin: 150, pollMs: 3000, remotePause: false,
    vhp: { enabled: false }, loops: { enabled: true, starts: ['koin'], minProfitKoin: 0.001, maxRounds: 1 }, paper: { startKoin: 1000 },
  }, { chain: {}, dataDir: fs.mkdtempSync(path.join(os.tmpdir(), 'ab098-')), notifier, signer: fakeSigner });
  bot.live = true; bot.guardOn = false;
  bot.spendOp = async () => ({ kind: 'spend' });
  bot.loopReady = async it => ({ ...it, pathIds: ['koin', 'X', 'koin'], minOut: it.plan.amountOut, info: { venues: ['koindx'], amountIn: Number(it.plan.amountIn) / 1e8, amountOut: Number(it.plan.amountOut) / 1e8, profit: Number(it.plan.profit) / 1e8 } });
  bot.markGaps = () => {}; bot.pinClean = () => {};
  return bot;
}
function loop(bot) {
  const hops = [
    { pool: 'PA', from: 'koin', to: 'X', rin: 10000n * E8, rout: 10600n * E8 },
    { pool: 'PB', from: 'X', to: 'koin', rin: 10000n * E8, rout: 10000n * E8 },
  ];
  const b = LoopCore.bestSize(hops, 1000n * E8);
  return { l: { start: 'koin', edges: [{ to: 'X', p: { id: 'PA' } }, { to: 'koin', p: { id: 'PB' } }] }, hops, reals: [], b, plan: bot.planSegments(hops, b.amountIn) };
}

test('a loop sent but not in a block yet is not booked; it is booked once its block receipt shows it went through', async () => {
  const bot = mkBot(), lp = loop(bot);
  let bal = 1000n * E8;
  bot.chain = { swapOp: async () => ({ kind: 'swap' }), balance: async () => bal };
  bot.chain.send = async () => ({ id: '0xslow', receipt: { reverted: false }, included: false });
  bot.signer = fakeSigner;
  await bot.loopTrade({ best: lp, known: () => true, c: bot.cfg.loops });
  assert.strictEqual(bot.stats.loopProfit, 0n, 'nothing booked while the transaction is not in a block');
  assert.ok(bot.unsettled && bot.unsettled.has('0xslow'), 'watched by the late check');
  // the block shows it reverted: still nothing booked
  bot.chain.confirmedTx = async () => ({ state: 'ok', trx: { receipt: { reverted: true } } });
  await bot.settlePending();
  assert.strictEqual(bot.stats.loopProfit, 0n);
  assert.ok(!bot.unsettled.has('0xslow'));
  // another one that went through: booked then, once
  bot.chain.send = async () => ({ id: '0xlate', receipt: { reverted: false }, included: false });
  await bot.loopTrade({ best: loop(bot), known: () => true, c: bot.cfg.loops });
  // RUN 8: a late landing books what its receipt's KOIN transfers show (here: the full plan)
  const { utils } = require('koilib'), { ADDR } = require('../src/chain');
  const vi = v => { const o = []; while (v >= 0x80n) { o.push(Number((v & 0x7fn) | 0x80n)); v >>= 7n; } o.push(Number(v)); return o; };
  const bf = (n, a) => { const b = [...utils.decodeBase58(a)]; return [(n << 3) | 2, ...vi(BigInt(b.length)), ...b]; };
  const tr = (from, to, v) => ({ source: ADDR.KOIN, name: 'token.transfer_event', data: Buffer.from([...bf(1, from), ...bf(2, to), 0x18, ...vi(v)]).toString('base64') });
  const me = fakeSigner.getAddress(), pool = '1PooLxxxxxxxxxxxxxxxxxxxxxxxxxxxx';
  const events = [tr(me, pool, lp.plan.amountIn), tr(pool, me, lp.plan.amountIn + lp.plan.profit)];
  bot.chain.confirmedTx = async () => ({ state: 'ok', trx: { receipt: { reverted: false, events } } });
  await bot.settlePending(); await bot.settlePending();
  assert.strictEqual(bot.stats.loopProfit, lp.plan.profit, 'booked once, from the receipt');
  assert.strictEqual(bot.earned, 0n, 'loop profit is never earned KOIN for reinvesting (Carl 2026-12-18)');
});

test('a reverted-in-block loop is never booked (chain.send throws)', async () => {
  const bot = mkBot();
  bot.chain = { swapOp: async () => ({ kind: 'swap' }), balance: async () => 1000n * E8,
    send: async () => { throw Object.assign(new Error('transaction reverted in its block 11 (a trade that landed first changed the pools); nothing traded, only the mana was used'), { txId: '0xr', revertedInBlock: true }); } };
  await bot.loopTrade({ best: loop(bot), known: () => true, c: bot.cfg.loops });
  assert.strictEqual(bot.stats.loopProfit, 0n);
  // 2026-12-21: a first lost race parks nothing (the loop is priced again next block); the revert is counted, and
  // reverts of the same loop in a row park it (bot/test/loop-race.test.js)
  assert.ok(!(bot.badLoops && [...bot.badLoops.values()].some(t => t > Date.now())), 'a first revert is not parked');
  assert.strictEqual(bot.revertRuns.size, 1, 'the revert is counted');
  assert.ok(!bot.batchRefusals, 'not counted as a group refusal');
  // a group that reverts in its block: no group pause, no resend of the best loop at once, nothing parked
  const b2 = mkBot(); let sends = 0;
  b2.chain = { ...bot.chain, send: async (...a) => { sends++; return bot.chain.send(...a); } };
  const lead = loop(b2); lead.extra = [loop(b2)];
  await b2.loopTrade({ best: lead, known: () => true, c: b2.cfg.loops });
  assert.strictEqual(sends, 1);
  assert.ok(!b2.batchRefusals && !b2.batchOffUntil && !(b2.badLoops && b2.badLoops.size));
  assert.strictEqual(b2.stats.loopProfit, 0n);
});

test('a landed loop books at most what the KOIN balance really rose (unreadable balance: 0)', async () => {
  for (const [rise, read, want] of [['full', true, 'plan'], ['half', true, 'half'], ['none', true, 0n], ['x', false, 0n]]) {
    const bot = mkBot(), lp = loop(bot);
    let bal = 1000n * E8;
    const planned = lp.plan.profit;
    bot.chain = { swapOp: async () => ({ kind: 'swap' }),
      balance: async () => { if (!read) throw new Error('node down'); return bal; },
      send: async () => { bal += rise === 'full' ? planned + 5n : rise === 'half' ? planned / 2n : 0n; return { id: '0xok', receipt: { reverted: false }, included: true }; } };
    await bot.loopTrade({ best: lp, known: () => true, c: bot.cfg.loops });
    const exp = want === 'plan' ? planned : want === 'half' ? planned / 2n : want;
    assert.strictEqual(bot.stats.loopProfit, exp, rise + (read ? '' : ' (unreadable)'));
    assert.strictEqual(bot.earned, 0n, 'loop profit is never earned KOIN for reinvesting');
  }
});
