// Audit Bot red-team (SABOTEUR) attack test, A-Few-Pools commit c8f4ead3f10fc08541dd2d3be04779c135ff4244.
// Place at: bot/audit-bot-tests/bot.rt-sab-aggfake.test.js   Run: node --test bot/audit-bot-tests/bot.rt-sab-aggfake.test.js
//
// Attack: aggScan (bot/src/bot.js:586-611) counts ANY event named "token.transfer_event" whose `to` is the bot, in any
// transaction someone else paid for that has an operation calling the router or the pool contract. The token is
// e.source, i.e. whatever contract emitted the event, so an attacker contract Z emits a fake transfer event (impacted =
// bot) next to a harmless call to the pool (get_pool) and becomes "owed". aggConvert (bot.js:615-669) then reads Z's
// balance_of (Z lies), and aggRoute (bot.js:671-704) only restricts MIDDLE tokens to listed ones (bot.js:685): the
// start token Z is never checked against the KoinDX list or the Bot Guard rule (unlistedAllowed, bot.js:153).
// With a $5 Z/KOIN pair on KoinDX the live bot signs approve(Z) + router swap(Z->KOIN): Z's own code runs inside the
// bot's signed transaction with rc_limit up to 50 KOIN of mana (chain.js:251-257). Z can burn compute/disk and still
// succeed (paying 1-2 satoshi KOIN out of its pair); the attacker re-arms it every 10 minutes with a new fake event.
// Effect: bot mana drained to the VHP reserve (loops, fee claims, compounding pause: manaHeld, bot.js:106-112), and with
// the Bot Guard off an unlisted token's code runs with the bot's signature, which bot.js:153 promises never happens.
//
// Asserts the SAFE behaviour: FAILS today, PASSES once fee events only count for listed / allow-listed tokens (or
// tokens actually sent by a known swap) and the start token passes the same unlisted rule as middle tokens.
const test = require('node:test');
const assert = require('node:assert');
const os = require('os');
const fs = require('fs');
const path = require('path');
const { utils } = require('koilib');
const { Bot } = require('../src/bot');
const { ADDR } = require('../src/chain');

const E8 = 100000000n;
const PRODUCER = '1DAHmrQJMAbn4FmMMrew78wPUizjVdbBrd';
// config and mocks follow bot/test/bot.test.js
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
    sent, wallet: { koin: 4900n * E8, vhp: 0n, mana: 4900n * E8 },
    async head() { return { height: Date.now() }; },
    async mana() { return this.wallet.mana; },
    async approveOp(t, o, v) { return { kind: 'approve', t, v }; },
    async swapOp(o, i, m, p) { return { kind: 'swap', amountIn: i, minOut: m, path: p }; },
    async transferOp(t, f, to, v) { return { kind: 'transfer', t, to, v }; },
    async send(signer, ops) { sent.push(ops); return { id: '0xtest' + sent.length }; },
    async verify() { return { ok: true, sources: 3, bad: [] }; },
  };
}
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'kcbot-rt-'));
const notifier = { async send() { return true; }, dailyDue() { return null; } };
const fakeSigner = { getAddress: () => '1BotAddressxxxxxxxxxxxxxxxxxxxxxx' };

const enc = a => Buffer.from(utils.decodeBase58(a));
const ev = (src, from, to, v) => {
  const f = enc(from), t = enc(to);
  const vb = []; let n = BigInt(v); do { let b = Number(n & 0x7fn); n >>= 7n; if (n) b |= 0x80; vb.push(b); } while (n);
  return { source: src, name: 'token.transfer_event', data: Buffer.from([0x0a, f.length, ...f, 0x12, t.length, ...t, 0x18, ...vb]).toString('base64') };
};
const tx = (payer, calls, events) => ({ transaction: { id: '0x' + Math.random().toString(16).slice(2), header: { payer }, operations: calls.map(c => ({ call_contract: { contract_id: c } })) }, receipt: { payer, events } });

test('rt-sab-aggfake: a fake transfer event from an unlisted contract never makes the bot sign a transaction that runs that contract', async () => {
  const BOT = fakeSigner.getAddress();
  const POOL = '17JXKTCKbhAemkUnU7414frEXBj2X6DebR';           // the pool contract (system map)
  const Z = utils.encodeBase58(new Uint8Array(25).fill(7));   // attacker's contract, not on the KoinDX list
  const ATT = '1UserUserUserUserUserUserUserUsr';
  const chain = mockChain();
  chain.history = [];
  // each cycle the attacker sends one cheap tx: Z emits a fake transfer to the bot, plus a read-only call to the pool
  const arm = () => { const s = chain.history.length; chain.history.push({ seq_num: String(s), trx: tx(ATT, [Z, POOL], [ev(Z, ATT, BOT, 1000n * E8)]) }); };
  chain.accountHistory = async (a, seq) => chain.history.filter(v => +v.seq_num >= (seq || 0));
  chain.confirmedTx = async id => { const v = chain.history.find(x => x.trx && x.trx.transaction && x.trx.transaction.id === id); return v ? { state: 'ok', trx: v.trx } : { state: 'missing' }; }; // the bot's own node agrees (AB-046)
  chain.balance = async t => (t === Z ? 1000n * E8 : t === 'koin' || t === ADDR.KOIN ? chain.wallet.koin : 0n); // Z's balance_of lies
  chain.reserves = async () => ({ a: 10000n * E8, b: 1000n });   // attacker's dust Z/KOIN pair: ~90 satoshi of KOIN out per conversion
  chain.token0 = async () => Z;
  const bot = new Bot(cfg({ ownPools: { contract: POOL, pairs: [], discover: false } }), { chain, dataDir: tmp(), notifier, signer: fakeSigner });
  bot.live = true; bot.address = BOT; bot.guardOn = false;
  chain.ownPools = async () => [];
  bot._fetchPairs = async () => [{ id: 'PAIRZ', t0: Z, t1: 'koin', r0: 1000000, r1: 1, usd: 5, feeBps: 25 }];
  bot._fetchListed = async () => new Set(['koin', 'vhp']);   // Z is NOT listed

  for (let cycle = 0; cycle < 3; cycle++) { arm(); bot.lastAgg = 0; await bot.aggCheck(); }

  const touchesZ = chain.sent.filter(ops => ops.some(o => o.t === Z || (o.path || []).includes(Z)));
  assert.strictEqual(touchesZ.length, 0, `RT-SAB-aggfake: the live bot (Bot Guard off) signed ${touchesZ.length} transaction(s) that run the attacker's unlisted token code, one per 10-minute cycle, each with up to 50 KOIN of mana`);
  assert.strictEqual(bot.agg.owed[Z] === undefined && bot.agg.converted[Z] === undefined, true, 'RT-SAB-aggfake: an event emitted by an unlisted contract was counted (owed/converted) as an aggregator fee');
});
