// Audit Bot red-team (afp-rt-saboteur), A-Few-Pools 1f8ec10. Project: bot. Runs as bot/audit-bot-tests/bot.rt-sab-pause-flood-alert.test.js.
// Lead SAB-1: a pause flood holds back the upgrade alert (the agreed safeguard while the upgrade delay is OFF).
// Attack: the pause-only guardian (or a stolen owner session) calls set_paused(true) / set_token_paused(x, true) again
// and again. Pool.ts:797-803 / 819-825 accept a no-op pause and emit a new event each time, impacting [pool, owner].
// The bot turns every such event into its own urgent email (bot.js:1891-1910, key ev:<tx>:<name>), queues them in
// s.pending oldest-first and sends that queue in order every check (bot.js:1921-1937). The Worker allows 20 urgent
// emails an hour and 100 a day (workers/alerts/worker.mjs:21). So 60+ junk pause alerts sit in front of a later
// "CODE CHANGED" / "UPLOADED" alert, which waits hours (with >124 queued: days) while every hourly slot goes to junk.
// Asserts the SAFE behaviour: a code change found in a later check is emailed in that check even while older pause
// alerts are still waiting (state alerts first, or pause events collapsed into one email).
// Fixed by AB-101: no-op pauses are no email, and "ALERT:" alerts go out first. Both tests pass.
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const os = require('node:os');
const fs = require('node:fs');
const path = require('node:path');
const { Bot } = require('../src/bot.js');

const POOL = '17JXKTCKbhAemkUnU7414frEXBj2X6DebR';
const OWNER = '1AWBxRsYQi6ymfNTe7bBx9dhAanhJvkF5a';
const FLAGS = 'call_contract=true transaction_application=false upload_contract=true';

function makeBot() {
  const mails = [];
  const chain = {
    hash: 'aaaa', hist: {},
    async upgradeState() { return { announcedAt: '0', allowedFrom: '0', allowedUntil: '0', hash: this.hash, flags: FLAGS }; },
    async getOwner(c, kind) { return kind === 'sharelock' ? null : OWNER; },
    async upgradeEvents(addr, seq, urls, opts = {}) {
      const all = this.hist[addr] || [];
      if (seq == null) return { events: [], next: all.length };
      return { events: all.filter(e => e.seq >= seq && (e.contract || addr) === (opts.contract || addr)), next: all.length };
    },
  };
  // the Worker's urgent allowance, as a counter the test refills once per "hour"
  const notifier = {
    quota: 1000,
    async send(kind, key, title, body) { if (this.quota <= 0) return false; this.quota--; mails.push({ key, title, body }); return true; },
    dailyDue() { return null; },
  };
  const bot = new Bot({ mode: 'paper', rpc: [], producerAddress: '1DAHmrQJMAbn4FmMMrew78wPUizjVdbBrd', reserveKoin: 100, lowBalanceKoin: 150, pollMs: 3000, remotePause: false,
    vhp: { enabled: false }, loops: { enabled: false }, paper: { startKoin: 1000 }, ownPools: { contract: POOL, pairs: [] } },
  { chain, dataDir: fs.mkdtempSync(path.join(os.tmpdir(), 'sab1-')), notifier });
  return { bot, chain, notifier, mails };
}

test('SAB-1: a code change is emailed in the check that finds it, even behind a flood of pause alerts', async () => {
  const { bot, chain, notifier, mails } = makeBot();
  const t = bot.upgradeTargets()[0];
  await bot.upgradeWatch(t); // "watch is ON"
  // the guardian sends 60 cheap no-op pauses (each a new transaction, each a new event in the owner's history)
  chain.hist[OWNER] = [];
  for (let i = 0; i < 60; i++) chain.hist[OWNER].push({ name: 'pool.paused_event', tx: '0xp' + i, seq: i, contract: POOL, args: { paused: true } });
  notifier.quota = 20; // this hour's urgent allowance
  await bot.upgradeWatch(t).catch(() => {}); // 20 sent, 40 left waiting
  // next hour: new code is uploaded (the alert the owner must not miss)
  chain.hash = 'bbbb';
  notifier.quota = 20;
  const before = mails.length;
  await bot.upgradeWatch(t).catch(() => {});
  const sentNow = mails.slice(before).map(m => m.title);
  assert.ok(sentNow.includes('ALERT: pool contract CODE CHANGED'),
    `SAB-1: the CODE CHANGED alert waited behind ${sentNow.length} older pause alerts: ${JSON.stringify(sentNow.slice(0, 3))}...`);
});

test('AB-101: only a real change of the pause state is an email; ALERT: titles jump the queue', async () => {
  const { bot, chain, notifier, mails } = makeBot();
  const t = bot.upgradeTargets()[0];
  await bot.upgradeWatch(t);
  const ev = (i, name, args) => ({ name, tx: '0xq' + i, seq: i, contract: POOL, args });
  chain.hist[OWNER] = [ev(0, 'pool.paused_event', { paused: true }), ev(1, 'pool.paused_event', { paused: true }), ev(2, 'pool.paused_event', { paused: false }),
    ev(3, 'pool.paused_event', { paused: false }), ev(4, 'pool.token_paused_event', { token: 'T1', value: true, by: OWNER }), ev(5, 'pool.token_paused_event', { token: 'T1', value: true, by: OWNER }),
    ev(6, 'pool.token_paused_event', { token: 'T2', value: true, by: OWNER })];
  const before = mails.length;
  await bot.upgradeWatch(t);
  // AB-207 (RUN 6): the pool's own pause and resume are ONE full alert with the state it ended in, sent first; the token
  // pauses go out as ONE summary email (AB-121)
  const got = mails.slice(before);
  assert.deepStrictEqual(got.map(m => m.title), ['ALERT: pool contract resumed', 'Pool: 2 pause or settings notes']);
  assert.match(got[0].body, /switched 2 times/);
  assert.ok(got[1].body.includes('pool: a token was PAUSED'));
  for (const tok of ['`T1`', '`T2`']) assert.ok(got[1].body.includes(tok), tok);
  // the state is remembered between checks: the same pause again later is still no email
  chain.hist[OWNER].push(ev(7, 'pool.paused_event', { paused: false }), ev(8, 'pool.token_paused_event', { token: 'T1', value: false, by: OWNER }));
  const b2 = mails.length;
  await bot.upgradeWatch(t);
  assert.deepStrictEqual(mails.slice(b2).map(m => m.title), ['pool: a token was resumed']);
  // with no allowance left, a pause note and a code change wait; the code change goes out first
  notifier.quota = 0;
  chain.hist[OWNER].push(ev(9, 'pool.paused_event', { paused: true }));
  chain.hash = 'cccc';
  await bot.upgradeWatch(t).catch(() => {});
  notifier.quota = 1;
  const b3 = mails.length;
  await bot.upgradeWatch(t).catch(() => {});
  assert.deepStrictEqual(mails.slice(b3).map(m => m.title), ['ALERT: pool contract CODE CHANGED']);
});
