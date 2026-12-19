// Red-team IMPERSONATOR: book an "aggregator fee" that was never paid.
// Attack: aggScan (bot/src/bot.js:855-884) books a fee from the transfer OPERATION's arguments (token, from = payer,
// to = bot, value) in any non-reverted transaction of the bot's history that also calls the router or the pool. It
// never checks that the transfer took effect: no look at the receipt's events from that token, no balance change.
// A transaction lands in the bot's history whenever any event names the bot in `impacted` (any contract can emit
// one). So the attacker sends, paying mana themselves:
//   1) trustedToken.transfer(from = attacker, to = bot, value = huge) on a listed token whose transfer RETURNS false
//      instead of reverting (older KCS-1 style tokens) or that charges a transfer fee, 2) any call to the KoinDX
//      router (a read-only entry is enough), 3) a call to the attacker's contract that emits an event with
//      impacted = [bot].
// The receipt is not reverted, nothing reaches the bot, but a.owed[token] = huge. aggConvert then sells
// min(owed, bot balance) of that token (bot.js:904-905): the bot's OWN holdings of it (e.g. a loop start token),
// which the comment at bot.js:837 promises never happens. The same booking gap applies to forked-out transactions:
// accountHistory reads with irreversible: false (bot/src/chain.js:170).
// [Which listed tokens return false instead of reverting is chain data I could not check: Low/Medium.]
// Asserts the SAFE behaviour: fails if the attack works. Suggested fix: count a fee only when the receipt also
// carries that token's own token.transfer_event (source = token) with the same from/to/value, and read history
// up to the last irreversible block.
// Place at: bot/audit-bot-tests/bot.rt-imp-aggnoeffect.test.js
const test = require('node:test');
const assert = require('node:assert');
const os = require('os');
const fs = require('fs');
const path = require('path');
const { utils } = require('koilib');
const { Bot } = require('../src/bot');
const { ADDR } = require('../src/chain');

const E8 = 100000000n;
const BOT = '1NsQbH5AhQXgtSNg1ejpFqTi2hmCWz1eQS';
const ATTACKER = '1FkSxrCK6D3ELi2taw8QLgxPMBUnnoxfgy';
const LISTED = '1Ee4FLRyLWEhmhGZzwiRe82yXtJmq5J7yJ'; // RLE: stands for any KoinDX-listed token whose fees are sold (vUSDT is always kept since 2026-12-18)
const EVIL = '19dG7aZ6oTVCmTPrLWAd3tbKeyG4jk1bAC';
const fakeSigner = { getAddress: () => BOT };
const notifier = { async send() { return true }, dailyDue() { return null } };

function varint(v) { const out = []; let n = BigInt(v); do { let b = Number(n & 0x7fn); n >>= 7n; if (n) b |= 0x80; out.push(b); } while (n); return out; }
function transferPb(from, to, v) {
  const f = Buffer.from(utils.decodeBase58(from)), t = Buffer.from(utils.decodeBase58(to));
  return Buffer.from([0x0a, f.length, ...f, 0x12, t.length, ...t, 0x18, ...varint(v)]).toString('base64');
}
function history(events, token = LISTED) {
  return {
    // the bot's own node has the same transaction (AB-046)
    async confirmedTx(id) { const [v] = await this.accountHistory(); return { state: 'ok', trx: v.trx }; },
    async accountHistory(a, seq) {
      return [{
        seq_num: '0',
        trx: {
          transaction: { id: '0xnoeffect', header: { payer: ATTACKER }, operations: [
            { call_contract: { contract_id: token, entry_point: 0x27f576ca, args: transferPb(ATTACKER, BOT, 1000000n * E8) } },
            { call_contract: { contract_id: ADDR.PERIPHERY, entry_point: 1, args: '' } },
            { call_contract: { contract_id: EVIL, entry_point: 1, args: '' } }, // emits an event with impacted = [bot]
          ] },
          receipt: { payer: ATTACKER, reverted: false, events },
        },
      }].filter(v => +v.seq_num >= (seq || 0));
    },
  };
}
function makeBot(chain, token = LISTED) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rtimp-noeffect-'));
  const bot = new Bot({
    mode: 'paper', rpc: [], producerAddress: '1DAHmrQJMAbn4FmMMrew78wPUizjVdbBrd', reserveKoin: 100, lowBalanceKoin: 150, pollMs: 3000, remotePause: false,
    vhp: { enabled: false }, loops: { enabled: false, includeUnlisted: false, allowTokens: [] }, paper: { startKoin: 1000 },
  }, { chain, dataDir: dir, notifier, signer: fakeSigner });
  bot.live = true; bot.address = BOT; bot.guardOn = true;
  bot._fetchListed = async () => new Set([token]);
  return bot;
}

test('rt-imp-aggnoeffect: a transfer operation that moved nothing (no transfer event from the token) is not booked as an owed fee', async () => {
  const evilEvent = { source: EVIL, name: 'anything', data: '', impacted: [BOT] };
  const bot = makeBot(history([evilEvent]));
  await bot.aggScan();
  assert.strictEqual(bot.agg.owed[LISTED], undefined,
    `booked ${bot.agg.owed[LISTED]} owed for a transfer the token never made: aggConvert would sell the bot's own ${LISTED}`);
});

test('rt-imp-aggnoeffect-control: a real fee (operation AND the token\'s own transfer event) is still booked', async () => {
  const real = { source: LISTED, name: 'token.transfer_event', data: transferPb(ATTACKER, BOT, 1000000n * E8), impacted: [BOT, ATTACKER] };
  const bot = makeBot(history([real]));
  await bot.aggScan();
  assert.strictEqual(bot.agg.owed[LISTED], (1000000n * E8).toString(), 'fixture: a real fee must be booked');
});

// 2026-12-18: vUSDT (like UP, vETH, vUSDC) is always kept. A forged "fee" in a kept token must not be booked either:
// a kept pile later goes into the pools, which would put the bot's own vUSDT there
const VUSDT = '12VoHz41a4HtfiyhTWbg9RXqGMRbYk6pXh';
test('rt-imp-aggnoeffect-kept: a transfer that moved nothing in a kept token (vUSDT) is not booked as kept', async () => {
  const evilEvent = { source: EVIL, name: 'anything', data: '', impacted: [BOT] };
  const bot = makeBot(history([evilEvent], VUSDT), VUSDT);
  await bot.aggScan();
  assert.strictEqual(bot.agg.kept[VUSDT], undefined, `booked ${bot.agg.kept[VUSDT]} kept vUSDT for a transfer the token never made`);
  assert.strictEqual(bot.agg.owed[VUSDT], undefined);
});
test('rt-imp-aggnoeffect-kept-control: a real vUSDT fee is booked as kept, never as owed (never sold)', async () => {
  const real = { source: VUSDT, name: 'token.transfer_event', data: transferPb(ATTACKER, BOT, 1000000n * E8), impacted: [BOT, ATTACKER] };
  const bot = makeBot(history([real], VUSDT), VUSDT);
  await bot.aggScan();
  assert.strictEqual(bot.agg.kept[VUSDT], (1000000n * E8).toString(), 'fixture: a real fee must be booked');
  assert.strictEqual(bot.agg.owed[VUSDT], undefined, 'a kept token is never queued for sale');
});
