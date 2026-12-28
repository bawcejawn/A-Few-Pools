// 2026-12-28: Carl got a "note for you" email at 13:25 UTC. The bot itself had just put fees back into our pools (six
// deposits, blocks 42300516-42300528). A deposit grows both reserves; the bot counted it as "the pools are moving",
// so the other bot (quiet for hours on a quiet market) was reported "probably offline". Only a trade counts now: one
// reserve up, the other down. Deposits and withdrawals (both reserves the same way) are not market moves.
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
  }, { chain: {}, dataDir: fs.mkdtempSync(path.join(os.tmpdir(), 'kcbot-dep-')), notifier, signer: { getAddress: () => '1BotAddressxxxxxxxxxxxxxxxxxxxxxx' } });
}

test('a deposit into one of our own pools (both reserves up) is not a market move', () => {
  const bot = mkBot();
  bot.noteOwnSig('17JX:koin:up:1000:2000|17JX:koin:vusdc:500:5', 1);
  bot.noteOwnSig('17JX:koin:up:1010:2020|17JX:koin:vusdc:500:5', 2);
  assert.strictEqual(bot.lastMoveAt, undefined, 'deposit');
  bot.noteOwnSig('17JX:koin:up:1000:2000|17JX:koin:vusdc:500:5', 3);
  assert.strictEqual(bot.lastMoveAt, undefined, 'withdrawal');
  bot.noteOwnSig('17JX:koin:up:1000:2000|17JX:koin:vusdc:520:4.8', 4);
  assert.strictEqual(bot.lastMoveAt, 4, 'a swap in the second pool');
});

test('a deposit into a watched KoinDX pool is not a market move either; a swap is', async () => {
  const bot = mkBot();
  const pass = (a, b) => { bot.blockRes = new Map([['P', Promise.resolve({ a, b })]]); return bot.noteMoves(10); };
  await pass(1000n, 2000n);
  await pass(1100n, 2200n);
  assert.strictEqual(bot.lastMoveAt, undefined, 'deposit');
  await pass(1200n, 2100n);
  assert.strictEqual(bot.lastMoveAt, 10, 'swap');
});

test('after only our own deposits the other bot is not reported offline', async () => {
  const bot = mkBot();
  bot.noteOwnSig('17JX:koin:up:1000:2000', Date.now() - 60e3);
  bot.noteOwnSig('17JX:koin:up:1010:2020', Date.now());
  const book = { otherQuiet: (h, lastMoveAt) => (lastMoveAt && Date.now() - lastMoveAt < 30 * 60e3 ? { since: 0, seen: true } : null) };
  assert.strictEqual(book.otherQuiet(6, bot.lastMoveAt), null);
});
