// Red-team IMPERSONATOR: spoofed "aggregator fee" event makes the bot sign a transaction that runs attacker code.
// Attack: the attacker deploys contract X (not on KoinDX's token list) whose code emits an event NAMED
// 'token.transfer_event' (System.event lets any contract pick any name and any impacted list) with
// to = bot, value = huge, impacted = [bot]. They send it in a transaction they pay for that also makes any call
// to the KoinDX router. aggScan (bot.js:586-611) only checks: payer != bot, not reverted, some op calls the
// router/pool, event name, to == bot. It never checks that the source is a real/listed token, so a.owed[X] is
// set. aggConvert (bot.js:615+) reads balance(X) from X itself (attacker answers anything), routes X -> KOIN via
// an attacker KoinDX pair, and signs [X.approve(...), router.swap(X -> KOIN)]. The start token is never checked
// against the listed set (aggRoute's known() is applied to MIDDLE tokens only, bot.js:686), and neither
// aggConvert nor aggRoute looks at guardOn for it. X.approve then runs as a top-level op in the bot's signed
// transaction: with the Bot Guard OFF it can call KOIN.transfer(from = bot) and empty the hot wallet.
// Safe behaviour asserted here (Bot Guard OFF): no transaction the bot sends touches the unlisted token X.
// Place at: bot/audit-bot-tests/bot.rt-imp-aggspoof.test.js
const test = require('node:test');
const assert = require('node:assert');
const os = require('os');
const fs = require('fs');
const path = require('path');
const { Bot } = require('../src/bot');
const { ADDR } = require('../src/chain');

const E8 = 100000000n;
const BOT = '1BotAddressxxxxxxxxxxxxxxxxxxxxxx';
const ATTACKER = '1UserUserUserUserUserUserUserUsr';
const X = '1XtokenXXXXXXXXXXXXXXXXXXXXXXXXXXX'; // attacker contract, NOT on KoinDX's list
const fakeSigner = { getAddress: () => BOT };
const notifier = { async send() { return true }, dailyDue() { return null } };

function cfg() {
  return {
    mode: 'paper', rpc: [], producerAddress: '1DAHmrQJMAbn4FmMMrew78wPUizjVdbBrd', reserveKoin: 100, lowBalanceKoin: 150, pollMs: 3000, remotePause: false,
    vhp: { enabled: false, minEdgePct: 1, slippagePct: 0.5, minTradeKoin: 1, sweepMinVhp: 1 },
    loops: { enabled: false, starts: ['koin'], minProfitKoin: 0.5, keepProfitPct: 50, includeUnlisted: false, allowTokens: [], minPoolUsd: 1, scanEverySec: 60 },
    paper: { startKoin: 1000 },
  };
}
function encEvent(src, from, to, v) {
  const { utils } = require('koilib');
  const f = Buffer.from(utils.decodeBase58(from)), t = Buffer.from(utils.decodeBase58(to));
  const vb = []; let n = BigInt(v); do { let b = Number(n & 0x7fn); n >>= 7n; if (n) b |= 0x80; vb.push(b); } while (n);
  return { source: src, name: 'token.transfer_event', data: Buffer.from([0x0a, f.length, ...f, 0x12, t.length, ...t, 0x18, ...vb]).toString('base64') };
}
function mockChain() {
  const sent = [];
  return {
    sent,
    async head() { return { height: 1 } },
    async balance(t) { return t === X ? 10n ** 15n : 4900n * E8 }, // X answers its own balanceOf with whatever it likes
    async mana() { return 4900n * E8 },
    async reserves() { return { a: 100000n * E8, b: 10000n * E8 } },
    async token0() { return X }, async primaryPool(p) { return { ...(await this.reserves(p)), token0: await this.token0(p) }; }, /* AB-079 primary node: same answers */
    async approveOp(t, o, v, sp) { return { kind: 'approve', t, v, sp } },
    async guardAllowanceOp(b, t, c) { return { kind: 'guard', t, c } },
    async swapOp(o, i, m, p) { return { kind: 'swap', amountIn: i, minOut: m, path: p } },
    async ownSwapOp() { return { kind: 'ownswap' } },
    async transferOp(t, f, to, v) { return { kind: 'transfer', t, to, v } },
    async send(signer, ops) { sent.push(ops); return { id: '0xtest' + sent.length } },
    async verify() { return { ok: true, sources: 1, bad: [] } },
    // the bot's own node has the same transaction (AB-046)
    async confirmedTx(id) { const [v] = await this.accountHistory(); return { state: 'ok', trx: v.trx }; },
    async accountHistory(a, seq) {
      return [{
        seq_num: '0',
        trx: {
          transaction: { id: '0xspoof', header: { payer: ATTACKER }, operations: [{ call_contract: { contract_id: X } }, { call_contract: { contract_id: ADDR.PERIPHERY } }] },
          receipt: { payer: ATTACKER, events: [encEvent(X, ATTACKER, BOT, 10n ** 15n)] },
        },
      }].filter(v => +v.seq_num >= (seq || 0));
    },
  };
}

test('rt-imp-aggspoof: a fake transfer_event from an unlisted contract never makes the bot (guard OFF) sign a tx touching it', async () => {
  const chain = mockChain();
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rtimp-agg-'));
  const bot = new Bot(cfg(), { chain, dataDir: dir, notifier, signer: fakeSigner });
  bot.live = true; bot.address = BOT; bot.signer = fakeSigner;
  bot.guardOn = false; // Bot Guard not installed / removed
  bot._fetchPairs = async () => [{ id: 'PAIRX', t0: X, t1: 'koin', r0: 100000, r1: 10000, usd: 50, feeBps: 25 }]; // attacker's $50 KoinDX pair
  bot._fetchListed = async () => new Set(); // X is not listed
  await bot.aggCheck();
  const touching = chain.sent.flat().filter(o => o && (o.t === X || (Array.isArray(o.path) && o.path.includes(X))));
  assert.strictEqual(touching.length, 0,
    `bot signed ${touching.length} op(s) on attacker contract X (approve/swap run X's code inside the bot's own transaction): ${JSON.stringify(touching, (k, v) => typeof v === 'bigint' ? v.toString() : v)}`);
});
