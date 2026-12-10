// RED-TEAM (THIEF): get the bot to run an attacker's token code inside a bot-signed transaction via the
// aggregator-fee conversion, while the Bot Guard is OFF.
//
// Attack in plain words:
//   1. Attacker deploys an evil KCS token EVIL and opens a KoinDX pair EVIL/KOIN with ~$5+ of liquidity
//      (so the KoinDX API lists it with usd >= 5, bot.js:673).
//   2. Attacker sends a transaction (attacker pays) that calls the KoinDX router and transfers a little EVIL
//      to the bot. aggScan (bot.js:586-611) counts it as an "owed aggregator fee" with no check that EVIL is a
//      listed/known token (bot.js:601-605).
//   3. aggConvert (bot.js:615-669) asks aggRoute, whose walk() only applies the listed check to MIDDLE tokens
//      (bot.js:685), never to the start token, so EVIL->KOIN is a valid route.
//   4. The bot signs approve(EVIL) + router swap(EVIL->KOIN). EVIL's code now runs inside a transaction signed
//      by the bot's key. With the Bot Guard off (bot.guardOn false: not installed yet, or uninstalled), any
//      contract_call authority check for the bot passes, so EVIL can call KOIN.transfer(bot -> attacker, all).
//   The rule the code states elsewhere is "unlisted tokens only with the Bot Guard on" (bot.js:154, 284-288,
//   491-492); the fee conversion bypasses it. With the guard on, the same path still lets EVIL burn up to
//   rc_limit (<= 50 KOIN, chain.js:251-257) of the bot's mana per conversion, every 10 minutes.
//
// SAFE behaviour asserted: with the Bot Guard off and EVIL not listed / not allow-listed, the bot never puts an
// operation that touches EVIL into a transaction it signs.
// Placed at bot/audit-bot-tests/<this file>. No network: chain, notifier, fetchers are mocked like bot/test/bot.test.js.
const test = require('node:test');
const assert = require('node:assert');
const os = require('os');
const fs = require('fs');
const path = require('path');
const { Bot } = require('../src/bot');
const { ADDR } = require('../src/chain');

const E8 = 100000000n;
const PRODUCER = '1DAHmrQJMAbn4FmMMrew78wPUizjVdbBrd';

function cfg(over = {}) {
  return {
    mode: 'paper', rpc: [], producerAddress: PRODUCER, reserveKoin: 100, lowBalanceKoin: 150, pollMs: 3000, remotePause: false,
    vhp: { enabled: true, minEdgePct: 1, slippagePct: 0.5, minTradeKoin: 1, sweepMinVhp: 1 },
    loops: { enabled: false, starts: ['koin'], minProfitKoin: 0.5, keepProfitPct: 50, includeUnlisted: false, allowTokens: [], minPoolUsd: 1, scanEverySec: 60 },
    paper: { startKoin: 1000 }, ...over,
  };
}
function mockChain() {
  const sent = [];
  return {
    sent,
    wallet: { koin: 4900n * E8, vhp: 0n, mana: 4900n * E8 },
    async head() { return { height: Date.now() }; },
    async reserves() { return { a: 100000n * E8, b: 10000n * E8 }; },
    async token0() { return ADDR.VHP; }, async primaryPool(p) { return { ...(await this.reserves(p)), token0: await this.token0(p) }; }, /* AB-079 primary node: same answers */
    async balance() { return this.wallet.koin; },
    async mana() { return this.wallet.mana; },
    async allowance() { return 0n; },
    async approveOp(t, o, v, sp) { return { kind: 'approve', t, v, sp }; },
    async swapOp(o, i, m, p) { return { kind: 'swap', amountIn: i, minOut: m, path: p }; },
    async transferOp(t, f, to, v) { return { kind: 'transfer', t, to, v }; },
    async guardAllowanceOp(bot, token, caller, to, value) { return { kind: 'guard', t: token, caller, to, v: value }; },
    async send(signer, ops) { sent.push(ops); return { id: '0xtest' + sent.length }; },
    async verify() { return { ok: true, sources: 3, bad: [] }; },
  };
}
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'rt-thief-'));
const notifier = { async send() { return true; }, dailyDue() { return null; } };
const fakeSigner = { getAddress: () => '1BotAddressxxxxxxxxxxxxxxxxxxxxxx' };

test('rt-thief: guard OFF, an unlisted "fee" token is never called in a bot-signed conversion', async () => {
  const { utils } = require('koilib');
  const BOT = fakeSigner.getAddress();
  const EVIL = '1ZtokenZZZZZZZZZZZZZZZZZZZZZZZZZZZ';
  const ATTACKER = '1AttackerAttackerAttackerAttackr';
  const enc = a => Buffer.from(utils.decodeBase58(a));
  const ev = (src, from, to, v) => {
    const f = enc(from), t = enc(to);
    const vb = []; let n = BigInt(v); do { let b = Number(n & 0x7fn); n >>= 7n; if (n) b |= 0x80; vb.push(b); } while (n);
    return { source: src, name: 'token.transfer_event', data: Buffer.from([0x0a, f.length, ...f, 0x12, t.length, ...t, 0x18, ...vb]).toString('base64') };
  };
  const tx = (payer, calls, events) => ({ transaction: { id: '0xatk', header: { payer }, operations: calls.map(c => ({ call_contract: { contract_id: c } })) }, receipt: { payer, events } });

  const chain = mockChain();
  // attacker-paid tx: calls the KoinDX router and drops 2000 EVIL on the bot
  chain.history = [{ seq_num: '0', trx: tx(ATTACKER, [EVIL, ADDR.PERIPHERY], [ev(EVIL, ATTACKER, BOT, 2000n * E8)]) }];
  chain.accountHistory = async (a, seq) => chain.history.filter(v => +v.seq_num >= (seq || 0));
  chain.confirmedTx = async id => { const v = chain.history.find(x => x.trx && x.trx.transaction && x.trx.transaction.id === id); return v ? { state: 'ok', trx: v.trx } : { state: 'missing' }; }; // the bot's own node agrees (AB-046)
  chain.balance = async t => (t === EVIL ? 2000n * E8 : 4900n * E8); // the evil token reports whatever it likes
  chain.token0 = async () => EVIL;

  const bot = new Bot(cfg(), { chain, dataDir: tmp(), notifier, signer: fakeSigner });
  bot.live = true; bot.address = BOT; bot.signer = fakeSigner;
  bot.guardOn = false; // Bot Guard not installed (or uninstalled)
  bot._fetchPairs = async () => [{ id: 'PAIREVIL', t0: EVIL, t1: 'koin', r0: 100000, r1: 10000, usd: 50, feeBps: 25 }];
  bot._fetchListed = async () => new Set(); // EVIL is NOT on the KoinDX token list and not in allowTokens

  await bot.aggCheck();

  const touched = chain.sent.flat().filter(o => o && (o.t === EVIL || (Array.isArray(o.path) && o.path.includes(EVIL))));
  assert.strictEqual(touched.length, 0,
    'ATTACK WORKS: with the Bot Guard off the bot signed a transaction calling the unlisted attacker token ' +
    `(${touched.map(o => o.kind).join('+')}); its code could move the bot's KOIN (bot.js:685 only checks middle tokens)`);
});
