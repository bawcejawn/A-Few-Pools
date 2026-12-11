// Red-team INSIDER: does "pause" (STOP file, "paused": true, owner's GitHub pause issue) stop every
// transaction the bot signs? stop-bot.bat: "Emergency stop: ... stops trading until resume-bot.bat is run".
// README: "can be paused only by the owner (STOP file locally, or a GitHub issue opened by the owner account)".
// Audit regression test for AB-004 (every path that signs obeys the pause).
// These assert the PROMISED (safe) behaviour. Expected on commit c8f4ead: the aggregator-fee and fee-claim
// tests FAIL, because run() calls feeCheck()/aggCheck() on their own timer without stopped()/remotePause.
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
const fakeSigner = { getAddress: () => BOT };
const notifier = { async send() { return true; }, dailyDue() { return null; } };
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'rtins-'));

function cfg(over = {}) {
  return {
    mode: 'live', rpc: [], producerAddress: PRODUCER, reserveKoin: 100, lowBalanceKoin: 150, pollMs: 3000, remotePause: false,
    vhp: { enabled: true, minEdgePct: 1, slippagePct: 0.5, minTradeKoin: 1, sweepMinVhp: 1 },
    loops: { enabled: false, starts: ['koin'], minProfitKoin: 0.5, keepProfitPct: 50, includeUnlisted: false, allowTokens: [], minPoolUsd: 1, scanEverySec: 60 },
    paper: { startKoin: 1000 }, ...over,
  };
}
function mockChain() {
  const sent = [];
  return {
    sent,
    wallet: { koin: 1000n * E8, vhp: 0n, mana: 1000n * E8 },
    async head() { return { height: Date.now() }; },
    async reserves() { return { a: 100000n * E8, b: 10000n * E8 }; },
    async token0() { return X; },
    async primaryPool(p) { return { ...(await this.reserves(p)), token0: await this.token0(p) }; }, // AB-079 primary node: same answers in this mock
    async balance(t) { return t === X ? 5000n * E8 : 1000n * E8; },
    async mana() { return this.wallet.mana; },
    async allowance() { return 0n; },
    async approveOp(t, o, v) { return { kind: 'approve', t, v }; },
    async swapOp(o, i, m, p) { return { kind: 'swap', amountIn: i, minOut: m, path: p }; },
    async transferOp(t, f, to, v) { return { kind: 'transfer', t, to, v }; },
    async send(signer, ops) { sent.push(ops); return { id: '0xrt' + sent.length }; },
    async verify() { return { ok: true, sources: 3, bad: [] }; },
  };
}

const X = '1XtokenXXXXXXXXXXXXXXXXXXXXXXXXXXX';
const USER = '1UserUserUserUserUserUserUserUsr';
const enc = a => Buffer.from(utils.decodeBase58(a));
function transferEvent(src, from, to, v) {
  const f = enc(from), t = enc(to);
  const vb = []; let n = BigInt(v); do { let b = Number(n & 0x7fn); n >>= 7n; if (n) b |= 0x80; vb.push(b); } while (n);
  return { source: src, name: 'token.transfer_event', data: Buffer.from([0x0a, f.length, ...f, 0x12, t.length, ...t, 0x18, ...vb]).toString('base64') };
}
// a stranger's tx that calls the KoinDX router and sends 2000 X to the bot: the bot counts it as an "owed" fee and sells it
function aggBot(dataDir, opts = {}) {
  const chain = mockChain();
  // (adapted after AB-001: a real fee is a token.transfer OPERATION from the payer to the bot, and fee tokens
  //  are converted only with the Bot Guard on; the event alone no longer counts)
  const xferOp = { call_contract: { contract_id: X, entry_point: 0x27f576ca, args: transferEvent(X, USER, BOT, 2000n * E8).data } };
  chain.history = [{ seq_num: '0', trx: { transaction: { id: '0xa1', header: { payer: USER }, operations: [xferOp, { call_contract: { contract_id: ADDR.PERIPHERY } }] }, receipt: { payer: USER, events: [transferEvent(X, USER, BOT, 2000n * E8)] } } }];
  chain.accountHistory = async (a, seq) => chain.history.filter(v => +v.seq_num >= (seq || 0));
  chain.confirmedTx = async id => { const v = chain.history.find(x => x.trx && x.trx.transaction && x.trx.transaction.id === id); return v ? { state: 'ok', trx: v.trx } : { state: 'missing' }; }; // the bot's own node agrees (AB-046)
  const bot = new Bot(cfg(opts.cfg || {}), { chain, dataDir, notifier, signer: fakeSigner, ...opts.botOpts });
  bot.address = BOT; bot.guardOn = true;
  bot._fetchPairs = async () => [{ id: 'PAIRX', t0: X, t1: 'koin', r0: 100000, r1: 10000, usd: 5000, feeBps: 25 }];
  bot._fetchListed = async () => new Set([X]);
  bot._priceBook = async () => new Map([[ADDR.KOIN, 0.015], [X, 0.0015]]);
  return { bot, chain };
}

test('rt-ins control: without a pause the aggregator-fee conversion does sign a swap (the mock works)', async () => {
  const { bot, chain } = aggBot(tmp(), { botOpts: { stopFile: path.join(tmp(), 'NO-STOP') } });
  await bot.aggCheck();
  assert.strictEqual(chain.sent.length, 1, 'control: one conversion transaction is sent when not paused');
});

test('rt-ins STOP file: aggregator-fee conversion must not sign a swap while stopped', async () => {
  const dir = tmp();
  const stopFile = path.join(dir, 'STOP');
  fs.writeFileSync(stopFile, 'stopped');
  const { bot, chain } = aggBot(dir, { botOpts: { stopFile } });
  assert.strictEqual(bot.stopped(), true, 'bot reports itself stopped');
  await bot.aggCheck();
  assert.strictEqual(chain.sent.length, 0, 'emergency stop must stop every trade, including aggregator-fee conversions');
});

test('rt-ins "paused": true in config: aggregator-fee conversion must not sign a swap', async () => {
  const { bot, chain } = aggBot(tmp(), { cfg: { paused: true }, botOpts: { stopFile: path.join(tmp(), 'NO-STOP') } });
  await bot.aggCheck();
  assert.strictEqual(chain.sent.length, 0, 'config pause must stop aggregator-fee conversions');
});

test('rt-ins owner GitHub pause: aggregator-fee conversion must not sign a swap', async () => {
  const remotePause = { paused: true, reason: 'issue #1 "pause"', check: async () => true };
  const { bot, chain } = aggBot(tmp(), { botOpts: { stopFile: path.join(tmp(), 'NO-STOP'), remotePause } });
  await bot.aggCheck();
  assert.strictEqual(chain.sent.length, 0, 'remote pause must stop aggregator-fee conversions');
});

test('rt-ins STOP file: fee claim and reinvest must not sign while stopped', async () => {
  const dir = tmp();
  const stopFile = path.join(dir, 'STOP');
  fs.writeFileSync(stopFile, 'stopped');
  const chain = mockChain();
  const C = '1PoolContractxxxxxxxxxxxxxxxxxxxxx', ETH = '1ETHxxxxxxxxxxxxxxxxxxxxxxxxxxxxx', USDT = '1USDTxxxxxxxxxxxxxxxxxxxxxxxxxxxx';
  chain.feeSettings = async () => ({ collector: BOT, fee_to: BOT });
  chain.ownFees = async () => [{ tokenA: ETH, tokenB: USDT, feesA: 100000n, feesB: 3n * E8, reserveA: 3333333n, reserveB: 100n * E8, totalShares: 1000000n }];
  chain.claimOp = async (c, a, b, to) => ({ claim: [a, b, to] });
  chain.addLiquidityOp = async (...a) => ({ add: a });
  chain.balance = async t => (t === ETH ? 100000n : t === USDT ? 3n * E8 : 0n);
  const bot = new Bot(cfg({ ownPools: { contract: C, pairs: [] } }), { chain, dataDir: dir, notifier, signer: fakeSigner, stopFile });
  bot.address = BOT;
  const usd = (t, raw) => (t === USDT ? 1 : t === ETH ? 3000 : 0) * Number(raw) / 1e8;
  await bot.feeCheck(usd);
  assert.strictEqual(chain.sent.length, 0, 'emergency stop must stop fee claims and the add_liquidity reinvest');
});

test('rt-ins remote pause: only the repo owner\'s verified edit of the pause file counts (workflow bot and collaborator do not)', async () => {
  // (adapted after AB-009: the remote pause is pause.json on the owner-only bot-control branch)
  const { RemotePause } = require('../src/guard');
  const rp = new RemotePause('bawcejawn/A-Few-Pools', '', 0);
  const commits = [
    // (AB-024: the owner's real web edit is committed by GitHub's web-flow; fixture updated to match)
    { sha: 's2', author: { login: 'github-actions[bot]' }, commit: { verification: { verified: true } } },
    { sha: 's1', author: { login: 'helper' }, commit: { verification: { verified: true } } },
    { sha: 's0', author: { login: 'bawcejawn' }, committer: { login: 'web-flow' }, commit: { verification: { verified: true } } },
  ];
  const files = { s2: '{"paused": true}', s1: '{"paused": true}', s0: '{"paused": false}' };
  rp.fetch = async url => (/\/commits\?/.test(url) ? { ok: true, json: async () => commits }
    : { ok: true, text: async () => files[(url.match(/ref=([^&]+)/) || [])[1]] });
  assert.strictEqual(await rp.check(), false, 'edits by github-actions[bot] or a collaborator must not pause the bot');
});
