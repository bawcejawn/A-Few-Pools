// 2026-12-31: the 25,000 KOIN dump loop planned +24,107 KOIN and its block paid +15,518 (the other bot's trade landed
// first in the same block). The bot's own totals booked +15,518 (AB-098), but the ledger row keeps the planned profit
// next to bookedProfit, and "today", the 7/30-day and all-time figures, the daily email, the monthly report and the
// report command all added up the plan. They now count what the loop really made. Each test fails on the code before.
const test = require('node:test');
const assert = require('node:assert');
const os = require('os');
const fs = require('fs');
const path = require('path');
const { Bot } = require('../src/bot');
const { dailyReport, monthlyReport } = require('../src/notify');

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'kcbot-booked-'));
const notifier = { async send() { return true }, dailyDue() { return null } };
const fakeSigner = { getAddress: () => '1BotAddressxxxxxxxxxxxxxxxxxxxxxx' };
const ago = d => new Date(Date.now() - d * 864e5).toISOString();
const UP = '17t977jJZ7DYKPQsjqtStbpvmde1DditXW';
// the dump loop (reconciled down), an ordinary loop, a reconciled loop from 10 days ago, an UP loop
const rows = () => [
  { t: ago(10), mode: 'live', kind: 'loop', path: ['koin', 'x', 'koin'], profit: 30, bookedProfit: 12 },
  { t: ago(0.2), mode: 'live', kind: 'loop', path: ['koin', 'vusdc', 'koin'], profit: 24107.16, bookedProfit: 15518.47 },
  { t: ago(0.1), mode: 'live', kind: 'loop', path: ['koin', 'x', 'koin'], profit: 1.5 },
  { t: ago(0.1), mode: 'live', kind: 'loop', path: [UP, 'koin', UP], profit: 2 },
];
const write = () => { const dir = tmp(); fs.writeFileSync(path.join(dir, 'ledger.jsonl'), rows().map(r => JSON.stringify(r)).join('\n') + '\n'); return dir; };
const bot = dir => new Bot({
  mode: 'live', rpc: ['http://127.0.0.1:8080'], producerAddress: '1DAHmrQJMAbn4FmMMrew78wPUizjVdbBrd', reserveKoin: 100, lowBalanceKoin: 150, pollMs: 3000, remotePause: false,
  vhp: { enabled: false, minEdgePct: 1, slippagePct: 0.5, minTradeKoin: 1, sweepMinVhp: 1 },
  loops: { enabled: true, starts: ['koin'], alsoStart: [], minProfitKoin: 0.001, keepProfitPct: 50 }, paper: { startKoin: 1000 },
}, { chain: {}, dataDir: dir, notifier, signer: fakeSigner });
const near = (a, b) => assert.ok(Math.abs(a - b) < 1e-6, `${a} != ${b}`);

test('today and every period count what each KOIN loop really made, not its plan', () => {
  const b = bot(write());
  const p = b.periodTotals();
  near(p.d1.loopProfitKoin, 15518.47 + 1.5);
  near(p.d7.loopProfitKoin, 15518.47 + 1.5);
  near(p.d30.loopProfitKoin, 12 + 15518.47 + 1.5);
  near(p.all.loopProfitKoin, 12 + 15518.47 + 1.5);
  near(b.todayTotals().loopProfit, 15518.47 + 1.5);
  assert.deepStrictEqual(p.d1.other, { [UP]: { loops: 1, profit: 2 } }, 'other-token loops as before');
});

test('the daily email and the monthly proof report count the booked profit too', () => {
  const dir = write();
  const md = dailyReport(path.join(dir, 'ledger.jsonl'), { buys: 0, extraVhpVsBurn: 0, loops: 0, loopProfitKoin: 0, errors: 0 }, { mode: 'live' });
  assert.match(md, /\+15,519\.97\*\* KOIN/);
  const month = rows()[1].t.slice(0, 7); // the dump loop's own month (also right just after a month starts)
  const r = monthlyReport(path.join(dir, 'ledger.jsonl'), path.join(dir, 'reports'), month);
  const csv = fs.readFileSync(r.file, 'utf8');
  assert.ok(csv.includes('"15518.47"') && !csv.includes('"24107.16"'), csv);
  assert.ok(!/24,1\d\d\.\d\d KOIN/.test(r.md), 'the month total does not add the plan: ' + r.md);
});

test('the report command counts the booked profit, and a booked amount is never taken above the plan', () => {
  const { stats } = require('../src/report');
  near(stats(rows()).koin, 12 + 15518.47 + 1.5);
  const { loopProfitOf } = require('../src/notify');
  assert.strictEqual(loopProfitOf({ profit: 5, bookedProfit: 9 }), 5);
  assert.strictEqual(loopProfitOf({ profit: 5, bookedProfit: 0 }), 0, 'a block that paid nothing books nothing');
  assert.strictEqual(loopProfitOf({ profit: 5 }), 5);
  assert.strictEqual(loopProfitOf({ profit: 5, bookedProfit: 'x' }), 5);
});
