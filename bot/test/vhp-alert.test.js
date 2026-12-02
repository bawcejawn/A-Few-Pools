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
  n.fetch = async (url, o) => { const b = JSON.parse(o.body); n.calls.push({ type: b.event_type, ...b.client_payload }); return { ok: true }; };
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
  assert.match(t.edge()[0].title, /VHP 9\.\d% below burn: bot needs [\d,]+ more KOIN/);
  assert.match(t.edge()[0].body, /Topping up \*\*[\d.]+ KOIN\*\*/);
  assert.match(t.edge()[0].body, /afewpools\.com\/vhp\.html#buy/);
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
  assert.match(t.edge()[1].title, /VHP 15\.\d% below burn/);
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

test('the email says plainly when the bot has nothing to spend', async () => {
  const t = mk({}, {}, 9.7, 100n); await t.bot.vhpPlan(); await settle(); // 100 KOIN = only the reserve
  assert.match(t.edge()[0].body, /no KOIN to spend on it right now/);
});
