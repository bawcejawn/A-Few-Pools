// AB-098 (RUN 8): the loop profit check reads the bot's KOIN balance before and after from the FIRST node only
// (chain.primaryBalance), each read with a short deadline; when a balance is missing it uses the KOIN transfers in the
// loop's own block receipt, and a late-landing loop (its send timed out) is checked against its receipt too instead of
// booking its plan. Tests 2 to 6 fail on the code before the change; test 1 checks the receipt reader alone.
const test = require('node:test');
const assert = require('node:assert');
const os = require('os');
const fs = require('fs');
const path = require('path');
const { utils } = require('koilib');
const { Bot } = require('../src/bot');
const { LoopCore, ADDR, netTransfer } = require('../src/chain');

const E8 = 100000000n;
const BOT = '1BotAddressxxxxxxxxxxxxxxxxxxxxxx', POOL = '1PooLxxxxxxxxxxxxxxxxxxxxxxxxxxxx';
const notifier = { state: {}, async send() { return true; }, dailyDue() { return null; } };
const fakeSigner = { getAddress: () => BOT };

// a token.transfer_event as a receipt holds it: 1 = from, 2 = to, 3 = value
function varint(v) { const o = []; v = BigInt(v); while (v >= 0x80n) { o.push(Number((v & 0x7fn) | 0x80n)); v >>= 7n; } o.push(Number(v)); return o; }
function bytesField(n, b) { return [(n << 3) | 2, ...varint(b.length), ...b]; }
function transfer(from, to, value, token = ADDR.KOIN) {
  const data = Buffer.from([...bytesField(1, [...utils.decodeBase58(from)]), ...bytesField(2, [...utils.decodeBase58(to)]), 0x18, ...varint(value)]).toString('base64');
  return { source: token, name: 'token.transfer_event', data };
}
const receiptPaying = gain => ({ rc_used: '100000', events: [transfer(BOT, POOL, 1000n * E8), transfer(POOL, BOT, 1000n * E8 + gain)] });

function mkBot(loops = {}) {
  const bot = new Bot({
    mode: 'live', rpc: ['http://127.0.0.1:8080'], producerAddress: '1DAHmrQJMAbn4FmMMrew78wPUizjVdbBrd', reserveKoin: 100, lowBalanceKoin: 150, pollMs: 3000, remotePause: false,
    vhp: { enabled: false, minEdgePct: 1, slippagePct: 0.5, minTradeKoin: 1, sweepMinVhp: 1 },
    loops: { enabled: true, starts: ['koin'], minProfitKoin: 0.001, keepProfitPct: 50, scanEverySec: 60, maxRounds: 1, soloSharePct: 0, checkReadMs: 200, ...loops },
    paper: { startKoin: 1000 },
  }, { chain: {}, dataDir: fs.mkdtempSync(path.join(os.tmpdir(), 'kcbot-recon-')), notifier, signer: fakeSigner });
  bot.live = true; bot.address = BOT;
  bot.loopReady = async it => ({ ...it, minOut: it.plan.amountOut, pathIds: ['koin', 'X', 'koin'], info: { venues: ['koindx'] } });
  bot.spendOp = async () => ({});
  const logs = [], rows = [], booked = [];
  bot.log = m => logs.push(String(m)); bot.record = r => rows.push(r);
  bot.loopBook = async g => { booked.push(g); };
  bot.markGaps = () => {}; bot.pinClean = () => {};
  return { bot, logs, rows, booked };
}
function loop(bot) {
  const hops = [
    { pool: 'AX', from: 'koin', to: 'X', rin: 10000n * E8, rout: 10100n * E8 },
    { pool: 'BX', from: 'X', to: 'koin', rin: 10000n * E8, rout: 10000n * E8 },
  ];
  const b = LoopCore.bestSize(hops, 1000n * E8);
  const plan = bot.planSegments(hops, b.amountIn);
  return { l: { start: 'koin', edges: [{ to: 'X', p: { id: 'AX' } }, { to: 'koin', p: { id: 'BX' } }] }, hops, reals: [], b, plan, value: plan.profit, minProfit: 100000n };
}
const trade = (bot, it) => bot.loopTrade({ best: { ...it, extra: [] }, known: () => true, c: bot.cfg.loops });

test('the receipt reader: KOIN in minus KOIN out for the bot, other tokens and owners ignored', () => {
  const ev = [transfer(BOT, POOL, 5n * E8), transfer(POOL, BOT, 7n * E8), transfer(POOL, BOT, 9n * E8, ADDR.VHP), transfer(POOL, '1DAHmrQJMAbn4FmMMrew78wPUizjVdbBrd', 3n * E8)];
  assert.strictEqual(netTransfer(ev, BOT, 'koin'), 2n * E8);
  assert.strictEqual(netTransfer(undefined, BOT, 'koin'), null);
});

test('both balances of the check come from the first node only: a fail-over node that says more is never used', async () => {
  const { bot, booked, rows } = mkBot();
  const it = loop(bot);
  let n = 0;
  bot.chain = { swapOp: async () => ({}),
    balance: async () => { throw new Error('the fail-over reader must not be used for the profit check'); },
    primaryBalance: async () => 5000n * E8 + (n++ ? it.plan.profit / 4n : 0n) };
  bot.sign = async () => ({ id: '0xok', included: true, receipt: receiptPaying(it.plan.profit) });
  await trade(bot, it);
  assert.strictEqual(booked.length, 1);
  assert.strictEqual(booked[0].realProfit, it.plan.profit / 4n, 'books the rise the first node saw');
  assert.strictEqual(rows.find(r => r.kind === 'loop-reconciled').from, 'balance');
});

test('the first node does not answer: the bot is not held up, and the loop books what its receipt shows', async () => {
  const { bot, booked, logs } = mkBot({ checkReadMs: 100 });
  const it = loop(bot);
  bot.chain = { swapOp: async () => ({}), balance: async () => 999999n * E8, primaryBalance: () => new Promise(() => {}) };
  bot.sign = async () => ({ id: '0xok', included: true, receipt: receiptPaying(it.plan.profit / 2n) });
  const t0 = Date.now();
  await trade(bot, it);
  assert.ok(Date.now() - t0 < 2000, 'finished within the read deadline, took ' + (Date.now() - t0) + ' ms');
  assert.strictEqual(booked[0].realProfit, it.plan.profit / 2n);
  assert.ok(logs.some(l => /block receipt shows the bot gained/.test(l)), logs.join('\n'));
});

test('the first node fails and there is no readable receipt: 0 is booked and the log says why (never the plan)', async () => {
  const { bot, booked, logs } = mkBot();
  const it = loop(bot);
  bot.chain = { swapOp: async () => ({}), balance: async () => 999999n * E8, primaryBalance: async () => { throw new Error('down'); } };
  bot.sign = async () => ({ id: '0xok', included: true, receipt: { rc_used: '1' } });
  await trade(bot, it);
  assert.strictEqual(booked[0].realProfit, 0n);
  assert.ok(logs.some(l => /could not be read and no receipt showed the KOIN \(booked 0\)/.test(l)), logs.join('\n'));
});

test('a late-landing loop books what its block receipt shows, not its plan', async () => {
  const { bot, booked, rows } = mkBot();
  const it = loop(bot);
  bot.chain = { swapOp: async () => ({}), balance: async () => 0n, primaryBalance: async () => 0n };
  bot.sign = async () => ({ id: '0xlate', included: false });
  assert.strictEqual(await trade(bot, it), 'sent');
  assert.strictEqual(booked.length, 0, 'nothing booked before its block is seen');
  await bot.unsettled.get('0xlate').onLate({ id: '0xlate', receipt: receiptPaying(it.plan.profit / 5n), late: true });
  assert.strictEqual(booked.length, 1);
  assert.strictEqual(booked[0].realProfit, it.plan.profit / 5n);
  assert.strictEqual(booked[0].info.late, true);
  const r = rows.find(x => x.kind === 'loop-reconciled');
  assert.ok(r && r.from === 'receipt', JSON.stringify(rows));
});

test('a late-landing loop that paid in full books its plan; one whose receipt shows a loss books 0', async () => {
  for (const [gain, want] of [['full', 'plan'], ['loss', 0n]]) {
    const { bot, booked } = mkBot();
    const it = loop(bot);
    bot.chain = { swapOp: async () => ({}), balance: async () => 0n, primaryBalance: async () => 0n };
    bot.sign = async () => ({ id: '0xlate', included: false });
    await trade(bot, it);
    const rc = gain === 'full' ? receiptPaying(it.plan.profit) : { events: [transfer(BOT, POOL, 10n * E8)] };
    await bot.unsettled.get('0xlate').onLate({ id: '0xlate', receipt: rc, late: true });
    assert.strictEqual(booked[0].realProfit, want === 'plan' ? undefined : 0n, gain);
  }
});

test('two transactions: the second not in a block yet, the balance is not trusted; the first books from its receipt', async () => {
  const { bot, booked, rows } = mkBot({ chainExtras: true });
  const a = loop(bot);
  const hopsY = a.hops.map(h => ({ ...h, pool: h.pool.replace('X', 'Y'), from: h.from === 'X' ? 'Y' : h.from, to: h.to === 'X' ? 'Y' : h.to }));
  const planY = bot.planSegments(hopsY, a.plan.amountIn);
  const b = { ...a, hops: hopsY, plan: planY, l: { start: 'koin', edges: [{ to: 'Y', p: { id: 'AY' } }, { to: 'koin', p: { id: 'BY' } }] } };
  // the first node's balance rises a lot (the second transaction lands between the reads): must not hide a shortfall
  let n = 0;
  bot.chain = { swapOp: async () => ({}), balance: async () => 0n, primaryBalance: async () => (n++ ? 1000n * E8 : 0n) };
  let i = 0;
  bot.sign = async (ops, rc, onLate, opts = {}) => {
    const k = i++;
    if (opts.onSubmitted) opts.onSubmitted({ id: '0xt' + k });
    return k === 0 ? { id: '0xt0', included: true, receipt: receiptPaying(a.plan.profit / 10n) } : { id: '0xt1', included: false };
  };
  bot.loopCheck = async () => {};
  await bot.loopTrade({ best: { ...a, extra: [b] }, known: () => true, c: bot.cfg.loops });
  assert.strictEqual(booked.length, 1, 'only the landed transaction is booked now');
  assert.strictEqual(booked[0].realProfit, a.plan.profit / 10n, 'its own receipt, not the balance that rose with the other one');
  assert.strictEqual(rows.find(r => r.kind === 'loop-reconciled').from, 'receipt');
  assert.ok(bot.unsettled.has('0xt1'), 'the second is booked later from its own receipt');
});
