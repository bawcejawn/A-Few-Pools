// 2026-12-22: Carl swapped 5 vUSDC in our KOIN/vUSDC pool at 11:48 AM ET; the bot's watching line still said "quiet
// market: no watched pool has moved for 35 min ... nobody has traded". The quiet note counted only pools a watched
// loop went through; our own pools are read in full every block, so a change in any of them is a move too.
// (Trading was never affected: a change in our pools rebuilds the loop list in the same pass.)
const test = require('node:test');
const assert = require('node:assert');
const os = require('os');
const fs = require('fs');
const path = require('path');
const { Bot } = require('../src/bot');

const notifier = { state: {}, async send() { return true; }, dailyDue() { return null; } };
function mkBot() {
  return new Bot({
    mode: 'paper', rpc: ['http://127.0.0.1:8080'], producerAddress: '1DAHmrQJMAbn4FmMMrew78wPUizjVdbBrd', reserveKoin: 100, lowBalanceKoin: 150, pollMs: 3000, remotePause: false,
    vhp: { enabled: false, minEdgePct: 1, slippagePct: 0.5, minTradeKoin: 1, sweepMinVhp: 1 },
    loops: { enabled: true, starts: ['koin'], minProfitKoin: 0.001, keepProfitPct: 50, scanEverySec: 60 },
    paper: { startKoin: 1000 },
  }, { chain: {}, dataDir: fs.mkdtempSync(path.join(os.tmpdir(), 'kcbot-quiet-')), notifier, signer: { getAddress: () => '1BotAddressxxxxxxxxxxxxxxxxxxxxxx' } });
}

test('a swap in one of our own pools ends "quiet market", even when no watched loop went through that pool', () => {
  const bot = mkBot();
  const t0 = Date.now() - 40 * 60e3;
  bot.movesSince = t0;
  bot.noteOwnSig('P:100:200', t0);
  assert.ok(/quiet market/.test(bot.quietLine()), 'fixture: quiet for 40 min');
  bot.noteOwnSig('P:100:200');
  assert.ok(/quiet market/.test(bot.quietLine()), 'no change: still quiet');
  bot.noteOwnSig('P:105:190');
  assert.ok(!/quiet market/.test(bot.quietLine()), bot.quietLine());
});
