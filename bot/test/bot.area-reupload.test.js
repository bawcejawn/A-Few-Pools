// Audit round 3 proof test for AB-047 (bot), from the audit of commit b8b3564 (line numbers below are from that commit).
// Finding BOT-N2 (AB-005 alert): the code-change alert is keyed by the NEW hash only ('hash:' + st.hash,
// bot/src/bot.js:1042) and an alert whose key was ever sent is never sent again (bot.js:1068, 'sent:' keys kept in
// s.seen). An upload does not close the 24 h announcement window (contracts/pool/assembly/Pool.ts:650-655: the
// announcement stays, nothing clears it on upload), so inside one window:
//   1. attacker (contract key) uploads code B          -> "CODE CHANGED" email (hash:B)
//   2. owner re-uploads the good code A                 -> "CODE CHANGED" email (hash:A)
//   3. attacker uploads B again (same window, no new announcement needed) -> NO email: 'sent:hash:B' is already seen.
// SAFE behaviour asserted: every change of the live code hash emails, also a change back to a hash seen before.
// Failed on b8b3564 (the third change was silent); passes since the AB-047 fix.
const test = require('node:test');
const assert = require('node:assert');
const os = require('os');
const fs = require('fs');
const path = require('path');
const { Bot } = require('../src/bot');

const POOL = '17JXKTCKbhAemkUnU7414frEXBj2X6DebR';
const A = '5ed4148e' + '0'.repeat(56), B = 'bad0bad0' + '0'.repeat(56);
const FLAGS = 'call_contract=true transaction_application=false upload_contract=true';

function makeBot() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'area-reupload-'));
  const mails = [];
  const chain = {
    // one announcement, still open the whole time (the upload does not clear it)
    state: { announcedAt: '1764720000000', allowedFrom: '1764720000000', allowedUntil: '1764806400000', hash: A, flags: FLAGS },
    async upgradeState() { return { ...this.state }; },
    // the contract's own history shows nothing (Pool.ts emits upgrade events with impacted = [], and an upload
    // emits no event at all); only the code hash can tell
    async upgradeEvents(c, seq) { return { events: [], next: seq == null ? 100 : seq }; },
  };
  const notifier = { async send(kind, key, title, body, every) { mails.push({ kind, key, title, body, every }); return true; }, dailyDue() { return null; } };
  const bot = new Bot({ mode: 'paper', rpc: [], producerAddress: '1DAHmrQJMAbn4FmMMrew78wPUizjVdbBrd', reserveKoin: 100, lowBalanceKoin: 150, pollMs: 3000, remotePause: false,
    vhp: { enabled: false }, loops: { enabled: false }, paper: { startKoin: 1000 }, ownPools: { contract: POOL, pairs: [] } }, { chain, dataDir: dir, notifier });
  return { bot, chain, mails };
}

test('area-reupload: a second upload of already-seen code inside the same announcement window still emails', async () => {
  const { bot, chain, mails } = makeBot();
  await bot.upgradeWatch(); // "watch is ON"
  chain.state = { ...chain.state, hash: B }; await bot.upgradeWatch(); // attacker uploads B
  chain.state = { ...chain.state, hash: A }; await bot.upgradeWatch(); // owner restores A
  chain.state = { ...chain.state, hash: B }; await bot.upgradeWatch(); // attacker uploads B again
  const changes = mails.filter(m => /CODE CHANGED/.test(m.title));
  assert.strictEqual(changes.length, 3, `area-reupload: expected 3 code-change emails (A->B, B->A, A->B), got ${changes.length}: ${JSON.stringify(mails.map(m => m.title))}`);
});

test('area-reupload (control): nothing changes -> no extra email', async () => {
  const { bot, mails } = makeBot();
  await bot.upgradeWatch(); await bot.upgradeWatch(); await bot.upgradeWatch();
  assert.strictEqual(mails.filter(m => /CODE CHANGED/.test(m.title)).length, 0);
});
