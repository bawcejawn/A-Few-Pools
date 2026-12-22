// A contract's code, permissions or owner can change A -> B -> A -> B with two of the changes seen in the same
// millisecond. The alert's key held only "old > new @ time", so the second one counted as already sent and no email
// went out (it also made bot.area-reupload.test.js fail now and then). The key now holds a counter too.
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
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'same-ms-'));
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

// every change in this file happens at one and the same time
const frozen = async fn => { const real = Date.now, t = real(); Date.now = () => t; try { return await fn(); } finally { Date.now = real; } };

test('same millisecond: code changed A -> B -> A -> B sends three emails', () => frozen(async () => {
  const { bot, chain, mails } = makeBot();
  await bot.upgradeWatch();
  for (const hash of [B, A, B]) { chain.state = { ...chain.state, hash }; await bot.upgradeWatch(); }
  assert.strictEqual(mails.filter(m => /CODE CHANGED/.test(m.title)).length, 3);
}));

test('same millisecond: permissions changed there, back and there again sends three emails', () => frozen(async () => {
  const { bot, chain, mails } = makeBot();
  await bot.upgradeWatch();
  for (const flags of ['call_contract=false', FLAGS, 'call_contract=false']) { chain.state = { ...chain.state, flags }; await bot.upgradeWatch(); }
  assert.strictEqual(mails.filter(m => /permissions changed/.test(m.title)).length, 3);
}));

test('same millisecond: owner changed there, back and there again sends three emails', () => frozen(async () => {
  const { bot, chain, mails } = makeBot();
  let owner = '1AAAownerAAAAAAAAAAAAAAAAAAAAAAAAA';
  chain.getOwner = async () => owner;
  await bot.upgradeWatch();
  for (const o of ['1BBBownerBBBBBBBBBBBBBBBBBBBBBBBBB', '1AAAownerAAAAAAAAAAAAAAAAAAAAAAAAA', '1BBBownerBBBBBBBBBBBBBBBBBBBBBBBBB']) { owner = o; await bot.upgradeWatch(); }
  assert.strictEqual(mails.filter(m => /OWNER CHANGED/.test(m.title)).length, 3, JSON.stringify(mails.map(m => m.title)));
}));
