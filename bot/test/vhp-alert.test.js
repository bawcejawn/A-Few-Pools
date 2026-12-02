// The live bot emails a VHP-below-burn gap from its own node data (the GitHub "every 10 minutes" alert really runs
// hours late). Carl's rule: fast, but never annoying: one email per opening, rate-limited, never from paper mode.
const test = require('node:test');
const assert = require('node:assert');
const os = require('os');
const fs = require('fs');
const path = require('path');
const { Bot } = require('../src/bot');
const { ADDR } = require('../src/chain');

const E8 = 100000000n;
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'kcbot-alert-'));
const fakeSigner = { getAddress: () => '1BotAddressxxxxxxxxxxxxxxxxxxxxxx' };
const cfg = (vhp = {}, over = {}) => ({
  mode: 'live', rpc: [], producerAddress: '1DAHmrQJMAbn4FmMMrew78wPUizjVdbBrd', reserveKoin: 100, lowBalanceKoin: 150, pollMs: 3000, remotePause: false,
  vhp: { enabled: true, minEdgePct: 1, slippagePct: 0.5, minTradeKoin: 1, sweepMinVhp: 1, ...vhp },
  loops: { enabled: false, starts: ['koin'], minProfitKoin: 0.5 }, paper: { startKoin: 1000 }, ...over,
});
// pool where VHP is `pct`% cheaper than burning (after the 0.25% pool fee)
const pool = pct => ({ a: BigInt(Math.round(300000 * (1 + pct / 100) / 0.9975)) * E8, b: 300000n * E8 });
function chain(res) {
  return {
    res, async head() { return { height: Date.now() } }, async reserves() { return { ...this.res } }, async token0() { return ADDR.VHP },
    async balance() { return 0n }, async mana() { return 0n }, async allowance() { return 0n },
    verifyResult: { ok: true, sources: 3, bad: [] }, async verify() { return this.verifyResult },
  };
}
// the real Notifier's per-key rate limit, without any network
function notifier() {
  const sent = [], state = {};
  // only the VHP edge emails are collected (a live bot with no KOIN also sends its separate top-up email)
  return { sent, async send(kind, key, title, body, everyMs = 0) {
    if (everyMs && Date.now() - (state[key] || 0) < everyMs) return false;
    state[key] = Date.now(); if (key === 'vhp-edge') sent.push({ kind, key, title, body, everyMs }); return true;
  }, dailyDue() { return null } };
}
const mk = (vhp, over, pct = 9.7) => { const n = notifier(); const c = chain(pool(pct)); return { n, c, bot: new Bot(cfg(vhp, over), { chain: c, dataDir: tmp(), notifier: n, signer: fakeSigner }) }; };

test('a 5%+ VHP gap emails once, with the best amount and a link; staying open sends nothing more', async () => {
  const { n, bot } = mk();
  await bot.vhpPlan();
  assert.strictEqual(n.sent.length, 1);
  assert.strictEqual(n.sent[0].kind, 'alert');
  assert.strictEqual(n.sent[0].key, 'vhp-edge');
  assert.match(n.sent[0].title, /VHP buy edge \+9\.\d\d% vs burning/);
  assert.match(n.sent[0].body, /Best amount: \*\*[\d.]+ KOIN\*\*/);
  assert.match(n.sent[0].body, /afewpools\.com\/vhp\.html#buy/);
  assert.strictEqual(n.sent[0].everyMs, 60 * 60e3);
  for (let i = 0; i < 20; i++) await bot.vhpPlan(); // the gap stays open for 20 more blocks
  assert.strictEqual(n.sent.length, 1, 'one email per opening');
});

test('under the level: no email; the level is a setting and 0 turns it off', async () => {
  assert.strictEqual((await (async () => { const { n, bot } = mk({}, {}, 3); await bot.vhpPlan(); return n.sent.length; })()), 0);
  const low = mk({ alertEdgePct: 2 }, {}, 3); await low.bot.vhpPlan();
  assert.strictEqual(low.n.sent.length, 1);
  const off = mk({ alertEdgePct: 0 }); await off.bot.vhpPlan();
  assert.strictEqual(off.n.sent.length, 0);
});

test('paper mode never emails', async () => {
  const n = notifier();
  const bot = new Bot(cfg({}, { mode: 'paper' }), { chain: chain(pool(9.7)), dataDir: tmp(), notifier: n });
  await bot.vhpPlan();
  assert.strictEqual(n.sent.filter(x => x.key === 'vhp-edge').length, 0);
});

test('a gap that closes and reopens emails again only after it really closed and the hour has passed', async () => {
  const { n, c, bot } = mk();
  await bot.vhpPlan();
  c.res = pool(4.5); await bot.vhpPlan();  // dips under 5% but not under 4% (80%): still the same opening
  c.res = pool(6); await bot.vhpPlan();
  assert.strictEqual(n.sent.length, 1, 'wobbling around the level is one opening');
  c.res = pool(2); await bot.vhpPlan();     // really closed
  c.res = pool(8); await bot.vhpPlan();     // reopens within the hour: rate limit holds it
  assert.strictEqual(n.sent.length, 1, 'never more than one email an hour');
  const realNow = Date.now;
  try {
    Date.now = () => realNow() + 61 * 60e3;
    c.res = pool(2); await bot.vhpPlan();
    c.res = pool(8); await bot.vhpPlan();
  } finally { Date.now = realNow; }
  assert.strictEqual(n.sent.length, 2, 'a new opening after an hour emails again');
});

test('a failing email never stops the VHP buy plan', async () => {
  const bot = new Bot(cfg(), { chain: chain(pool(9.7)), dataDir: tmp(), signer: fakeSigner,
    notifier: { async send() { throw new Error('GitHub down'); }, dailyDue() { return null } } });
  bot.wallet = async () => ({ koin: 1000n * E8, vhp: 0n, mana: 1000n * E8 });
  const plan = await bot.vhpPlan();
  assert.ok(plan && plan.amountIn > 0n);
});

test('the GitHub workflow is not made to run more often', () => {
  const yml = fs.readFileSync(path.join(__dirname, '..', '..', '.github', 'workflows', 'vhp-alert.yml'), 'utf8');
  assert.match(yml, /cron: '7,17,27,37,47,57 \* \* \* \*'/);
});
