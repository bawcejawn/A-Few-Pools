// afp-bot lead AFPB-02 (PR 309 code pins: bypass through fee conversion). Project: bot. Runs as bot/audit-bot-tests/afp-bot.pins-feeconvert.test.js.
// Proves: the code pins (bot/src/bot.js:467-523) are only checked in loopReady (bot.js:1290). aggConvert
// (bot.js:2228-2319) signs a swap that runs the fee token's transfer code, the KoinDX router and pair, without
// codePinsOk, so a fee token whose code no longer matches its pin is still called from a transaction the bot signs.
// (feeCheck / compound run the pool tokens' code the same way, bot.js:1724 and 2514-2517.)
// Fixed by AB-103 (fee conversion, claims and reinvest check the pins): passes.
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { Bot } = require('../src/bot.js');

const E8 = 100000000n;
const BOT = '1BotAddressxxxxxxxxxxxxxxxxxxxxxx';
const X = '1XtokenXXXXXXXXXXXXXXXXXXXXXXXXXXX'; // a KoinDX-listed fee token, already pinned by an earlier loop
const PINNED = 'a'.repeat(64), NOW = 'b'.repeat(64);

test('AFPB-02: a fee token whose code changed since it was pinned is not converted', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'afpb-pins-'));
  fs.writeFileSync(path.join(dir, 'code-pins.json'), JSON.stringify({ since: Date.now() - 864e5 * 3, tokens: { [X]: { hash: PINNED, at: new Date(Date.now() - 864e5).toISOString(), clean: 9, trial: false } } }));
  const sent = [];
  const chain = {
    lastHead: { height: 10 },
    async mana() { return 4900n * E8; },
    async reserves() { return { a: 100000n * E8, b: 10000n * E8 }; },
    async token0() { return X; },
    async primaryPool(p) { return { ...(await this.reserves(p)), token0: X }; },
    async balance(t) { return t === X ? 1000n * E8 : 4900n * E8; },
    async approveOp(t, o, v, sp) { return { kind: 'approve', t, v, sp }; },
    async guardAllowanceOp(b, t, sp) { return { kind: 'guard', t, sp }; },
    async swapOp(o, i, m, p) { return { kind: 'swap', amountIn: i, minOut: m, path: p }; },
    async codeHash(t) { return t === X ? NOW : 'c'.repeat(64); },
    async send(s, ops) { sent.push(ops); return { id: '0xsent' + sent.length }; },
  };
  const bot = new Bot({
    mode: 'paper', rpc: [], producerAddress: '1DAHmrQJMAbn4FmMMrew78wPUizjVdbBrd', reserveKoin: 100, lowBalanceKoin: 150, pollMs: 3000, remotePause: false,
    vhp: { enabled: false }, loops: { enabled: false, allowTokens: [] }, paper: { startKoin: 1000 },
  }, { chain, dataDir: dir, notifier: { async send() { return true; } }, signer: { getAddress: () => BOT }, stopFile: path.join(dir, 'STOP') });
  bot.live = true; bot.address = BOT; bot.guardOn = true;
  bot._fetchPairs = async () => [{ id: 'PAIRX', t0: X, t1: 'koin', r0: 100000, r1: 10000, usd: 50000, feeBps: 25 }];
  bot._fetchListed = async () => new Set([X]);
  bot.agg.owed[X] = String(500n * E8); bot.saveAgg();
  // sanity: the loop path does refuse this token
  assert.equal(await bot.codePinsOk([X]), false, 'loops refuse X (pin changed)');
  bot._aggRun = {};
  await bot.aggConvert();
  assert.equal(sent.length, 0, 'the bot signed a swap that runs X\'s changed code: ' + JSON.stringify(sent[0] || [], (k, v) => (typeof v === 'bigint' ? String(v) : v)));
});
