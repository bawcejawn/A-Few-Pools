// Audit Bot red-team (SABOTEUR), A-Few-Pools commit 89c4f2255829bcb9b173b3536152fc255d1a5689 (fix-check).
// Place at: bot/audit-bot-tests/bot.rt-sab-ledgeramp.test.js   Run: node --test bot/audit-bot-tests/bot.rt-sab-ledgeramp.test.js
//
// Attack (grow the bot's files from one cheap transaction): the website puts exactly ONE fee transfer in a swap
// (js/swap.js:293-299), but aggScan (bot/src/bot.js:178-190) books EVERY token.transfer operation in the transaction.
// For KOIN each booking appends an 'agg-fee' line AND an 'earned' line to data/ledger.jsonl (bot.js:185-186, 318) and
// rewrites data/earned.json (bot.js:317). One attacker transaction with a few hundred 1-satoshi KOIN transfers to the bot
// plus a call to the pool contract adds hundreds of ledger lines; up to 10,000 such transactions are read per 10-minute
// check (20 pages x 500, bot.js:169). periodTotals() re-reads and JSON-parses the WHOLE ledger on every heartbeat
// (bot.js:416-418, every 30 min) and dailyReport/monthlyReport do the same (notify.js), so the attacker grows the
// owner's disk use and the bot's CPU/memory per heartbeat without limit; at hundreds of MB, readFileSync(...,'utf8')
// fails and the dashboard/daily email show zeros. Attacker cost: 1 satoshi per line pair plus its own mana.
//
// Asserts the SAFE behaviour (fails if the attack works): one transaction adds at most one fee booking (what the site
// builds), so the ledger grows by a small constant per attacker transaction.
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

test('rt-sab-ledgeramp: one attacker transaction with 300 one-satoshi KOIN transfers adds a bounded number of ledger lines', async () => {
  const ATT = utils.encodeBase58(new Uint8Array(25).fill(37));
  const N = 300;
  const sent = [];
  const chain = {
    sent, async head() { return { height: 1 }; }, async mana() { return 4900n * E8; },
    async balance() { return 4900n * E8; }, async send(s, ops) { sent.push(ops); return { id: '0x' + sent.length }; },
    history: [{ seq_num: '0', trx: tx(ATT, [...Array.from({ length: N }, () => xfer(ADDR.KOIN, ATT, BOT, 1n)), POOL]) }],
  };
  chain.accountHistory = async (a, seq) => chain.history.filter(v => +v.seq_num >= (seq || 0));
  chain.confirmedTx = async id => { const v = chain.history.find(x => x.trx && x.trx.transaction && x.trx.transaction.id === id); return v ? { state: 'ok', trx: v.trx } : { state: 'missing' }; }; // the bot's own node agrees (AB-046)
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rt-sab-ledger-'));
  const bot = new Bot(cfg({ ownPools: { contract: POOL, pairs: [], discover: false } }), { chain, dataDir: dir, notifier, signer: fakeSigner, stopFile: path.join(dir, 'STOP') });
  bot.live = true; bot.address = BOT; bot.guardOn = true;
  bot._fetchListed = async () => new Set(['koin', 'vhp']);
  bot._fetchPairs = async () => [];
  bot.lastAgg = 0; await bot.aggCheck();

  const lines = fs.readFileSync(path.join(dir, 'ledger.jsonl'), 'utf8').trim().split('\n').filter(Boolean).length;
  assert.ok(lines <= 4,
    `RT-SAB-ledgeramp: ONE attacker transaction (${N} x 1-satoshi KOIN, cost ${N} satoshi) added ${lines} ledger lines; ` +
    `10,000 such transactions per check would add ${lines * 10000} lines, all re-read on every heartbeat`);
});
