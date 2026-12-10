// RED-TEAM (THIEF): make the bot book an aggregator fee it never received, then sell its OWN tokens (or count
// its own KOIN bankroll as "earned") because the bot's protobuf reader and the token's reader disagree.
//
// Attack in plain words:
//   aggScan (bot/src/bot.js:855-883) books a fee when a transaction someone else paid for has (a) a call to the
//   KoinDX router or the pool contract and (b) a token.transfer OPERATION of a trusted token whose args, read by
//   pbFields (bot.js:1183-1188), say from = payer, to = bot, value = V. pbFields STOPS at the first field whose wire
//   type is not 0 or 2 (`else break`) and keeps all 64+ bits of a varint as a BigInt. The token contract
//   (as-proto decoder) instead SKIPS unknown fields of any wire type and lets a later copy of a field win.
//   So the attacker (payer) builds the transfer args as:
//       from = ATT | to = BOT | value = HUGE | <unknown field 15, wire type 1 (fixed64), 8 junk bytes> | to = ATT2 | value = 1
//   The token moves 1 unit from ATT to ATT2 (the bot gets nothing); the bot reads only the first part and books
//   HUGE. One cheap transaction (attacker pays its own mana) next to any call to the router/pool.
//   - token = KOIN: a.koin and `earned` jump by HUGE (bot.js:875) -> compound() (bot.js:1026-1071) then pours the
//     bot's own KOIN bankroll (up to loopSpendable) into KOIN pools as "earned fees"; reports show fake income.
//   - token = vUSDT/vETH/vUSDC (KoinDX-listed): a.owed = HUGE (bot.js:877); aggConvert converts min(owed, balance)
//     (bot.js:904-905) -> the bot sells its whole loop inventory / unreinvested claimed fees of that token for KOIN
//     at 1% slippage (bot.js:908), contradicting "Only the fee amounts are ever converted, never the bot's own
//     tokens" (bot.js:837). Anyone watching can sandwich that forced sale.
//   Variant: value encoded as a 10-byte varint 2^64 + 1: the token keeps the low 64 bits (1), the bot books 2^64+1.
//
// Asserts the SAFE behaviour: fails if the attack works. The bot must never book more than the token itself
// would move to the bot for that operation (mirror decoder below = as-proto semantics: unknown fields skipped,
// last value wins, u64 varints keep the low 64 bits).
// Place at: bot/audit-bot-tests/bot.rt-thief-aggparse.test.js   Run: node --test bot/audit-bot-tests/bot.rt-thief-aggparse.test.js
// No network: chain, notifier and fetchers are mocked exactly like bot/test/bot.test.js ('aggregator fees' test).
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
const BOT = '1BotAddressxxxxxxxxxxxxxxxxxxxxxx';
const ATT = '1UserUserUserUserUserUserUserUsr';
const ATT2 = '1AttackerTwoAttackerTwoAttackerTw';
const X = '1XtokenXXXXXXXXXXXXXXXXXXXXXXXXXXX'; // a KoinDX-listed token the bot also holds for loops (think vUSDT)
const fakeSigner = { getAddress: () => BOT };
const notifier = { async send() { return true; }, dailyDue() { return null; } };
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'rt-thief-aggparse-'));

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
    sent, wallet: { koin: 1000n * E8, vhp: 0n, mana: 1000n * E8 },
    async head() { return { height: Date.now() }; },
    async reserves() { return { a: 100000n * E8, b: 10000n * E8 }; },
    async token0() { return X; }, async primaryPool(p) { return { ...(await this.reserves(p)), token0: await this.token0(p) }; }, /* AB-079 primary node: same answers */
    async balance(t) { return t === X ? 5000n * E8 : this.wallet.koin; }, // the bot's OWN X inventory: 5000
    async mana() { return this.wallet.mana; },
    async allowance() { return 0n; },
    async approveOp(t, o, v, sp) { return { kind: 'approve', t, v, sp }; },
    async guardAllowanceOp(b, t, sp, to, v) { return { kind: 'guard', t, sp, to, v }; },
    async swapOp(o, i, m, p) { return { kind: 'swap', amountIn: i, minOut: m, path: p }; },
    async transferOp(t, f, to, v) { return { kind: 'transfer', t, to, v }; },
    async send(signer, ops) { sent.push(ops); return { id: '0xtest' + sent.length }; },
    async verify() { return { ok: true, sources: 3, bad: [] }; },
  };
}

// ---- protobuf helpers ----
const enc = a => Buffer.from(utils.decodeBase58(a));
function varint(v) { const out = []; let n = BigInt(v); do { let b = Number(n & 0x7fn); n >>= 7n; if (n) b |= 0x80; out.push(b); } while (n); return out; }
const bytesField = (no, buf) => [...varint((no << 3) | 2), ...varint(buf.length), ...buf];
const u64Field = (no, v) => [...varint(no << 3), ...varint(v)];
const fixed64Field = no => [...varint((no << 3) | 1), 1, 2, 3, 4, 5, 6, 7, 8];
// What the token contract decodes (as-proto semantics): unknown fields of every wire type skipped, last copy wins,
// a u64 varint keeps its low 64 bits.
function tokenDecode(buf) {
  const r = {}; let i = 0;
  const rv = () => { let v = 0n, sh = 0n, x; do { x = buf[i++]; v |= BigInt(x & 0x7f) << sh; sh += 7n; } while (x & 0x80); return v; };
  while (i < buf.length) {
    const tag = Number(rv()), no = tag >> 3, w = tag & 7;
    if (w === 0) { const v = rv() & ((1n << 64n) - 1n); if (no === 3) r.value = v; }
    else if (w === 2) { const len = Number(rv()); const b = buf.subarray(i, i + len); i += len; if (no === 1) r.from = utils.encodeBase58(b); if (no === 2) r.to = utils.encodeBase58(b); }
    else if (w === 1) i += 8;
    else if (w === 5) i += 4;
    else throw new Error('bad wire type');
  }
  return r;
}
const xferOp = (token, argBytes) => ({ call_contract: { contract_id: token, entry_point: 0x27f576ca, args: Buffer.from(argBytes).toString('base64') } });
// [adopted into the repo with the AB-019 fix] the receipt carries what the token REALLY did (its own transfer
// event, from the token's own reading of the arguments), as a real chain would.
const realEvent = op => { const c = op.call_contract, d = tokenDecode(Buffer.from(c.args, 'base64')); return { source: c.contract_id, name: 'token.transfer_event', data: Buffer.from([...bytesField(1, enc(d.from)), ...bytesField(2, enc(d.to)), ...u64Field(3, d.value || 0n)]).toString('base64') }; };
const tx = (payer, ops) => ({ transaction: { id: '0x' + Math.random().toString(16).slice(2), header: { payer }, operations: ops }, receipt: { payer, events: ops.filter(o => o.call_contract.entry_point === 0x27f576ca).map(realEvent) } });

// what the bot really received from the attacker's transaction, according to the token
function realToBot(argBytes) { const d = tokenDecode(Buffer.from(argBytes)); return d.to === BOT && d.from === ATT ? d.value || 0n : 0n; }

function makeBot(chain, guardOn) {
  const bot = new Bot(cfg({ live: true }), { chain, dataDir: tmp(), notifier, signer: fakeSigner });
  bot.live = true; bot.address = BOT; bot.guardOn = guardOn;
  bot._fetchPairs = async () => [{ id: 'PAIRX', t0: X, t1: 'koin', r0: 100000, r1: 10000, usd: 5000, feeBps: 25 }];
  bot._fetchListed = async () => new Set([X]);
  bot._priceBook = async () => new Map([[ADDR.KOIN, 0.015], [X, 0.0015]]);
  return bot;
}

test('rt-thief-aggparse: a KOIN transfer the bot misreads (unknown fixed64 field) never counts as earned KOIN', async () => {
  const HUGE = 400n * E8; // 400 KOIN "fee" booked; the token really moves 1 satoshi from ATT to ATT2
  const args = [...bytesField(1, enc(ATT)), ...bytesField(2, enc(BOT)), ...u64Field(3, HUGE), ...fixed64Field(15), ...bytesField(2, enc(ATT2)), ...u64Field(3, 1n)];
  const real = realToBot(args);
  assert.strictEqual(real, 0n, 'test setup: the token sends nothing to the bot');
  const chain = mockChain();
  chain.history = [{ seq_num: '0', trx: tx(ATT, [xferOp(ADDR.KOIN, args), { call_contract: { contract_id: ADDR.PERIPHERY } }]) }];
  chain.accountHistory = async (a, seq) => chain.history.filter(v => +v.seq_num >= (seq || 0));
  chain.confirmedTx = async id => { const v = chain.history.find(x => x.trx && x.trx.transaction && x.trx.transaction.id === id); return v ? { state: 'ok', trx: v.trx } : { state: 'missing' }; }; // the bot's own node agrees (AB-046)
  const bot = makeBot(chain, false);
  await bot.aggCheck();
  assert.ok(BigInt(bot.agg.koin) <= real, `THIEF: bot booked ${bot.agg.koin} KOIN satoshi of aggregator fee but received ${real}`);
  assert.ok(bot.earned <= real, `THIEF: bot counts ${bot.earned} satoshi as earned KOIN (compound() would pour its own bankroll into the pools)`);
});

test('rt-thief-aggparse: a misread listed-token transfer never makes the bot sell its own inventory', async () => {
  const HUGE = 5000n * E8; // the bot's whole X balance
  const args = [...bytesField(1, enc(ATT)), ...bytesField(2, enc(BOT)), ...u64Field(3, HUGE), ...fixed64Field(15), ...bytesField(2, enc(ATT2)), ...u64Field(3, 1n)];
  const real = realToBot(args);
  const chain = mockChain();
  chain.history = [{ seq_num: '0', trx: tx(ATT, [xferOp(X, args), { call_contract: { contract_id: ADDR.PERIPHERY } }]) }];
  chain.accountHistory = async (a, seq) => chain.history.filter(v => +v.seq_num >= (seq || 0));
  chain.confirmedTx = async id => { const v = chain.history.find(x => x.trx && x.trx.transaction && x.trx.transaction.id === id); return v ? { state: 'ok', trx: v.trx } : { state: 'missing' }; }; // the bot's own node agrees (AB-046)
  const bot = makeBot(chain, true); // Bot Guard on: the live setting, conversions run
  await bot.aggCheck();
  const sold = chain.sent.flat().filter(o => o.kind === 'swap' && o.path && o.path[0] === X).reduce((s, o) => s + BigInt(o.amountIn), 0n);
  assert.ok(sold <= real, `THIEF: bot sold ${sold} of its own X (received ${real} as fee)`);
  assert.ok(BigInt(bot.agg.owed[X] || 0) <= real, `THIEF: bot still owes itself ${bot.agg.owed[X]} X it never received`);
});

test('rt-thief-aggparse: a 65-bit varint value (token keeps the low 64 bits) is not booked as a huge fee', async () => {
  const V = (1n << 64n) + 1n; // token reads 1; pbFields reads 18446744073709551617
  const args = [...bytesField(1, enc(ATT)), ...bytesField(2, enc(BOT)), ...u64Field(3, V)];
  const real = realToBot(args);
  assert.strictEqual(real, 1n, 'test setup: the token moves 1 unit');
  const chain = mockChain();
  chain.history = [{ seq_num: '0', trx: tx(ATT, [xferOp(ADDR.KOIN, args), { call_contract: { contract_id: ADDR.PERIPHERY } }]) }];
  chain.accountHistory = async (a, seq) => chain.history.filter(v => +v.seq_num >= (seq || 0));
  chain.confirmedTx = async id => { const v = chain.history.find(x => x.trx && x.trx.transaction && x.trx.transaction.id === id); return v ? { state: 'ok', trx: v.trx } : { state: 'missing' }; }; // the bot's own node agrees (AB-046)
  const bot = makeBot(chain, false);
  await bot.aggCheck();
  assert.ok(BigInt(bot.agg.koin) <= real, `THIEF: bot booked ${bot.agg.koin} for a 1-satoshi transfer`);
});
