// Audit Bot red-team (SABOTEUR) attack test, A-Few-Pools commit c8f4ead3f10fc08541dd2d3be04779c135ff4244.
// Place at: bot/audit-bot-tests/bot.rt-sab-aggflood.test.js   Run: node --test bot/audit-bot-tests/bot.rt-sab-aggflood.test.js
//
// Attack: the attacker deploys N throw-away contracts (or one tx whose contracts each emit a fake
// "token.transfer_event" to the bot next to a call to the pool contract). aggScan (bot/src/bot.js:586-611) adds every
// emitter to agg.owed with no listing check and no cap. Every aggregator check (every 10 minutes, bot.js:705-712) then
// walks ALL owed tokens (bot.js:618-629): one balance_of read of attacker code on the bot's node and one aggRoute each,
// and aggRoute re-downloads the whole KoinDX pair list (fetchPairs: up to 11 HTTP pages, bot.js:881-890) plus the token
// list PER TOKEN (bot.js:672-674). Tokens with no route are never dropped ("it waits", bot.js:624), so the work never ends.
// With a few hundred fake tokens that is thousands of api.koindx.com requests per cycle from the owner's IP: KoinDX
// rate-limits it, and the same fetchPairs is what loopCheck needs (bot.js:272), so loops stop ("error: 429 ...").
// The ledger also grows by one 'agg-fee' line per fake event (bot.js:602), which todayTotals/dailyReport re-read in full.
//
// Asserts the SAFE behaviour: FAILS today, PASSES once fee tokens are restricted (listed/allow-listed or capped) and
// the pair list is fetched at most once per check.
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
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'kcbot-rt-'));
const notifier = { async send() { return true; }, dailyDue() { return null; } };
const fakeSigner = { getAddress: () => '1BotAddressxxxxxxxxxxxxxxxxxxxxxx' };
const enc = a => Buffer.from(utils.decodeBase58(a));
const ev = (src, from, to, v) => {
  const f = enc(from), t = enc(to);
  const vb = []; let n = BigInt(v); do { let b = Number(n & 0x7fn); n >>= 7n; if (n) b |= 0x80; vb.push(b); } while (n);
  return { source: src, name: 'token.transfer_event', data: Buffer.from([0x0a, f.length, ...f, 0x12, t.length, ...t, 0x18, ...vb]).toString('base64') };
};

test('rt-sab-aggflood: many fake fee tokens do not multiply KoinDX API calls or pile up as owed forever', async () => {
  const BOT = fakeSigner.getAddress();
  const POOL = '17JXKTCKbhAemkUnU7414frEXBj2X6DebR';
  const ATT = '1UserUserUserUserUserUserUserUsr';
  const N = 50;
  const fakes = [];
  for (let i = 0; i < N; i++) { const b = new Uint8Array(25).fill(i + 10); fakes.push(utils.encodeBase58(b)); }
  const events = fakes.map(z => ev(z, ATT, BOT, 1n * E8));
  const history = [{ seq_num: '0', trx: { transaction: { id: '0xatt', header: { payer: ATT }, operations: [{ call_contract: { contract_id: POOL } }] }, receipt: { payer: ATT, events } } }];
  const sent = [];
  const chain = {
    async mana() { return 4900n * E8; },
    async balance(t) { return t === 'koin' || t === ADDR.KOIN ? 4900n * E8 : t === 'vhp' ? 0n : 1n * E8; }, // fakes report a balance
    async reserves() { return { a: 1n, b: 1n }; }, async token0() { return null; }, async primaryPool(p) { return { ...(await this.reserves(p)), token0: await this.token0(p) }; }, /* AB-079 primary node: same answers */
    async approveOp() { return { kind: 'approve' }; }, async swapOp() { return { kind: 'swap' }; },
    async send(s, ops) { sent.push(ops); return { id: '0x' + sent.length }; },
    async ownPools() { return []; },
    accountHistory: async (a, seq) => history.filter(v => +v.seq_num >= (seq || 0)),
    confirmedTx: async id => { const v = history.find(x => x.trx && x.trx.transaction && x.trx.transaction.id === id); return v ? { state: 'ok', trx: v.trx } : { state: 'missing' }; },
  };
  const bot = new Bot(cfg({ ownPools: { contract: POOL, pairs: [], discover: false } }), { chain, dataDir: tmp(), notifier, signer: fakeSigner });
  bot.live = true; bot.address = BOT; bot.guardOn = false;
  let pairsCalls = 0;
  bot._fetchPairs = async () => { pairsCalls++; return []; };      // no route for the fakes (the real call is up to 11 HTTP pages)
  bot._fetchListed = async () => new Set(['koin', 'vhp']);

  const cycles = 3;
  for (let c = 0; c < cycles; c++) { bot.lastAgg = 0; await bot.aggCheck(); }

  assert.ok(pairsCalls <= cycles, `RT-SAB-aggflood: ${N} fake fee tokens caused ${pairsCalls} full KoinDX pair-list downloads in ${cycles} checks (one per fake token per check; up to 11 HTTP requests each)`);
  const stillOwed = Object.keys(bot.agg.owed).filter(t => fakes.includes(t)).length;
  assert.strictEqual(stillOwed, 0, `RT-SAB-aggflood: ${stillOwed} unlisted fake tokens are kept as owed and re-processed every 10 minutes forever`);
  assert.strictEqual(sent.length, 0, 'no transaction is sent for fake tokens');
});
