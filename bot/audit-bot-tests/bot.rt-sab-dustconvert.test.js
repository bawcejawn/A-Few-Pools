// Audit Bot red-team (SABOTEUR), A-Few-Pools commit 89c4f2255829bcb9b173b3536152fc255d1a5689 (fix-check).
// Place at: bot/audit-bot-tests/bot.rt-sab-dustconvert.test.js   Run: node --test bot/audit-bot-tests/bot.rt-sab-dustconvert.test.js
//
// Attack (burn the live bot's mana with dust "aggregator fees"):
//   Every 10 minutes the attacker sends ONE cheap transaction they pay for themselves: token.transfer of 100 base units
//   of a KoinDX-listed token X (fractions of a cent) from their own account to the bot, next to any call to the pool
//   contract (a read like get_pool works as an operation). aggScan (bot/src/bot.js:166-195) books it as a real fee:
//   trusted token, transfer OPERATION from the payer to the bot, next to a pool/router call. aggConvert
//   (bot.js:202-263) converts ANY owed amount whose KOIN output rounds to >= 1 satoshi (bot.js:219-220, no minimum
//   value), so with the Bot Guard on (the live setup) the bot signs approve + swap with rc_limit up to 50 KOIN
//   (BIG_TX_MANA, bot.js:22, 249) every cycle. Up to 20 dust tokens are batched into one transaction, so one attacker
//   transaction per cycle makes the bot spend one multi-swap transaction of mana (loops measured at 4-9 KOIN, bot.js:21)
//   to earn a few satoshi of KOIN. 6 cycles/hour x 24 h is far above the bot's mana regeneration (balance / 5 per day),
//   so mana falls to the VHP reserve (loops, fee claims, compounding stop: manaHeld, bot.js:131-138) or, with no
//   vhpManaReserveKoin set, to zero (VHP buys stop too). Attacker cost: dust + its own (regenerating) mana.
//
// Asserts the SAFE behaviour (fails if the attack works): the bot never signs a fee conversion whose KOIN output is
// below a floor that covers a transaction's own mana (0.1 KOIN used here, very conservative).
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
const POOL = '17JXKTCKbhAemkUnU7414frEXBj2X6DebR';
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
    async approveOp(t, o, v, sp) { return { kind: 'approve', t, v, sp }; },
    async swapOp(o, i, m, p) { return { kind: 'swap', amountIn: i, minOut: m, path: p }; },
    async transferOp(t, f, to, v) { return { kind: 'transfer', t, to, v }; },
    async guardAllowanceOp(bot, token, caller) { return { kind: 'guard', t: token, caller }; },
    async send(signer, ops, rc) { sent.push({ ops, rc }); return { id: '0xtest' + sent.length }; },
    async verify() { return { ok: true, sources: 3, bad: [] }; },
  };
}
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'rt-sab-dust-'));
const notifier = { async send() { return true; }, dailyDue() { return null; } };
const BOT = '1BotAddressxxxxxxxxxxxxxxxxxxxxxx';
const fakeSigner = { getAddress: () => BOT };
const enc = a => Buffer.from(utils.decodeBase58(a));
const varint = v => { const out = []; let n = BigInt(v); do { let b = Number(n & 0x7fn); n >>= 7n; if (n) b |= 0x80; out.push(b); } while (n); return out; };
// what the website builds: a token.transfer OPERATION from the payer to the bot (copied from bot/test/bot.test.js)
const xfer = (token, from, to, v) => {
  const f = enc(from), t = enc(to);
  return { call_contract: { contract_id: token, entry_point: 0x27f576ca, args: Buffer.from([0x0a, f.length, ...f, 0x12, t.length, ...t, 0x18, ...varint(v)]).toString('base64') } };
};
// [adopted into the repo with the AB-019/AB-020 fix] a real chain receipt carries the token's own
// token.transfer_event for every transfer that happened; the fixed bot books a fee only with it, so the attack
// transfers here get their (honest) events too. Without them the fixed bot would book nothing at all.
const transferEvents = ops => ops.filter(o => typeof o !== 'string' && o.call_contract.entry_point === 0x27f576ca)
  .map(o => ({ source: o.call_contract.contract_id, name: 'token.transfer_event', data: o.call_contract.args }));
const tx = (payer, ops) => ({ transaction: { id: '0x' + Math.random().toString(16).slice(2), header: { payer }, operations: ops.map(o => (typeof o === 'string' ? { call_contract: { contract_id: o } } : o)) }, receipt: { payer, events: transferEvents(ops) } });

test('rt-sab-dustconvert: 100-unit dust "fees" every 10 minutes never make the live bot sign mana-burning conversions', async () => {
  const X = utils.encodeBase58(new Uint8Array(25).fill(21));    // a KoinDX-LISTED token (trusted by aggTrusted)
  const ATT = utils.encodeBase58(new Uint8Array(25).fill(33));  // attacker, pays its own transactions
  const chain = mockChain();
  chain.history = [];
  const arm = () => { const s = chain.history.length; chain.history.push({ seq_num: String(s), trx: tx(ATT, [xfer(X, ATT, BOT, 100n), POOL]) }); };
  chain.accountHistory = async (a, seq) => chain.history.filter(v => +v.seq_num >= (seq || 0));
  chain.confirmedTx = async id => { const v = chain.history.find(x => x.trx && x.trx.transaction && x.trx.transaction.id === id); return v ? { state: 'ok', trx: v.trx } : { state: 'missing' }; }; // the bot's own node agrees (AB-046)
  chain.balance = async t => (t === X ? 100n : t === 'koin' || t === ADDR.KOIN ? chain.wallet.koin : 0n);
  chain.reserves = async () => ({ a: 100000n * E8, b: 10000n * E8 });   // X:KOIN = 10:1, deep pool
  chain.token0 = async () => X;
  chain.ownPools = async () => [];
  const bot = new Bot(cfg({ ownPools: { contract: POOL, pairs: [], discover: false } }), { chain, dataDir: tmp(), notifier, signer: fakeSigner, stopFile: path.join(tmp(), 'STOP') });
  bot.live = true; bot.address = BOT; bot.guardOn = true;   // the live setup: Bot Guard installed
  bot._fetchPairs = async () => [{ id: 'PAIRX', t0: X, t1: 'koin', r0: 100000, r1: 10000, usd: 50000, feeBps: 25 }];
  bot._fetchListed = async () => new Set(['koin', 'vhp', X]);

  const CYCLES = 6; // one hour of 10-minute checks
  for (let i = 0; i < CYCLES; i++) { arm(); bot.lastAgg = 0; await bot.aggCheck(); }

  const FLOOR = E8 / 10n; // 0.1 KOIN: less than one swap transaction's own mana
  const dustTx = chain.sent.filter(s => s.ops.filter(o => o.kind === 'swap').reduce((m, o) => m + BigInt(o.minOut), 0n) < FLOOR);
  const rc = dustTx.reduce((m, s) => m + BigInt(s.rc || 0), 0n);
  assert.strictEqual(dustTx.length, 0,
    `RT-SAB-dustconvert: in ${CYCLES} cycles the bot signed ${dustTx.length} conversion transaction(s) of 100-unit dust (each worth a few satoshi of KOIN), ` +
    `reserving ${Number(rc) / 1e8} KOIN of mana in total; at 6/hour this drains the mana loops and VHP buys need`);
});

test('rt-sab-dustconvert: 20 dust tokens in one attacker tx are not batched into one big bot transaction every cycle', async () => {
  const toks = Array.from({ length: 20 }, (_, i) => utils.encodeBase58(new Uint8Array(25).fill(40 + i)));
  const ATT = utils.encodeBase58(new Uint8Array(25).fill(34));
  const chain = mockChain();
  chain.history = [];
  const arm = () => { const s = chain.history.length; chain.history.push({ seq_num: String(s), trx: tx(ATT, [...toks.map(t => xfer(t, ATT, BOT, 100n)), POOL]) }); };
  chain.accountHistory = async (a, seq) => chain.history.filter(v => +v.seq_num >= (seq || 0));
  chain.confirmedTx = async id => { const v = chain.history.find(x => x.trx && x.trx.transaction && x.trx.transaction.id === id); return v ? { state: 'ok', trx: v.trx } : { state: 'missing' }; }; // the bot's own node agrees (AB-046)
  chain.balance = async t => (toks.includes(t) ? 100n : chain.wallet.koin);
  chain.reserves = async () => ({ a: 100000n * E8, b: 10000n * E8 });
  chain.token0 = async id => toks[+id.slice(4)];
  chain.ownPools = async () => [];
  const bot = new Bot(cfg({ ownPools: { contract: POOL, pairs: [], discover: false } }), { chain, dataDir: tmp(), notifier, signer: fakeSigner, stopFile: path.join(tmp(), 'STOP') });
  bot.live = true; bot.address = BOT; bot.guardOn = true;
  bot._fetchPairs = async () => toks.map((t, i) => ({ id: 'PAIR' + i, t0: t, t1: 'koin', r0: 100000, r1: 10000, usd: 50000, feeBps: 25 }));
  bot._fetchListed = async () => new Set(['koin', 'vhp', ...toks]);

  for (let i = 0; i < 3; i++) { arm(); bot.lastAgg = 0; await bot.aggCheck(); }
  const ops = chain.sent.reduce((m, s) => m + s.ops.length, 0);
  assert.strictEqual(chain.sent.length, 0,
    `RT-SAB-dustconvert: 3 attacker transactions (20 x 100-unit dust each) made the bot sign ${chain.sent.length} transaction(s) with ${ops} operations in total`);
});
