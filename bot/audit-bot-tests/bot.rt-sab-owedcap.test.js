// Audit Bot red-team (SABOTEUR), A-Few-Pools commit 89c4f2255829bcb9b173b3536152fc255d1a5689 (fix-check).
// Place at: bot/audit-bot-tests/bot.rt-sab-owedcap.test.js   Run: node --test bot/audit-bot-tests/bot.rt-sab-owedcap.test.js
//
// Attack (fill the 20-token "owed" cap with dust that can never be converted, so real fees are never booked):
//   One attacker transaction (attacker pays): 20 token.transfer operations of 1 base unit each, of 20 different
//   KoinDX-listed tokens, from the attacker to the bot, plus any call to the pool contract. aggScan books all 20
//   (bot/src/bot.js:178-189). 1 unit converts to 0 KOIN, so aggConvert skips each one for ever ("no route ... it waits",
//   bot.js:218; or minOut 0, bot.js:220) and never deletes it. AGG_MAX_TOKENS = 20 (bot.js:494) is now full, so every
//   later REAL website fee in any other token is refused ("not booked", bot.js:188-189) and never converted: the
//   aggregator revenue in new tokens is lost for good. The cap never empties by itself. Attacker cost: 20 base units of
//   tokens (fractions of a cent) and one transaction's mana.
//
// Asserts the SAFE behaviour (fails if the attack works): a real fee paid by a trader after the dust is still booked
// (or converted).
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
    async send(signer, ops) { sent.push(ops); return { id: '0xtest' + sent.length }; },
    async verify() { return { ok: true, sources: 3, bad: [] }; },
  };
}
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'rt-sab-cap-'));
const notifier = { async send() { return true; }, dailyDue() { return null; } };
const BOT = '1BotAddressxxxxxxxxxxxxxxxxxxxxxx';
const fakeSigner = { getAddress: () => BOT };
const enc = a => Buffer.from(utils.decodeBase58(a));
const varint = v => { const out = []; let n = BigInt(v); do { let b = Number(n & 0x7fn); n >>= 7n; if (n) b |= 0x80; out.push(b); } while (n); return out; };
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

test('rt-sab-owedcap: 20 one-unit dust fees do not stop a later real website fee from being booked', async () => {
  const dust = Array.from({ length: 20 }, (_, i) => utils.encodeBase58(new Uint8Array(25).fill(60 + i))); // 20 listed tokens
  const REAL = utils.encodeBase58(new Uint8Array(25).fill(99));  // e.g. vUSDC: listed, deep pool
  const ATT = utils.encodeBase58(new Uint8Array(25).fill(35));
  const TRADER = utils.encodeBase58(new Uint8Array(25).fill(36));
  const all = [...dust, REAL];
  const chain = mockChain();
  chain.history = [
    { seq_num: '0', trx: tx(ATT, [...dust.map(t => xfer(t, ATT, BOT, 1n)), POOL]) },                    // the attack: 20 units in total
    { seq_num: '1', trx: tx(TRADER, [xfer(REAL, TRADER, BOT, 5n * E8), ADDR.PERIPHERY]) },               // a real 0.1% site fee, later
  ];
  chain.accountHistory = async (a, seq) => chain.history.filter(v => +v.seq_num >= (seq || 0));
  chain.confirmedTx = async id => { const v = chain.history.find(x => x.trx && x.trx.transaction && x.trx.transaction.id === id); return v ? { state: 'ok', trx: v.trx } : { state: 'missing' }; }; // the bot's own node agrees (AB-046)
  chain.balance = async t => (dust.includes(t) ? 1n : t === REAL ? 5n * E8 : chain.wallet.koin);
  chain.reserves = async () => ({ a: 100000n * E8, b: 10000n * E8 });
  chain.token0 = async id => all[+id.slice(4)];
  chain.ownPools = async () => [];
  const bot = new Bot(cfg({ ownPools: { contract: POOL, pairs: [], discover: false } }), { chain, dataDir: tmp(), notifier, signer: fakeSigner, stopFile: path.join(tmp(), 'STOP') });
  bot.live = true; bot.address = BOT; bot.guardOn = true;
  bot._fetchPairs = async () => all.map((t, i) => ({ id: 'PAIR' + i, t0: t, t1: 'koin', r0: 100000, r1: 10000, usd: 50000, feeBps: 25 }));
  bot._fetchListed = async () => new Set(['koin', 'vhp', ...all]);

  // the first check reads only the attack (as if the trader's swap came after it); the cap is then full
  const hist = chain.history; chain.history = hist.slice(0, 1);
  bot.lastAgg = 0; await bot.aggCheck();
  chain.history = hist;
  for (let i = 0; i < 3; i++) { bot.lastAgg = 0; await bot.aggCheck(); }

  const booked = bot.agg.owed[REAL] !== undefined || bot.agg.converted[REAL] !== undefined;
  const stuck = dust.filter(t => bot.agg.owed[t] !== undefined).length;
  assert.strictEqual(booked, true,
    `RT-SAB-owedcap: the trader's real 5-unit fee was NOT booked: ${stuck} one-unit dust entries fill the ${20}-token cap and are never converted or dropped`);
});
