// AB-067: the upgrade alert (the agreed safeguard while the 48h delay is off) reads the owner's history too, can't be
// switched off, always watches the live pool, Baskets, Roadmap votes and the liquidity lock, stamps its email limit only
// after a real send, says in the heartbeat whether it works, and a live bot refuses to start with no way to email.
const test = require('node:test');
const assert = require('node:assert');
const os = require('os');
const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');
const { Bot } = require('../src/bot');
const { Notifier } = require('../src/notify');

const POOL = '17JXKTCKbhAemkUnU7414frEXBj2X6DebR';
const OWNER = '1AWBxRsYQi6ymfNTe7bBx9dhAanhJvkF5a';
const HASH = 'cbe97467aa', FLAGS = 'call_contract=true transaction_application=false upload_contract=true';
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'ab067-'));

function makeBot({ notifier, cfg = {} } = {}) {
  const mails = [];
  const chain = {
    hist: {}, owners: {}, asked: [],
    async upgradeState(c, u, kind) { return { announcedAt: '0', allowedFrom: '0', allowedUntil: '0', hash: HASH, flags: FLAGS }; },
    async getOwner(c, kind) { return kind === 'sharelock' ? null : this.owners[c] || OWNER; },
    async upgradeEvents(addr, seq, urls, opts = {}) {
      this.asked.push([addr, opts.contract || addr]);
      const list = (this.hist[addr] || []).filter(e => (e.contract || addr) === (opts.contract || addr));
      if (seq == null) return { events: [], next: (this.hist[addr] || []).length };
      return { events: list.filter(e => e.seq >= seq), next: (this.hist[addr] || []).length };
    },
  };
  const n = notifier || { token: 't', async send(kind, key, title, body, every) { mails.push({ kind, key, title, body, every }); return true; }, dailyDue() { return null; } };
  const bot = new Bot({ mode: 'paper', rpc: [], producerAddress: '1DAHmrQJMAbn4FmMMrew78wPUizjVdbBrd', reserveKoin: 100, lowBalanceKoin: 150, pollMs: 3000, remotePause: false,
    vhp: { enabled: false }, loops: { enabled: false }, paper: { startKoin: 1000 }, ownPools: { contract: POOL, pairs: [] }, ...cfg }, { chain, dataDir: tmp(), notifier: n });
  return { bot, chain, mails };
}

test('an upload listed only in the OWNER\'s history alerts (the pool\'s own history shows nothing)', async () => {
  const { bot, chain, mails } = makeBot();
  const t = bot.upgradeTargets()[0];
  await bot.upgradeWatch(t);
  chain.hist[OWNER] = [{ name: 'upload_contract', tx: '0xT1', seq: 0, contract: POOL, args: {} }, { name: 'upload_contract', tx: '0xT3', seq: 1, contract: POOL, args: {} }];
  await bot.upgradeWatch(t); await bot.upgradeWatch(t);
  assert.deepStrictEqual(mails.slice(1).map(m => m.title), ['ALERT: new code UPLOADED to the pool contract', 'ALERT: new code UPLOADED to the pool contract']);
  assert.ok(chain.asked.some(([a, c]) => a === OWNER && c === POOL), 'the owner history is read for uploads to the pool');
});

test('an owner handover is an alert, and the OLD owner\'s history is read up to now in the same check (RB handover path)', async () => {
  const { bot, chain, mails } = makeBot();
  const t = bot.upgradeTargets()[0];
  const NEW = '1FkSxrCK6D3ELi2taw8QLgxPMBUnnoxfgy';
  chain.hist[OWNER] = [{ name: 'noise', tx: '0x0', seq: 0, contract: '1Else', args: {} }];
  await bot.upgradeWatch(t);
  // between two checks: the old owner proposes, the new one accepts (event names the old owner), uploads, re-uploads
  chain.hist[OWNER].push({ name: 'pool.owner_event', tx: '0xacc', seq: 1, contract: POOL, args: { owner: NEW } });
  chain.owners[POOL] = NEW;
  chain.hist[NEW] = [{ name: 'upload_contract', tx: '0xold', seq: 0, contract: POOL, args: {} }];
  await bot.upgradeWatch(t);
  const titles = mails.slice(1).map(m => m.title);
  assert.ok(titles.includes('ALERT: pool contract OWNER CHANGED'), JSON.stringify(titles));
  assert.ok(titles.includes('ALERT: pool contract owner handover'), 'the handover event in the old owner\'s history');
  assert.match(mails.find(m => /OWNER CHANGED/.test(m.title)).body, new RegExp(NEW));
  // from now on the new owner's history is read forward
  chain.hist[NEW].push({ name: 'upload_contract', tx: '0xnew', seq: 1, contract: POOL, args: {} });
  await bot.upgradeWatch(t);
  assert.strictEqual(mails.filter(m => /UPLOADED/.test(m.title)).length, 1);
  await bot.upgradeWatch(t);
  assert.strictEqual(mails.filter(m => /OWNER CHANGED/.test(m.title)).length, 1, 'one handover, one email');
});

test('an owner whose history has no answer counts as a failed check', async () => {
  const { bot, chain } = makeBot();
  const ue = chain.upgradeEvents.bind(chain);
  chain.upgradeEvents = async (addr, seq, urls, opts = {}) => (addr === OWNER ? { events: [], next: null } : ue(addr, seq, urls, opts));
  await assert.rejects(bot.upgradeWatch(bot.upgradeTargets()[0]), /owner's history/);
});

test('a Baskets or Votes settings event that proposes a new owner alerts, and so does an ordinary settings change (AB-207)', async () => {
  const { bot, chain, mails } = makeBot();
  const b = bot.upgradeTargets().find(t => t.kind === 'baskets');
  await bot.upgradeWatch(b);
  chain.hist[OWNER] = [{ name: 'baskets.settings_event', tx: '0xprice', seq: 0, contract: b.contract, args: { owner: OWNER } },
    { name: 'baskets.settings_event', tx: '0xprop', seq: 1, contract: b.contract, args: { owner: OWNER, pending_owner: '1FkSxrCK6D3ELi2taw8QLgxPMBUnnoxfgy' } }];
  await bot.upgradeWatch(b);
  assert.deepStrictEqual(mails.slice(1).map(m => m.title).sort(), ['ALERT: Baskets contract owner handover', 'ALERT: Baskets settings changed']);
});

test('the same upload seen in the contract\'s and the owner\'s history is one email', async () => {
  const { bot, chain, mails } = makeBot();
  const t = bot.upgradeTargets()[0];
  await bot.upgradeWatch(t);
  chain.hist[POOL] = [{ name: 'upload_contract', tx: '0xT', seq: 0, args: {} }];
  chain.hist[OWNER] = [{ name: 'upload_contract', tx: '0xT', seq: 0, contract: POOL, args: {} }];
  await bot.upgradeWatch(t);
  assert.strictEqual(mails.filter(m => /UPLOADED/.test(m.title)).length, 1);
});

test('the owner can\'t be read: the check fails (counted, never "no owner")', async () => {
  const { bot, chain } = makeBot();
  chain.getOwner = async () => { throw new Error('could not read the pool contract\'s owner'); };
  await assert.rejects(bot.upgradeWatch(bot.upgradeTargets()[0]), /owner/);
});

test('a config naming another pool still watches the live pool too', () => {
  const { bot } = makeBot({ cfg: { ownPools: { contract: '1OtherPoo1xxxxxxxxxxxxxxxxxxxxxxxx', pairs: [] } } });
  const t = bot.upgradeTargets();
  assert.deepStrictEqual(t.map(x => [x.kind, x.contract]), [['pool', '1OtherPoo1xxxxxxxxxxxxxxxxxxxxxxxx'], ['pool', POOL],
    ['baskets', '175Wqv9SybhhC4j27wRYqFGRHmQ3k153Ch'], ['votes', '13MaPxYJYkmbjthL9X9JCmXfjS5Gi1yr24'], ['sharelock', '14iGTHgHY9eoHBbwzABs64yuBw1aAAJD4U']]);
  assert.notStrictEqual(bot.upgradeFile(t[0]), bot.upgradeFile(t[1]), 'each pool keeps its own watch file');
  assert.strictEqual(new Set(t.map(x => bot.upgradeFile(x))).size, t.length);
});

test('the watched Votes and liquidity lock are the site\'s own (js/pools-config.js); the bot\'s Votes ABI is the build', () => {
  const cfg = fs.readFileSync(path.join(__dirname, '..', '..', 'js', 'pools-config.js'), 'utf8');
  const b = Object.create(Bot.prototype); b.cfg = {};
  const byKind = Object.fromEntries(b.upgradeTargets().map(t => [t.kind, t.contract]));
  assert.match(cfg, new RegExp(`votes: '${byKind.votes}'`));
  assert.match(cfg, new RegExp(`shareLock: '${byKind.sharelock}'`));
  assert.strictEqual(fs.readFileSync(path.join(__dirname, '..', 'src', 'votes-abi.json'), 'utf8'),
    fs.readFileSync(path.join(__dirname, '..', '..', 'contracts', 'votes', 'build', 'votes-abi.json'), 'utf8'));
});

test('a Roadmap votes announcement and window close are emailed; the liquidity lock is never read for an owner', async () => {
  const { bot, chain, mails } = makeBot();
  const [v, sl] = bot.upgradeTargets().filter(t => t.kind === 'votes' || t.kind === 'sharelock');
  await bot.upgradeWatch(v); await bot.upgradeWatch(sl);
  chain.hist[OWNER] = [{ name: 'votes.upgrade_event', tx: '0xva', seq: 0, contract: v.contract, args: { announced_at: '1764720000000', allowed_until: '1764806400000' } },
    { name: 'votes.upgrade_event', tx: '0xvc', seq: 1, contract: v.contract, args: { announced_at: '0', allowed_until: '0' } }];
  await bot.upgradeWatch(v);
  assert.deepStrictEqual(mails.slice(2).map(m => m.title), ['ALERT: Roadmap votes upgrade ANNOUNCED (on chain)', 'Roadmap votes upgrade window closed (on chain)']);
  assert.ok(!chain.asked.some(([a, c]) => c === sl.contract && a !== sl.contract), 'no owner history for the sealed lock');
});

test('chain.upgradeEvents with opts.contract reads the OWNER\'s history for uploads to and events of the contract only', async () => {
  const { makeChain } = require('../src/chain');
  const chain = makeChain(['http://127.0.0.1:1']);
  const VOTES = '13MaPxYJYkmbjthL9X9JCmXfjS5Gi1yr24';
  const vals = [
    { seq_num: '5', trx: { transaction: { id: '0xup', operations: [{ upload_contract: { contract_id: POOL } }] }, receipt: { events: [] } } },
    { seq_num: '6', trx: { transaction: { id: '0xmine', operations: [{ upload_contract: { contract_id: OWNER } }] }, receipt: { events: [] } } },
    { seq_num: '7', trx: { transaction: { id: '0xv', operations: [] }, receipt: { events: [{ source: VOTES, name: 'votes.upgrade_event', data: 'CAEQAg==' }] } } },
  ];
  const asked = [];
  chain._uhist = { async call(m, p) { asked.push(p.address); return { values: vals.filter(v => +v.seq_num >= +p.seq_num) }; } };
  const r = await chain.upgradeEvents(OWNER, 0, undefined, { contract: POOL });
  assert.deepStrictEqual(r.events.map(e => [e.name, e.tx]), [['upload_contract', '0xup']]);
  assert.deepStrictEqual(asked, [OWNER]);
  const v = await chain.upgradeEvents(OWNER, 0, undefined, { contract: VOTES });
  assert.deepStrictEqual(v.events.map(e => [e.name, e.tx, e.args.announced_at, e.args.allowed_until]), [['votes.upgrade_event', '0xv', '1', '2']]);
});

test('the email limit starts only after a real send; a failed send waits only a short while, never the full limit', async () => {
  const n = new Notifier({ alerts: { url: 'https://afp-alerts.example.workers.dev/send', secret: 's'.repeat(43) } }, () => {}, tmp());
  const calls = [];
  n.fetch = async () => { calls.push(1); throw new Error('network down'); };
  await assert.rejects(n.send('alert', 'k', 'NOT working', 'b', 6 * 3600e3));
  assert.strictEqual(await n.send('alert', 'k', 'NOT working', 'b', 6 * 3600e3), false, 'a fast loop does not retry at once');
  assert.strictEqual(calls.length, 1);
  n.state['f:k'] -= Notifier.RETRY_MS; // 15 minutes later
  n.fetch = async () => { calls.push(1); return { ok: false, status: 502 }; };
  assert.strictEqual(await n.send('alert', 'k', 'NOT working', 'b', 6 * 3600e3), false);
  n.state['f:k'] -= Notifier.RETRY_MS;
  n.fetch = async () => { calls.push(1); return { ok: true }; };
  assert.strictEqual(await n.send('alert', 'k', 'NOT working', 'b', 6 * 3600e3), true, 'sent well before 6 hours');
  assert.strictEqual(await n.send('alert', 'k', 'NOT working', 'b', 6 * 3600e3), false, 'now rate-limited');
  assert.strictEqual(calls.length, 3);
  // unlimited emails (the upgrade alerts) are tried every time
  n.fetch = async () => { calls.push(1); return { ok: false, status: 502 }; };
  await n.send('alert', 'u', 'ALERT', 'b', 0); await n.send('alert', 'u', 'ALERT', 'b', 0);
  assert.strictEqual(calls.length, 5);
});

test('no email route (no alerts worker in config.json): nothing is sent, the limit is not stamped, and the log line is kept to once an hour', async () => {
  const logs = [];
  const n = new Notifier({}, m => logs.push(m), tmp());
  n.fetch = async () => { throw new Error('no network in tests'); };
  assert.strictEqual(await n.send('alert', 'k', 'ALERT', 'b', 6 * 3600e3), false);
  assert.strictEqual(await n.send('alert', 'k', 'ALERT', 'b', 6 * 3600e3), false);
  assert.strictEqual(logs.length, 1);
  assert.ok(!n.state['k:k'], 'never stamped as sent');
});

test('the timed check logs a loud warning when the bot can\'t email, and the heartbeat says whether the watch works', async () => {
  const dir = tmp();
  const n = new Notifier({}, () => {}, dir);
  n.fetch = async () => { throw new Error('no network in tests'); };
  const { bot } = makeBot({ notifier: n });
  bot.upgradeOkAt = Date.now();
  await bot.upgradeTick();
  const log = fs.readFileSync(path.join(bot.dataDir, 'bot.log'), 'utf8');
  assert.match(log, /no email route in config\.json: upgrade ALERTS CANNOT BE EMAILED/);
  bot.chain.head = async () => null; bot.wallet = async () => null;
  await bot.heartbeat();
  const u = bot.lastStatus.upgradeWatch;
  assert.strictEqual(u.emails, false);
  assert.deepStrictEqual(u.watching, ['Pool', 'Baskets', 'Roadmap votes', 'Liquidity lock']);
  assert.ok(u.failing.length > 0, 'unsent alerts count as failing');
  assert.ok(!/node|http|error/i.test(JSON.stringify(u)), 'names and times only');
});

test('a live bot with no email route refuses to start (it could not email an upgrade alert)', () => {
  const dir = tmp(), cfgFile = path.join(dir, 'config.json');
  fs.writeFileSync(cfgFile, JSON.stringify({ mode: 'live', producerAddress: '1DAHmrQJMAbn4FmMMrew78wPUizjVdbBrd', rpc: ['http://127.0.0.1:1'], github: {} }));
  const env = { ...process.env }; delete env.GITHUB_TOKEN; delete env.GH_TOKEN;
  const r = spawnSync(process.execPath, [path.join(__dirname, '..', 'src', 'index.js'), '--config', cfgFile], { env, encoding: 'utf8', timeout: 20000 });
  assert.strictEqual(r.status, 1);
  assert.match(r.stderr, /No email route in config\.json .*Refusing to run live/);
});

test('pool v5 (AB-065): a Share lock change is an alert (the owner can name it without the upgrade delay)', async () => {
  const { bot, chain, mails } = makeBot();
  const t = bot.upgradeTargets()[0];
  await bot.upgradeWatch(t);
  const LOCK = '1FkSxrCK6D3ELi2taw8QLgxPMBUnnoxfgy';
  chain.hist[OWNER] = [{ name: 'pool.share_lock_event', tx: '0xsl', seq: 0, contract: POOL, args: { value: LOCK } }];
  await bot.upgradeWatch(t);
  const m = mails.slice(1).find(x => x.title === 'ALERT: pool Share lock contract changed');
  assert.ok(m, JSON.stringify(mails.map(x => x.title)));
  assert.match(m.body, new RegExp(LOCK));
  chain.hist[OWNER].push({ name: 'pool.share_lock_event', tx: '0xsl2', seq: 1, contract: POOL, args: {} });
  await bot.upgradeWatch(t);
  assert.ok(mails.some(x => /none \(switched off\)/.test(x.body)));
});

test('pool v5 (AB-115): an announced Share lock change (delay on) is an alert, and a dropped one is reported', async () => {
  const { bot, chain, mails } = makeBot();
  const t = bot.upgradeTargets()[0];
  await bot.upgradeWatch(t);
  const LOCK = '1FkSxrCK6D3ELi2taw8QLgxPMBUnnoxfgy';
  chain.hist[OWNER] = [{ name: 'pool.share_lock_announce_event', tx: '0xsa', seq: 0, contract: POOL, args: { value: LOCK, allowed_from: String(Date.UTC(2026, 11, 20)) } }];
  await bot.upgradeWatch(t);
  const m = mails.slice(1).find(x => x.title === 'ALERT: pool Share lock change announced');
  assert.ok(m, JSON.stringify(mails.map(x => x.title)));
  assert.match(m.body, new RegExp(LOCK));
  assert.match(m.body, /2026-12-20T00:00:00/);
  chain.hist[OWNER].push({ name: 'pool.share_lock_announce_event', tx: '0xsa2', seq: 1, contract: POOL, args: {} });
  await bot.upgradeWatch(t);
  assert.ok(mails.some(x => x.title === 'pool waiting Share lock change dropped'), JSON.stringify(mails.map(x => x.title)));
});

test('a Share lock event whose arguments cannot be read is an ALERT, never the calm "dropped" or "switched off" email', async () => {
  const { bot, chain, mails } = makeBot();
  const t = bot.upgradeTargets()[0];
  await bot.upgradeWatch(t);
  chain.hist[OWNER] = [
    { name: 'pool.share_lock_announce_event', tx: '0xbad1', seq: 0, contract: POOL, args: { decodeFailed: true } },
    { name: 'pool.share_lock_event', tx: '0xbad2', seq: 1, contract: POOL, args: { decodeFailed: true } }];
  await bot.upgradeWatch(t);
  const bad = mails.filter(x => x.title === 'ALERT: pool Share lock changed (could not read the new value)');
  assert.strictEqual(bad.length, 2, JSON.stringify(mails.map(x => x.title)));
  assert.ok(!mails.some(x => /dropped|switched off/.test(x.title + x.body)));
});

test('pool v5 (AB-211): a fee wallet change that waits is an ALERT, an unreadable one too; a dropped one is a quiet note', async () => {
  const { bot, chain, mails } = makeBot();
  const t = bot.upgradeTargets()[0];
  await bot.upgradeWatch(t);
  const W = '1FkSxrCK6D3ELi2taw8QLgxPMBUnnoxfgy';
  chain.hist[OWNER] = [{ name: 'pool.fee_settings_announce_event', tx: '0xfa', seq: 0, contract: POOL, args: { fee_to: W, collector: W, allowed_from: String(Date.UTC(2026, 11, 23)) } }];
  await bot.upgradeWatch(t);
  const m = mails.slice(1).find(x => x.title === 'ALERT: pool fee wallet change announced');
  assert.ok(m, JSON.stringify(mails.map(x => x.title)));
  assert.match(m.body, new RegExp(W)); assert.match(m.body, /2026-12-23T00:00:00/);
  let n = mails.length;
  chain.hist[OWNER].push({ name: 'pool.fee_settings_announce_event', tx: '0xfb', seq: 1, contract: POOL, args: { decodeFailed: true } });
  await bot.upgradeWatch(t);
  assert.ok(mails.slice(n).some(x => x.title === 'ALERT: pool fee wallet change announced' && /could not read/.test(x.body)));
  n = mails.length;
  chain.hist[OWNER].push({ name: 'pool.fee_settings_announce_event', tx: '0xfc', seq: 2, contract: POOL, args: {} });
  await bot.upgradeWatch(t);
  assert.ok(mails.slice(n).some(x => /waiting fee wallet change dropped/.test(x.title + x.body)) && !mails.slice(n).some(x => /ALERT/.test(x.title)), JSON.stringify(mails.slice(n)));
});

test('the chain reader marks an event it cannot decode (decodeFailed) instead of passing empty arguments', () => {
  const src = fs.readFileSync(path.join(__dirname, '..', 'src', 'chain.js'), 'utf8');
  assert.match(src, /catch \(err\) \{ args = \{ decodeFailed: true \}; \}/);
});

test('the chain reader passes pool.share_lock_event through to the watch', () => {
  const src = fs.readFileSync(path.join(__dirname, '..', 'src', 'chain.js'), 'utf8');
  assert.match(src, /pool\\.\(upgrade_event\|upgrade_delay_event\|owner_event\|share_lock_event\|share_lock_announce_event\|guardian_event\|limits_event\|paused_event\|token_paused_event\|fee_settings_event\|fee_settings_announce_event\|pool_fees_event\)/);
});

test('pool v5 safety switches: guardian, limits, pause and token pause changes each send an email (alerts only)', async () => {
  const { bot, chain, mails } = makeBot();
  const t = bot.upgradeTargets()[0];
  await bot.upgradeWatch(t);
  const G = '19dG7aZ6oTVCmTPrLWAd3tbKeyG4jk1bAC', TOK = '12VoHz41a4HtfiyhTWbg9RXqGMRbYk6pXh';
  chain.hist[OWNER] = [
    { name: 'pool.guardian_event', tx: '0xg', seq: 0, contract: POOL, args: { value: G } },
    { name: 'pool.limits_event', tx: '0xl', seq: 1, contract: POOL, args: { outflow_bps: 2500, price_bps: 0, window_s: '0' } },
    { name: 'pool.paused_event', tx: '0xp', seq: 2, contract: POOL, args: { paused: true } },
    { name: 'pool.token_paused_event', tx: '0xt', seq: 3, contract: POOL, args: { token: TOK, value: true, by: G } },
  ];
  await bot.upgradeWatch(t);
  const titles = mails.map(x => x.title);
  const g = mails.find(x => x.title === 'ALERT: pool guardian changed');
  assert.ok(g, JSON.stringify(titles)); assert.match(g.body, new RegExp(G));
  // AB-207: the pause of the whole pool contract is an alert of its own
  assert.ok(mails.some(x => x.title === 'ALERT: pool contract PAUSED'), JSON.stringify(titles));
  // AB-121: the limits and token pause notes arrive as one summary email
  const sum = mails.find(x => x.title === 'Pool: 2 pause or settings notes');
  assert.ok(sum, JSON.stringify(titles));
  for (const want of ['pool safety limits changed', 'outflow 25%, price move off, window 60 min', 'pool: a token was PAUSED', TOK, G]) assert.ok(sum.body.includes(want), want);
  // seen once, mailed once
  const n = mails.length;
  await bot.upgradeWatch(t);
  assert.strictEqual(mails.length, n);
});

test('the bot never sends a pause or limits change itself (alerts only)', () => {
  for (const f of ['bot.js', 'chain.js']) {
    const src = fs.readFileSync(path.join(__dirname, '..', 'src', f), 'utf8');
    assert.doesNotMatch(src, /['"](set_paused|set_token_paused|set_limits|set_guardian)['"]/, f);
  }
});

test('one transaction that pauses two tokens: both are named (one summary email, AB-121)', async () => {
  const { bot, chain, mails } = makeBot();
  const t = bot.upgradeTargets()[0];
  await bot.upgradeWatch(t);
  chain.hist[OWNER] = [
    { name: 'pool.token_paused_event', tx: '0xtt', seq: 0, contract: POOL, args: { token: '12VoHz41a4HtfiyhTWbg9RXqGMRbYk6pXh', value: true, by: OWNER } },
    { name: 'pool.token_paused_event', tx: '0xtt', seq: 0, contract: POOL, args: { token: '1N8iYrYEJdCVK1rhbqv3qZUzHcpoeKmFnj', value: true, by: OWNER } },
  ];
  await bot.upgradeWatch(t);
  // AB-121: both pauses are named, in one summary email
  const sum = mails.find(x => x.title === 'Pool: 2 pause or settings notes');
  assert.ok(sum); assert.ok(sum.body.includes('12VoHz41a4HtfiyhTWbg9RXqGMRbYk6pXh') && sum.body.includes('1N8iYrYEJdCVK1rhbqv3qZUzHcpoeKmFnj'));
});

// AB-122 (audit 2026-12-18): a fee wallet redirect or a fee raise is emailed (a stolen owner key would use them)
test('AB-122: fee wallet settings and pool fee changes each send an email; a raise is not a low note', async () => {
  const { bot, chain, mails } = makeBot();
  const t = bot.upgradeTargets()[0];
  await bot.upgradeWatch(t);
  const THIEF = '1KoxeNMCRjwYTmigXYrmmpXr7Gt3z7L4dL', TOK = '12VoHz41a4HtfiyhTWbg9RXqGMRbYk6pXh';
  chain.hist[OWNER] = [
    { name: 'pool.fee_settings_event', tx: '0xf', seq: 0, contract: POOL, args: { fee_to: THIEF, collector: THIEF } },
    { name: 'pool.pool_fees_event', tx: '0xr', seq: 1, contract: POOL, args: { token_a: TOK, token_b: '19GYjDBVXU7keLbYvMLazsGQn3GTWHjHkK', old_fee_bps: 30, new_fee_bps: 300, old_owner_share_bps: 0, new_owner_share_bps: 2000 } },
    { name: 'pool.pool_fees_event', tx: '0xd', seq: 2, contract: POOL, args: { token_a: TOK, token_b: '19GYjDBVXU7keLbYvMLazsGQn3GTWHjHkK', old_fee_bps: 300, new_fee_bps: 30, old_owner_share_bps: 2000, new_owner_share_bps: 2000 } },
  ];
  await bot.upgradeWatch(t);
  const titles = mails.map(x => x.title);
  const f = mails.find(x => x.title === 'ALERT: pool fee wallet settings changed');
  assert.ok(f, JSON.stringify(titles)); assert.match(f.body, new RegExp(THIEF));
  const r = mails.find(x => x.title === 'ALERT: pool swap fees RAISED');
  assert.ok(r, JSON.stringify(titles)); assert.match(r.body, /swap fee 0\.3% -> 3%, owner share 0% -> 20%/);
  assert.ok(mails.some(x => x.title === 'pool swap fees changed'), JSON.stringify(titles));
  const n = mails.length;
  await bot.upgradeWatch(t);
  assert.strictEqual(mails.length, n, 'seen once, mailed once');
});

// AB-171 (audit 2026-12-18): the escrow's role, settings, pause and upgrade events are emailed once it is a target
// (the PR that deploys and pins the escrow sets LIVE_ESCROW; until then there is no escrow to watch)
test('AB-171: escrow events each send an email; the chain reader passes them through', async () => {
  const { bot, chain, mails } = makeBot();
  const ESC = '1EscrowEscrowEscrowEscrowEscrowEs';
  const t = { kind: 'escrow', name: 'escrow', Name: 'Escrow', contract: ESC };
  await bot.upgradeWatch(t);
  chain.hist[OWNER] = [
    { name: 'escrow.upgrade_event', tx: '0xu', seq: 0, contract: ESC, args: {} },
    { name: 'escrow.settings_event', tx: '0xs', seq: 1, contract: ESC, args: {} },
    { name: 'escrow.guardian_event', tx: '0xg', seq: 2, contract: ESC, args: {} },
    { name: 'escrow.pause_event', tx: '0xp', seq: 3, contract: ESC, args: {} },
  ];
  await bot.upgradeWatch(t);
  const titles = mails.map(x => x.title);
  for (const want of ['ALERT: escrow upgrade change', 'ALERT: escrow settings change', 'ALERT: escrow guardian change', 'ALERT: escrow: paused or resumed']) assert.ok(titles.includes(want), want + ' in ' + JSON.stringify(titles));
  const src = fs.readFileSync(path.join(__dirname, '..', 'src', 'chain.js'), 'utf8');
  assert.match(src, /escrow\\.\(upgrade_event\|owner_event\|guardian_event\|settings_event\|pause_event\)/);
  const bsrc = fs.readFileSync(path.join(__dirname, '..', 'src', 'bot.js'), 'utf8');
  assert.match(bsrc, /\.\.\.\(LIVE_ESCROW \? \[\{ kind: 'escrow'/);
});

// AB-121 (audit 2026-12-18): a flood of token pauses becomes ONE summary email outside the upgrade allowance, so the
// other contracts' upgrade alerts are not held back; after a failed send the rest waits (no resend storm)
test('AB-121: 300 token pauses are one summary email (not an "upgrade" key); a failed send stops the run', async () => {
  const keys = [];
  let fail = false;
  const notifier = { token: 't', async send(kind, key, title, body) { if (fail) return false; keys.push({ key, title, body }); return true; }, dailyDue() { return null; } };
  const { bot, chain } = makeBot({ notifier });
  const t = bot.upgradeTargets()[0];
  await bot.upgradeWatch(t);
  chain.hist[OWNER] = [];
  for (let i = 0; i < 300; i++) chain.hist[OWNER].push({ name: 'pool.token_paused_event', tx: '0xf' + i, seq: i, contract: POOL, args: { token: '1Tok' + i, value: true, by: OWNER } });
  const before = keys.length;
  await bot.upgradeWatch(t);
  const sent = keys.slice(before);
  assert.strictEqual(sent.length, 1);
  assert.ok(!/^upgrade/.test(sent[0].key), 'outside the upgrade allowance');
  assert.match(sent[0].title, /300 pause or settings notes/);
  assert.match(sent[0].body, /and 260 more/);
  // the same notes are not sent again
  await bot.upgradeWatch(t);
  assert.strictEqual(keys.length, before + 1);
  // a failed send: the run stops at the first failure and keeps the rest waiting
  chain.hist[OWNER].push({ name: 'pool.guardian_event', tx: '0xg1', seq: 300, contract: POOL, args: { value: OWNER } }, { name: 'pool.paused_event', tx: '0xp1', seq: 301, contract: POOL, args: { paused: true } });
  fail = true;
  await assert.rejects(bot.upgradeWatch(t), /not sent yet/);
  fail = false;
  await bot.upgradeWatch(t);
  const titles = keys.slice(before + 1).map(k => k.title);
  assert.deepStrictEqual(titles, ['ALERT: pool contract PAUSED', 'ALERT: pool guardian changed']);
});

test('AB-171 review: the escrow has no owner read (its own history carries its events); undecoded fee events are full alerts', async () => {
  const { makeChain } = require('../src/chain');
  assert.strictEqual(await makeChain(['http://127.0.0.1:9']).getOwner('1EscrowEscrowEscrowEscrowEscrowEs', 'escrow'), null);
  const { bot, chain, mails } = makeBot();
  const t = bot.upgradeTargets()[0];
  await bot.upgradeWatch(t);
  chain.hist[OWNER] = [{ name: 'pool.pool_fees_event', tx: '0xz', seq: 0, contract: POOL, args: {} }];
  await bot.upgradeWatch(t);
  assert.ok(mails.some(x => x.title === 'ALERT: pool swap fees RAISED'), JSON.stringify(mails.map(x => x.title)));
});
