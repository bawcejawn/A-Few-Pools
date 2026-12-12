// AB-084 (2026-12-12): one stalled node read can't freeze the upgrade watch. Every real provider call has a deadline,
// each target's check gives up after Bot.UPGRADE_TARGET_MS, a run still busy keeps the hourly "NOT working" email
// going, and a run stuck past Bot.UPGRADE_STUCK_MS is forgotten so the next tick starts fresh.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const koilib = require('koilib');
const { Bot } = require('../src/bot');
const { timed, resilient } = require('../src/chain');

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'uw-deadline-'));
const OWNER = '1AWBxRsYQi6ymfNTe7bBx9dhAanhJvkF5a';
const okState = { announcedAt: '0', allowedFrom: '0', allowedUntil: '0', hash: 'aa', flags: 'call_contract=true transaction_application=false upload_contract=true' };
function mk(upgradeState) {
  const mails = [];
  const chain = { upgradeState, async getOwner(c, kind) { return kind === 'sharelock' ? null : OWNER; }, async upgradeEvents() { return { events: [], next: 0 }; } };
  const notifier = { canEmail: true, async send(kind, key, title) { mails.push({ key, title }); return true; }, dailyDue() { return null; } };
  const bot = new Bot({ mode: 'paper', rpc: [], producerAddress: '1DAHmrQJMAbn4FmMMrew78wPUizjVdbBrd', reserveKoin: 100, lowBalanceKoin: 150, pollMs: 3000,
    remotePause: false, vhp: { enabled: false }, loops: { enabled: false }, paper: { startKoin: 1000 }, ownPools: { contract: '17JXKTCKbhAemkUnU7414frEXBj2X6DebR', pairs: [] } },
  { chain, dataDir: tmp(), notifier, stopFile: path.join(tmp(), 'NO-STOP') });
  return { bot, mails };
}

test('a hung check: the next tick still emails "NOT working" after an hour; a run stuck 30 min is forgotten', async () => {
  let n = 0;
  const { bot, mails } = mk(() => (n++ === 0 ? new Promise(() => {}) : Promise.resolve(okState)));
  bot.upgradeOkAt = Date.now();
  bot.upgradeTick(); // hangs on the first read
  await new Promise(r => setImmediate(r));
  await bot.upgradeTick();
  assert.strictEqual(mails.length, 0, 'within the hour: quiet');
  bot.upgradeOkAt = Date.now() - 2 * 3600e3;
  await bot.upgradeTick();
  assert.deepStrictEqual(mails.map(m => m.key), ['upgrade-watch-broken']);
  // 31 minutes later the stuck run is forgotten and a fresh one runs every target
  bot.upgradeBusyAt -= 31 * 60e3;
  await bot.upgradeTick();
  assert.strictEqual(bot.upgradeBusy, false);
  assert.ok(Date.now() - bot.upgradeOkAt < 5000, 'a good check again');
  assert.ok(n >= 5, 'every target was read');
});

test('each target\'s check has a deadline: a hung target fails, the others are still checked', async () => {
  const old = Bot.UPGRADE_TARGET_MS; Bot.UPGRADE_TARGET_MS = 30;
  const keep = setInterval(() => {}, 1000); // the deadline timer is unref'd (it never holds the bot open); keep the test alive
  try {
    const seen = [];
    const { bot } = mk((c, u, kind) => { seen.push(kind || 'pool'); return seen.length === 1 ? new Promise(() => {}) : Promise.resolve(okState); });
    bot.upgradeOkAt = Date.now();
    await bot.upgradeTick();
    assert.strictEqual(bot.upgradeBusy, false, 'the run ended');
    assert.deepStrictEqual(bot.upgradeStatus.failing, ['Pool']);
    assert.ok(seen.length >= 4, 'the other contracts were checked');
  } finally { Bot.UPGRADE_TARGET_MS = old; clearInterval(keep); }
});

test('a check that ran past its deadline never saves its older view over a newer run\'s state', async () => {
  let release;
  const { bot } = mk(() => new Promise(r => { release = () => r(okState); }));
  const t = bot.upgradeTargets()[0];
  const late = bot.upgradeWatch(t, 111);
  await new Promise(r => setImmediate(r));
  bot.upgradeBusyAt = 222; // a newer run started meanwhile
  release();
  await assert.rejects(late, /ran past its deadline/);
  assert.ok(!fs.existsSync(bot.upgradeFile(t)), 'nothing saved');
  assert.ok(Bot.UPGRADE_STUCK_MS > bot.upgradeTargets().length * Bot.UPGRADE_TARGET_MS, 'the watchdog never drops a run that is still within its deadlines');
});

test('every real koilib provider call has a deadline (a timeout is a transport error that fails over)', async () => {
  const { DEADLINE, TRANSPORT } = require('../src/chain');
  assert.deepStrictEqual({ ...DEADLINE }, { callMs: 30e3, submitMs: 60e3 });
  const keep = setInterval(() => {}, 1000);
  const old = { ...DEADLINE }; DEADLINE.callMs = 20; DEADLINE.submitMs = 60;
  try {
    const p = new koilib.Provider(['http://a', 'http://b']);
    p.call = () => new Promise(() => {}); // a node that never answers
    timed(p);
    const t0 = Date.now();
    await assert.rejects(p.call('chain.read_contract', {}), /node timeout: no answer to chain\.read_contract in 0\.02 s/);
    const t1 = Date.now();
    await assert.rejects(p.call('chain.submit_transaction', {}), /chain\.submit_transaction in 0\.06 s/);
    assert.ok(Date.now() - t1 >= 50 && t1 - t0 < 50, 'sending a transaction gets the longer deadline');
    assert.ok(TRANSPORT.test('node timeout: no answer to x in 30 s'));
    // resilient() puts the deadline on and moves to the next node after it
    // node "a" trickles forever, "b" answers: the timeout moves on to "b" (koilib itself never does for a hung request)
    const asked = [];
    const q = { rpcNodes: ['a', 'b'], currentNodeId: 0, call() { const n = this.rpcNodes[this.currentNodeId]; asked.push(n); return n === 'a' ? new Promise(() => {}) : Promise.resolve('ok'); } };
    resilient(q);
    assert.strictEqual(await q.call('chain.get_head_info', {}), 'ok');
    assert.deepStrictEqual(asked, ['a', 'b']);
    assert.strictEqual(q.currentNodeId, 1);
    // a transaction send that timed out is never sent again
    const sent = [];
    const tx = { rpcNodes: ['a', 'b'], currentNodeId: 0, call(m) { sent.push(this.rpcNodes[this.currentNodeId]); return new Promise(() => {}); } };
    resilient(tx);
    await assert.rejects(tx.call('chain.submit_transaction', {}), /not sent again: it may still go through/);
    assert.deepStrictEqual(sent, ['a']);
    // makeChain's providers all get it: a real Provider is wrapped
    const r = new koilib.Provider(['http://x']); const raw = r.call; resilient(r);
    assert.notStrictEqual(r.call, raw);
  } finally { Object.assign(DEADLINE, old); clearInterval(keep); }
});
