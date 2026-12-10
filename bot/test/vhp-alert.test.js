// The live bot emails a VHP-below-burn gap from its own node data (the GitHub "every 10 minutes" alert really runs
// hours late). Carl's rule: fast, but never annoying: only when he has something to do (the bot can't fill the buy),
// one email per opening, at most one an hour (also across restarts), never two emails for one gap, never in paper mode.
const test = require('node:test');
const assert = require('node:assert');
const os = require('os');
const fs = require('fs');
const path = require('path');
const { Bot } = require('../src/bot');
const { ADDR } = require('../src/chain');
const { Notifier } = require('../src/notify');

const E8 = 100000000n;
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'kcbot-alert-'));
const fakeSigner = { getAddress: () => '1BotAddressxxxxxxxxxxxxxxxxxxxxxx' };
const cfg = (vhp = {}, over = {}) => ({
  mode: 'live', rpc: [], producerAddress: '1DAHmrQJMAbn4FmMMrew78wPUizjVdbBrd', reserveKoin: 100, lowBalanceKoin: 150, pollMs: 3000, remotePause: false,
  vhp: { enabled: true, minEdgePct: 1, slippagePct: 0.5, minTradeKoin: 1, sweepMinVhp: 1, ...vhp },
  loops: { enabled: false, starts: ['koin'], minProfitKoin: 0.5 }, paper: { startKoin: 1000 }, ...over,
});
// pool where VHP is `pct`% cheaper than burning (after the 0.25% pool fee); 300k KOIN deep, so the best buy is thousands
const pool = pct => ({ a: BigInt(Math.round(300000 * (1 + pct / 100) / 0.9975)) * E8, b: 300000n * E8 });
function chain(res, koin = 500n) {
  return {
    res, koin, async head() { return { height: Date.now() } }, async reserves() { return { ...this.res } }, async token0() { return ADDR.VHP },
    async balance(t) { return t === 'koin' ? this.koin * E8 : 0n }, async mana() { return this.koin * E8 }, async allowance() { return 0n },
    verifyResult: { ok: true, sources: 3, bad: [] }, async verify() { return this.verifyResult },
  };
}
// the REAL notifier (its per-key limit and its state file), with GitHub replaced by a counter
function realNotifier(dir) {
  const n = new Notifier({ github: { token: 'test-token' } }, () => {}, dir);
  n.calls = [];
  // key = the bot's local key (rate limit); publicKey = what the public status repo sees
  let local = '';
  const send = n.send.bind(n);
  n.send = (kind, key, ...rest) => { local = key; return send(kind, key, ...rest); };
  n.fetch = async (url, o) => { const b = JSON.parse(o.body); n.calls.push({ type: b.event_type, ...b.client_payload, publicKey: b.client_payload.key, key: local }); return { ok: true }; };
  return n;
}
function mk(vhp, over, pct = 9.7, koin = 500n, dir = tmp()) {
  const n = realNotifier(dir); const c = chain(pool(pct), koin);
  const bot = new Bot(cfg(vhp, over), { chain: c, dataDir: dir, notifier: n, signer: fakeSigner });
  return { n, c, bot, dir, edge: () => n.calls.filter(x => x.key === 'vhp-edge'), all: () => n.calls.filter(x => x.type === 'bot-alert') };
}
const settle = () => new Promise(r => setImmediate(r));

test('a 5%+ gap the bot can\'t fill: ONE email with the top-up numbers (no separate top-up email), then quiet while open', async () => {
  const t = mk();
  await t.bot.vhpPlan(); await settle();
  assert.strictEqual(t.edge().length, 1);
  assert.strictEqual(t.all().length, 1, 'the top-up email is not sent as well');
  // the public issue is neutral (audit AB-081); the numbers and the link are in the bot window
  assert.strictEqual(t.edge()[0].title, Bot.PUBLIC_NOTE_TITLE);
  assert.ok(!/\d|KOIN|VHP/.test(t.edge()[0].title + t.edge()[0].body), 'no numbers, KOIN or VHP in the public note');
  const log = fs.readFileSync(path.join(t.dir, 'bot.log'), 'utf8');
  assert.match(log, /VHP edge alert: .*bot short by [\d.]+ KOIN/);
  assert.match(log, /afewpools\.com\/vhp\.html#buy/);
  for (let i = 0; i < 20; i++) await t.bot.vhpPlan(); // the gap stays open for 20 more blocks
  await settle();
  assert.strictEqual(t.all().length, 1, 'one email per opening, and no top-up emails while it is open');
});

test('the bot can fill the buy itself: no email at all (nothing for Carl to do)', async () => {
  const t = mk({}, {}, 9.7, 100000n);
  const plan = await t.bot.vhpPlan(); await settle();
  assert.ok(plan.amountIn > 0n);
  assert.strictEqual(t.all().length, 0);
});

test('under the level only the old top-up email can come; the level is a setting and 0 turns the new email off', async () => {
  const under = mk({}, {}, 3); await under.bot.vhpPlan(); await settle();
  assert.strictEqual(under.edge().length, 0);
  assert.strictEqual(under.all().filter(x => x.key === 'shortfall').length, 1, 'a 3% gap the bot is short for: the old top-up email, as before');
  const low = mk({ alertEdgePct: 2 }, {}, 3); await low.bot.vhpPlan(); await settle();
  assert.strictEqual(low.edge().length, 1);
  assert.strictEqual(low.all().length, 1);
  const off = mk({ alertEdgePct: 0 }); await off.bot.vhpPlan(); await settle();
  assert.strictEqual(off.edge().length, 0);
  assert.strictEqual(off.all().filter(x => x.key === 'shortfall').length, 1, 'off: back to the old top-up email');
});

test('paper mode never emails', async () => {
  const dir = tmp(); const n = realNotifier(dir);
  const bot = new Bot(cfg({}, { mode: 'paper', paper: { startKoin: 500 } }), { chain: chain(pool(9.7)), dataDir: dir, notifier: n });
  await bot.vhpPlan(); await settle();
  assert.strictEqual(n.calls.length, 0);
});

test('wobbling around the level is one opening; a real reopening emails again only after the hour', async () => {
  const t = mk();
  await t.bot.vhpPlan();
  t.c.res = pool(4.5); await t.bot.vhpPlan();  // under 5% but over 4% (80%): same opening
  t.c.res = pool(6); await t.bot.vhpPlan();
  await settle();
  assert.strictEqual(t.edge().length, 1);
  t.c.res = pool(2); await t.bot.vhpPlan();     // really closed
  t.c.res = pool(15); await t.bot.vhpPlan();    // reopens bigger within the hour: held by the hour limit
  await settle();
  assert.strictEqual(t.all().length, 1, 'never more than one email an hour, and no top-up email instead');
  const realNow = Date.now;
  try {
    Date.now = () => realNow() + 61 * 60e3;     // still open an hour later: now it emails (the latch was not set while held)
    await t.bot.vhpPlan(); await settle();
  } finally { Date.now = realNow; }
  assert.strictEqual(t.edge().length, 2);
  assert.strictEqual(t.edge()[1].title, Bot.PUBLIC_NOTE_TITLE);
});

test('a restart inside the hour does not email the same gap again', async () => {
  const dir = tmp();
  const a = mk({}, {}, 9.7, 500n, dir); await a.bot.vhpPlan(); await settle();
  assert.strictEqual(a.edge().length, 1);
  const b = mk({}, {}, 9.7, 500n, dir); await b.bot.vhpPlan(); await settle(); // a new bot process, same data folder
  assert.strictEqual(b.all().length, 0);
});

test('a failing email never stops the VHP buy plan', async () => {
  const bot = new Bot(cfg(), { chain: chain(pool(9.7)), dataDir: tmp(), signer: fakeSigner,
    notifier: { async send() { throw new Error('GitHub down'); }, dailyDue() { return null } } });
  const plan = await bot.vhpPlan();
  assert.ok(plan && plan.amountIn > 0n);
});

test('the GitHub workflows are not made to run more often or on new triggers', () => {
  const dir = path.join(__dirname, '..', '..', '.github', 'workflows');
  const yml = fs.readFileSync(path.join(dir, 'vhp-alert.yml'), 'utf8');
  assert.match(yml, /cron: '7,17,27,37,47,57 \* \* \* \*'/);
  assert.ok(!/^\s*(push|pull_request|workflow_run|repository_dispatch):/m.test(yml), 'vhp-alert.yml only runs on its schedule or by hand');
});

test('no edge email for a tiny shortfall, and none right after a top-up email for the same widening gap', async () => {
  // bot short by only a little: under vhp.alertExtraVhp (10 VHP) of extra, so no email
  const t = mk({ alertExtraVhp: 1e9 }); await t.bot.vhpPlan(); await settle();
  assert.strictEqual(t.all().length, 0);
  // 3% gap: top-up email; it widens to 9.7% minutes later: no second email inside the hour
  const w = mk({}, {}, 3); await w.bot.vhpPlan(); await settle();
  assert.deepStrictEqual(w.all().map(x => x.key), ['shortfall']);
  w.c.res = pool(9.7); await w.bot.vhpPlan(); await settle();
  assert.deepStrictEqual(w.all().map(x => x.key), ['shortfall']);
});

test('the bot window says plainly when the bot has nothing to spend (the public note does not)', async () => {
  const t = mk({}, {}, 9.7, 100n); await t.bot.vhpPlan(); await settle(); // 100 KOIN = only the reserve
  assert.strictEqual(t.edge()[0].body, Bot.publicNoteBody());
  assert.match(fs.readFileSync(path.join(t.dir, 'bot.log'), 'utf8'), /no KOIN to spend on it right now/);
});

// Alert emails become comments on a PUBLIC GitHub issue (A-Few-Pools-status). Carl 2026-12-04: never publish the
// bot's trade levels or the best gaps it sees. Regression for the Dec 1-4 emails that showed "edge +13.61%",
// "alert level 5%", "alert below 10000, refill to 30000" and loop paths/profits.
const leaks = (x, extra = []) => {
  const text = x.title + '\n' + x.body;
  for (const re of [/%/, /edge/i, /alert level \d|alert below \d|refill to \d/i, /below burn/i, /more VHP/i, /best (buy|size)/i, ...extra]) {
    assert.ok(!re.test(text), `public alert must not match ${re}: ${text}`);
  }
};
test('public VHP alerts carry no gap %, alert level, buy size or extra VHP', async () => {
  const big = mk({ alertEdgePct: 4 }, {}, 9.7); await big.bot.vhpPlan(); await settle();     // the big-gap email
  const small = mk({}, {}, 3); await small.bot.vhpPlan(); await settle();                   // the top-up email
  const sent = [...big.all(), ...small.all()];
  assert.deepStrictEqual(sent.map(x => x.key), ['vhp-edge', 'shortfall']);
  for (const x of sent) leaks(x, [/\b9\.\d/, /level/i, /\d/, /KOIN|VHP/]);
  assert.strictEqual(sent[0].title, sent[1].title, 'same title: the issue does not show which level was passed');
  assert.strictEqual(sent[0].body, sent[1].body, 'same body: nor how short the bot is (audit AB-081)');
});
test('public loop and low-balance alerts carry no path, profit, size, alert or refill level', async () => {
  const sent = [];
  const n = { async send(kind, key, title, body) { sent.push({ kind, key, title, body }); return true }, dailyDue() { return null } };
  const bot = new Bot(cfg({}, { loops: { enabled: true, starts: ['koin'], minProfitKoin: 0.5, alertExtraKoin: 10 }, lowBalanceKoin: 10000, refillToKoin: 30000 }),
    { chain: chain(pool(0), 1464n), dataDir: tmp(), notifier: n, signer: fakeSigner });
  bot.reportMissedLoop({ more: 250n * E8, need: 900n * E8, size: 1000n * E8, profit: 260n * E8, path: ['koin', '1Tf1QKv3gVYLjq34yURSHw5ErTYbFjqTG', 'koin'] });
  bot.lowWarned = 0; await bot.lowBalanceCheck(); await settle();
  assert.deepStrictEqual(sent.map(x => x.key), ['loop-shortfall', 'low']);
  for (const x of sent) leaks(x, [/1Tf1QK/, /\d/, /KOIN/, />/]);
  // one neutral note for both: watchers can't tell a missed loop from a low balance, or how much is missing (audit AB-081)
  assert.ok(sent.every(x => x.title === Bot.PUBLIC_NOTE_TITLE && x.body === Bot.publicNoteBody()));
});

test('low mana: one neutral note, the same public key as every money note, numbers only in the bot window (audit AB-081)', async () => {
  const dir = tmp();
  const n = realNotifier(dir);
  const bot = new Bot(cfg({}, { lowBalanceKoin: 10, lowManaKoin: 1e9 }), { chain: chain(pool(0), 1464n), dataDir: dir, notifier: n, signer: fakeSigner });
  bot.manaWarned = 0; bot.lowWarned = 0;
  await bot.lowBalanceCheck(); await settle();
  const notes = n.calls.filter(x => x.type === 'bot-alert');
  assert.ok(notes.length >= 1, 'a note was sent');
  for (const x of notes) {
    assert.strictEqual(x.title, Bot.PUBLIC_NOTE_TITLE);
    assert.strictEqual(x.body, Bot.publicNoteBody());
    assert.strictEqual(x.publicKey, 'note', 'the status repo cannot tell which money event it was');
  }
  assert.ok(notes.some(x => x.key === 'mana'));
  assert.match(fs.readFileSync(path.join(dir, 'bot.log'), 'utf8'), /LOW MANA: [\d.]+ of [\d.]+ KOIN/);
});
