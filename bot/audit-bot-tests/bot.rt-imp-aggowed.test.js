// Red-team IMPERSONATOR: spoofed transfer_event inflates the bot's "owed" ledger (root cause of the agg spoof).
// Attack: any contract can emit an event named 'token.transfer_event' with to = bot and impacted = [bot]
// (System.event, Koinos). aggScan (bot.js:597-606) trusts the name + decoded fields and uses e.source as the
// token, so an event from a contract that is not a known token creates a.owed[source] with an arbitrary value,
// which later drives a signed conversion of that "token" (see bot.rt-imp-aggspoof.test.js).
// Also: the event's sender (f[1]) is never tied to the transaction's payer or to the swap the site builds
// (site fee = transfer from the trader's wallet to FEE_TO, js/swap.js:275).
// Safe behaviour asserted: an event whose source is not a listed / allow-listed token creates no owed entry,
// even with the Bot Guard ON (guard ON lets unlisted MIDDLE tokens run, but a spoofed fee should still not be trusted).
// Place at: bot/audit-bot-tests/bot.rt-imp-aggowed.test.js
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
const FAKE = '1XtokenXXXXXXXXXXXXXXXXXXXXXXXXXXX';
const fakeSigner = { getAddress: () => BOT };
const notifier = { async send() { return true }, dailyDue() { return null } };

function encEvent(src, from, to, v) {
  const { utils } = require('koilib');
  const f = Buffer.from(utils.decodeBase58(from)), t = Buffer.from(utils.decodeBase58(to));
  const vb = []; let n = BigInt(v); do { let b = Number(n & 0x7fn); n >>= 7n; if (n) b |= 0x80; vb.push(b); } while (n);
  return { source: src, name: 'token.transfer_event', data: Buffer.from([0x0a, f.length, ...f, 0x12, t.length, ...t, 0x18, ...vb]).toString('base64') };
}

test('rt-imp-aggowed: a transfer_event emitted by an unknown contract is not counted as an owed fee', async () => {
  const chain = {
    // the bot's own node has the same transaction (AB-046)
    async confirmedTx(id) { const [v] = await this.accountHistory(); return { state: 'ok', trx: v.trx }; },
    async accountHistory(a, seq) {
      return [{
        seq_num: '0',
        trx: {
          transaction: { id: '0xspoof', header: { payer: ATTACKER }, operations: [{ call_contract: { contract_id: FAKE } }, { call_contract: { contract_id: ADDR.PERIPHERY } }] },
          receipt: { payer: ATTACKER, events: [encEvent(FAKE, ATTACKER, BOT, 10n ** 15n)] },
        },
      }].filter(v => +v.seq_num >= (seq || 0));
    },
  };
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rtimp-owed-'));
  const bot = new Bot({
    mode: 'paper', rpc: [], producerAddress: '1DAHmrQJMAbn4FmMMrew78wPUizjVdbBrd', reserveKoin: 100, lowBalanceKoin: 150, pollMs: 3000, remotePause: false,
    vhp: { enabled: false }, loops: { enabled: false, includeUnlisted: true, allowTokens: [] }, paper: { startKoin: 1000 },
  }, { chain, dataDir: dir, notifier, signer: fakeSigner });
  bot.live = true; bot.address = BOT; bot.guardOn = true;
  bot._fetchListed = async () => new Set(); // FAKE is on no token list
  await bot.aggScan();
  assert.strictEqual(bot.agg.owed[FAKE], undefined,
    `spoofed event from ${FAKE} was booked as ${bot.agg.owed[FAKE]} owed: any contract can name an event token.transfer_event`);
});
