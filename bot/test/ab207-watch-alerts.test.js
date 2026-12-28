// AB-207/121/122 (audit 2026-12-20): a pause or resume of the whole pool contract and every Baskets or Votes settings
// change is a full alert of its own; they can't be hidden in, or held back by, a flood of small notes. AB-265: escrow
// upgrade events name the code; deals set aside for an upgrade are an alert with their numbers.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { utils } = require('koilib');
const { Bot } = require('../src/bot');
const { makeChain } = require('../src/chain');
const { Notifier } = require('../src/notify');
const { decodeEscrowEvent } = require('../src/escrow-events');

const POOL = '17JXKTCKbhAemkUnU7414frEXBj2X6DebR', OWNER = '1AWBxRsYQi6ymfNTe7bBx9dhAanhJvkF5a', A2 = '1FkSxrCK6D3ELi2taw8QLgxPMBUnnoxfgy', TOK = '12VoHz41a4HtfiyhTWbg9RXqGMRbYk6pXh';
function mk(kind = 'pool') {
  const st = { events: [], ownerEvents: [], mails: [], seq: 0, quota: Infinity, paused: undefined };
  const chain = {
    async upgradeState() { return { announcedAt: '0', allowedFrom: '0', allowedUntil: '0', hash: 'h', flags: 'f' }; },
    async getOwner(c, k) { return k === 'escrow' ? null : OWNER; },
    async poolPaused() { if (st.paused === undefined) throw new Error('down'); return st.paused; },
    async upgradeEvents(addr, seq) { const l = addr === OWNER ? st.ownerEvents : st.events; return { events: seq == null ? [] : l.slice(seq), next: l.length }; },
  };
  const notifier = { async send(kind_, key, title, body) { if (st.mails.length >= st.quota) return false; st.mails.push({ kind: kind_, key, title, body }); return true; }, dailyDue() { return null; } };
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ab207-'));
  const bot = new Bot({ mode: 'paper', rpc: [], producerAddress: '1DAHmrQJMAbn4FmMMrew78wPUizjVdbBrd', reserveKoin: 100, lowBalanceKoin: 150, pollMs: 3000, remotePause: false,
    vhp: { enabled: false }, loops: { enabled: false, allowTokens: [] }, paper: { startKoin: 1000 }, ownPools: { contract: POOL, pairs: [] } }, { chain, dataDir: dir, notifier, stopFile: path.join(dir, 'STOP') });
  bot.log = () => {};
  const NAMES = { pool: 'pool', baskets: 'Baskets', votes: 'Roadmap votes', escrow: 'escrow' };
  const t = { kind, name: NAMES[kind], Name: NAMES[kind], contract: kind === 'pool' ? POOL : '1C' + kind };
  const check = async (...ev) => { st.events.push(...ev); st.mails.length = 0; await bot.upgradeWatch(t); return st.mails; };
  return { bot, st, t, check };
}
const pause = (tx, paused) => ({ name: 'pool.paused_event', tx, args: { paused } });
const tpause = (tx, token, value = true) => ({ name: 'pool.token_paused_event', tx, args: { token, value, by: OWNER } });

test('AB-207: a pool resume behind 45 token pauses in one transaction is its own alert, sent first', async () => {
  const { check } = mk();
  await check();
  assert.deepStrictEqual((await check(pause('0x1', true))).map(m => m.title), ['ALERT: pool contract PAUSED']);
  const m = await check(...Array.from({ length: 45 }, (_, i) => tpause('0x2', '1Made' + i)), pause('0x2', false));
  assert.deepStrictEqual(m.map(x => x.title), ['ALERT: pool contract resumed', 'pool: 45 pause or settings notes']);
  assert.match(m[0].key, /^upgrade/); assert.strictEqual(m[0].kind, 'alert');
  assert.strictEqual(m[1].kind, 'notes');
});

test('AB-207: pause and resume in ONE transaction both count; the email says the state now, once, with the number of switches', async () => {
  const { check, st } = mk();
  await check();
  let m = await check(pause('0x1', true), pause('0x1', false), pause('0x1', true), pause('0x1', false));
  assert.deepStrictEqual(m.map(x => x.title), ['ALERT: pool contract resumed']);
  assert.match(m[0].body, /switched 4 times/);
  // the contract answers something else than the last event (a node one block behind or ahead): the email says both,
  // and the state remembered is the event's, so the same state again is no email and the next real switch is one
  st.paused = true;
  m = await check(pause('0x2', true), pause('0x2', false));
  assert.deepStrictEqual(m.map(x => x.title), ['ALERT: pool contract paused or resumed']);
  assert.match(m[0].body, /last switch resumed it, but the contract answered that it is PAUSED right now/);
  st.paused = undefined;
  assert.deepStrictEqual(await check(pause('0x2b', false)), []);
  m = await check(pause('0x2c', true));
  assert.deepStrictEqual(m.map(x => x.title), ['ALERT: pool contract PAUSED']);
  // the same event in the contract's and the owner's history is one
  st.paused = undefined;
  st.ownerEvents.push(pause('0x3', false)); m = await check(pause('0x3', false));
  assert.deepStrictEqual(m.map(x => x.title), ['ALERT: pool contract resumed']);
  assert.doesNotMatch(m[0].body, /switched/);
  // an event that can't be read is never taken for "nothing new"
  m = await check({ name: 'pool.paused_event', tx: '0x4', args: { decodeFailed: true } });
  assert.deepStrictEqual(m.map(x => x.title), ['ALERT: pool contract paused or resumed']);
});

test('AB-207: a burst of other owner switches can\'t use up the allowance before the resume is told; an unsent one is kept', async () => {
  const { bot, st, t, check } = mk();
  await check(); await check(pause('0x1', true));
  st.mails.length = 0; st.quota = 1;
  st.events.push(...Array.from({ length: 40 }, (_, i) => ({ name: 'pool.guardian_event', tx: '0xg' + i, args: { value: A2 } })), pause('0xr', false));
  await assert.rejects(bot.upgradeWatch(t), /not sent yet/);
  assert.deepStrictEqual(st.mails.map(m => m.title), ['ALERT: pool contract resumed']);
  st.quota = Infinity;
  await bot.upgradeWatch(t);
  assert.deepStrictEqual(st.mails.slice(1).map(m => m.title), ['ALERT: 40 owner changes to the pool contract']);
  assert.strictEqual(st.mails[1].body.match(/guardian changed/g).length, 40);
});

const basket = o => ({ owner: OWNER, fee_to: OWNER, pay_token: TOK, price_per_week: '1000000000', request_fee: '100000000', max_active: 50, ...o });
test('AB-207/122: a Baskets settings change without a new owner is emailed with where payments go and the prices', async () => {
  const { check } = mk('baskets');
  await check();
  let m = await check({ name: 'baskets.settings_event', tx: '0x1', args: basket({ fee_to: A2 }) }, { name: 'baskets.settings_event', tx: '0x2', args: basket({ fee_to: A2, price_per_week: '5' }) });
  assert.deepStrictEqual(m.map(x => x.title), ['ALERT: Baskets settings changed']);
  for (const want of [A2, TOK, '0x1', '0x2', '(5 units)', 'Request fee: 1 (100000000 units)']) assert.ok(m[0].body.includes(want), want + '\n' + m[0].body);
  // a handover event that also moves the payments: both are told
  m = await check({ name: 'baskets.settings_event', tx: '0x3', args: basket({ fee_to: TOK, price_per_week: '5', pending_owner: A2 }) });
  assert.deepStrictEqual(m.map(x => x.title).sort(), ['ALERT: Baskets contract owner handover', 'ALERT: Baskets settings changed']);
  // a handover event that changes nothing else: the handover alone
  m = await check({ name: 'baskets.settings_event', tx: '0x4', args: basket({ fee_to: TOK, price_per_week: '5', pending_owner: OWNER.replace('1A', '1B') }) });
  assert.deepStrictEqual(m.map(x => x.title), ['ALERT: Baskets contract owner handover']);
  m = await check({ name: 'baskets.settings_event', tx: '0x5', args: { decodeFailed: true } });
  assert.deepStrictEqual(m.map(x => x.title), ['ALERT: Baskets settings changed']);
  assert.match(m[0].body, /could not be read/);
});

test('AB-207: settings changed and moved again in one check are compared with what they were before the check; values never seen are told', async () => {
  const { check, bot, t } = mk('baskets');
  await check(); await check({ name: 'baskets.settings_event', tx: '0x0', args: basket() });
  let m = await check({ name: 'baskets.settings_event', tx: '0x1', args: basket({ fee_to: A2 }) }, { name: 'baskets.settings_event', tx: '0x2', args: basket({ fee_to: A2 }) });
  assert.strictEqual(m.length, 1);
  assert.doesNotMatch(m[0].body, /same payment values/);
  m = await check({ name: 'baskets.settings_event', tx: '0x3', args: basket({ fee_to: A2 }) });
  assert.match(m[0].body, /same payment values/);
  // a state file from before this version has no settings: a handover that may also move the payments tells both
  const f = bot.upgradeFile(t), s = JSON.parse(fs.readFileSync(f, 'utf8')); delete s.settings; delete s.paused; fs.writeFileSync(f, JSON.stringify(s));
  m = await check({ name: 'baskets.settings_event', tx: '0x4', args: basket({ fee_to: TOK, pending_owner: A2 }) });
  assert.deepStrictEqual(m.map(x => x.title).sort(), ['ALERT: Baskets contract owner handover', 'ALERT: Baskets settings changed']);
  assert.match(m.find(x => /settings/.test(x.title)).body, /had not seen the values before/);
});

test('AB-207: several voting rules, or several escrow token pauses, in ONE transaction are all told', async () => {
  const v1 = mk('votes'); await v1.check();
  const m = await v1.check(...['a', 'b', 'c'].map(x => ({ name: 'votes.rule_event', tx: '0x1', args: { item: 'item-' + x, mode: 1, token: '1Tok' + x } })));
  assert.strictEqual(m.length, 1);
  for (const x of ['a', 'b', 'c']) assert.ok(m[0].body.includes('item-' + x), m[0].body);
  const e1 = mk('escrow'); await e1.check();
  const p = await e1.check(...['1TokA', '1TokB'].map(token => ({ name: 'escrow.pause_event', tx: '0x1', args: { token, paused: true, by: OWNER } })));
  assert.match(p[0].title, /2 pause or settings notes/);
});

test('AB-207: a flood of announcements can\'t hold back a pause; code changes and uploads still come first', async () => {
  const { bot, st, t, check } = mk();
  await check();
  st.quota = 3; st.mails.length = 0;
  st.events.push(...Array.from({ length: 60 }, (_, i) => ({ name: 'pool.upgrade_event', tx: '0xa' + i, args: { announced_at: String(1766275200000 + i), allowed_until: '1766275300000' } })), pause('0xp', true), { name: 'upload_contract', tx: '0xu', args: {} });
  bot.chain.upgradeState = async () => ({ announcedAt: '1766275200059', allowedFrom: '1766275200059', allowedUntil: '1766275300000', hash: 'h', flags: 'f' });
  await assert.rejects(bot.upgradeWatch(t), /not sent yet/);
  assert.deepStrictEqual(st.mails.map(m => m.title), ['ALERT: new code UPLOADED to the pool contract', 'ALERT: pool contract PAUSED', 'ALERT: pool upgrade ANNOUNCED']);
});

test('AB-207: a day-long flood of owner switches on the pool leaves room for a code change on another contract', async () => {
  const { bot, st, t, check } = mk();
  await check();
  const real = Date.now, T = real();
  let sent = 0, longest = 0, last = 0;
  try {
    for (let i = 1; i <= 288; i++) { // every 5 minutes for a day: 20 switches and a pause or resume
      Date.now = () => T + i * 5 * 60e3;
      const m = await check(...Array.from({ length: 20 }, (_, j) => ({ name: 'pool.guardian_event', tx: `0x${i}-${j}`, args: { value: A2 } })), pause('0xp' + i, i % 2 === 1));
      sent += m.length;
      if (m.length) { longest = Math.max(longest, i - last); last = i; }
    }
  } finally { Date.now = real; }
  assert.ok(sent <= 120, 'emails in the day: ' + sent);
  assert.ok(longest <= 7, 'never quiet for more than about half an hour: ' + longest * 5);
  // two contracts flooded all day still fit the worker's day (300)
  const W = await import(require('url').pathToFileURL(path.join(__dirname, '..', '..', 'workers', 'alerts', 'worker.mjs')).href);
  assert.ok(2 * sent < W.LIMITS.upgrade.perDay - 50);
});

test('AB-207: a new announcement every 5 minutes can\'t hold back a changed fee wallet for more than about half an hour', async () => {
  const { bot, check } = mk();
  await check();
  const real = Date.now, T = real(), F = '1F' + 'x'.repeat(31);
  let ann = 0, told = 0; bot.chain.upgradeState = async () => ({ announcedAt: String(ann), allowedFrom: String(ann), allowedUntil: String(ann), hash: 'h', flags: 'f' });
  try {
    for (let i = 1; i <= 60; i++) {
      ann = 1766275200000 + i; Date.now = () => T + i * 5 * 60e3;
      const m = await check({ name: 'pool.upgrade_event', tx: '0x' + i, args: { announced_at: String(ann) } }, ...(i === 20 ? [{ name: 'pool.fee_settings_event', tx: '0xfee', args: { fee_to: F, collector: F } }] : []));
      if (!told && m.some(x => x.body.includes(F))) told = i;
    }
  } finally { Date.now = real; }
  assert.ok(told >= 20 && told <= 27, 'told at check ' + told);
});

test('AB-207: a long list keeps the newest of every kind of change; what is left out goes to the bot log', async () => {
  const { bot, check } = mk(); await check();
  const logs = []; bot.log = m => logs.push(m);
  const m = await check({ name: 'pool.fee_settings_event', tx: '0xfee', args: { fee_to: A2, collector: A2 } }, ...Array.from({ length: 60 }, (_, i) => ({ name: 'pool.guardian_event', tx: '0xg' + i + '.', args: { value: OWNER } })));
  assert.strictEqual(m.length, 1);
  assert.ok(m[0].body.includes('0xfee') && m[0].body.includes(A2) && m[0].body.includes('0xg59.'));
  assert.ok(m[0].body.length < 19000);
  for (let i = 0; i < 60; i++) assert.ok(m[0].body.includes(`0xg${i}.`) || logs.some(l => /not listed/.test(l) && l.includes(`0xg${i}.`)), 'change ' + i);
  const b = mk('baskets'); await b.check();
  const x = await b.check({ name: 'baskets.settings_event', tx: '0xs', args: basket({ fee_to: A2 }) }, ...Array.from({ length: 41 }, (_, i) => ({ name: 'baskets.upgrade_event', tx: '0xa' + i, args: { announced_at: String(1766275200000 + i) } })));
  assert.ok(x.some(y => y.body.includes('Payments go to: `' + A2)), JSON.stringify(x.map(y => y.title)));
});

test('AB-207: a resume whose email is still waiting is counted in the pause email that replaces it', async () => {
  const { bot, st, t, check } = mk();
  await check(); await check(pause('0x1', true));
  st.quota = 0; st.events.push(pause('0x2', false)); await assert.rejects(bot.upgradeWatch(t), /not sent yet/);
  st.quota = Infinity;
  const m = await check(pause('0x3', true));
  assert.deepStrictEqual(m.map(x => x.title), ['ALERT: pool contract PAUSED']);
  assert.match(m[0].body, /switched 2 times since the last email/);
});

test('AB-207: token pauses that can\'t be read are each a full alert', async () => {
  const { check } = mk(); await check();
  const m = await check(...[1, 2].map(i => ({ name: 'pool.token_paused_event', tx: '0x' + i, args: { decodeFailed: true } })));
  assert.strictEqual(m.length, 2);
  assert.match(m[0].title, /could not read which/);
});

test('AB-133/207: while the first node can\'t give the contract\'s state or owner, an upload in the history is still emailed, and the check counts as failed', async () => {
  const { bot, st, t, check } = mk(); await check();
  bot.chain.upgradeState = bot.chain.getOwner = async () => { throw new Error('first node down'); };
  st.mails.length = 0; st.events.push({ name: 'upload_contract', tx: '0xu', args: {} });
  await assert.rejects(bot.upgradeWatch(t), /first node down/);
  assert.deepStrictEqual(st.mails.map(m => m.title), ['ALERT: new code UPLOADED to the pool contract']);
  const fresh = mk(); fresh.bot.chain.upgradeState = async () => { throw new Error('first node down'); };
  await assert.rejects(fresh.check(), /first node down/);
});

test('AB-207: an event with an impossible time is still told and never stops the check', async () => {
  for (const [kind, name] of [['pool', 'pool.upgrade_event'], ['pool', 'pool.share_lock_announce_event'], ['escrow', 'escrow.upgrade_event'], ['escrow', 'escrow.parked_event']]) {
    const { check } = mk(kind); await check();
    const m = await check({ name, tx: '0x1', args: { announced_at: '18446744073709551615', allowed_from: '18446744073709551615', allowed_until: '18446744073709551615', value: A2, deals: ['1'] } });
    assert.strictEqual(m.length, 1); assert.match(m[0].body, /impossible time/);
  }
});

test('AB-207: Votes settings and voting rule changes are emailed', async () => {
  const { check } = mk('votes');
  await check();
  const m = await check({ name: 'votes.settings_event', tx: '0x1', args: { owner: OWNER } }, { name: 'votes.rule_event', tx: '0x2', args: { item: 'roadmap-7', mode: 1, token: TOK } }, { name: 'votes.rule_event', tx: '0x3', args: { item: 'roadmap-8' } });
  assert.deepStrictEqual(m.map(x => x.title), ['ALERT: Roadmap votes settings changed', 'ALERT: Roadmap votes voting rules changed']);
  assert.ok(m[1].body.includes('"roadmap-7": a vote counts the wallet\'s balance of token `' + TOK) && m[1].body.includes('"roadmap-8": one wallet, one vote'));
});

test('AB-207: the notes summary leaves the bot signed, as kind "notes"', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ab207n-')), crypto = require('crypto');
  const { privateKey, publicKey } = crypto.generateKeyPairSync('ed25519');
  const keyFile = path.join(dir, 'test-only-signing.pem'); fs.writeFileSync(keyFile, privateKey.export({ format: 'pem', type: 'pkcs8' }));
  const n = new Notifier({ alerts: { url: 'https://w.example/send', secret: 'x'.repeat(40) } }, () => {}, dir, { keyFile });
  let got; n.fetch = async (u, o) => { got = o; return { ok: true }; };
  assert.ok(await n.send('notes', 'watch-notes:pool:x', 'Pool: 2 notes', 'b'));
  assert.strictEqual(JSON.parse(got.body).kind, 'notes');
  assert.ok(crypto.verify(null, Buffer.from('afp-bot:send:' + got.body), publicKey, Buffer.from(got.headers['x-afp-sig'], 'base64')));
});

// ---- AB-265: escrow events ----
const v = (f, n) => { const out = []; for (let x of [BigInt(f << 3), BigInt(n)]) { while (x >= 128n) { out.push(Number(x & 127n) | 128); x >>= 7n; } out.push(Number(x)); } return Buffer.from(out); };
const b = (f, buf) => Buffer.concat([Buffer.from([(f << 3) | 2, buf.length]), buf]);
const addr = a => Buffer.from(utils.decodeBase58(a));
const CODE = 'ab'.repeat(32), T0 = 1766275200000;
const up = (...more) => Buffer.concat([v(1, T0), v(2, T0 + 864e5), v(3, T0 + 2 * 864e5), b(5, Buffer.from(CODE, 'hex')), v(6, 1), v(8, 1), ...more]).toString('base64url');

test('AB-265: an escrow upgrade event is told as announced, cancelled or applied, with the code it names', async () => {
  for (const [data, title, word] of [[up(), 'ALERT: escrow upgrade ANNOUNCED', /was announced at/], [up(v(4, 1)), 'escrow upgrade announcement cancelled', /was cancelled/], [up(v(10, 1)), 'ALERT: escrow upgrade APPLIED', /was applied/]]) {
    const { check } = mk('escrow');
    await check();
    const m = await check({ name: 'escrow.upgrade_event', tx: '0xu', args: decodeEscrowEvent('escrow.upgrade_event', data) });
    assert.deepStrictEqual(m.map(x => x.title), [title]);
    assert.match(m[0].body, word);
    assert.ok(m[0].body.includes(CODE) && m[0].body.includes('call_contract=true transaction_application=false upload_contract=true'));
    assert.match(m[0].key, /^upgrade/);
  }
});

test('AB-265: deals set aside for an upgrade are a full alert with their numbers', async () => {
  const data = Buffer.concat([b(1, v(1, 7)), b(1, v(1, 300)), b(2, addr(A2)), v(3, T0)]).toString('base64url');
  const { check } = mk('escrow');
  await check();
  const m = await check({ name: 'escrow.parked_event', tx: '0xk', args: decodeEscrowEvent('escrow.parked_event', data) });
  assert.deepStrictEqual(m.map(x => x.title), ['ALERT: escrow deals set aside for an upgrade']);
  assert.match(m[0].body, /Deal numbers: 7, 300/);
  assert.ok(m[0].body.includes(A2));
});

test('AB-265: escrow events that can\'t be read still send the plain alert; a pause of the whole escrow is a full alert', async () => {
  for (const bad of ['_w', up().slice(0, 20), Buffer.concat([v(1, 1), b(5, Buffer.from('ab', 'hex'))]).toString('base64url')]) assert.deepStrictEqual(decodeEscrowEvent('escrow.upgrade_event', bad), { decodeFailed: true });
  const { check } = mk('escrow');
  await check();
  const bad = { decodeFailed: true };
  let m = await check(...['upgrade', 'parked', 'pause'].map(k => ({ name: `escrow.${k}_event`, tx: '0x' + k, args: bad })));
  assert.deepStrictEqual(m.map(x => x.title), ['ALERT: escrow upgrade change', 'ALERT: escrow parked change', 'ALERT: escrow: paused or resumed']);
  const p = (...parts) => ({ name: 'escrow.pause_event', tx: '0xp' + parts.length, args: decodeEscrowEvent('escrow.pause_event', Buffer.concat([Buffer.alloc(0), ...parts]).toString('base64url')) });
  m = await check(p(v(2, 1), b(3, addr(OWNER))), p(b(1, addr(TOK)), v(2, 1), b(3, addr(OWNER))));
  assert.deepStrictEqual(m.map(x => x.title), ['ALERT: escrow contract PAUSED', 'escrow: a token was PAUSED']);
  m = await check(p());
  assert.deepStrictEqual(m.map(x => x.title), ['ALERT: escrow contract resumed']);
});

test('AB-207/265: the chain reader passes the new events on, decoded', async () => {
  const chain = makeChain(['http://127.0.0.1:1']), C = POOL;
  const ev = (name, data) => ({ source: C, name, data });
  chain._uhist = { async call() { return { values: [{ seq_num: '3', trx: { transaction: { id: '0xt', operations: [] }, receipt: { events: [ev('votes.rule_event', b(1, Buffer.from('item-1')).toString('base64url')), ev('escrow.parked_event', b(1, v(1, 9)).toString('base64url')), ev('escrow.upgrade_event', up()), ev('escrow.taken_event', '')] } } }] }; } };
  const r = await chain.upgradeEvents(C, 0);
  assert.deepStrictEqual(r.events.map(e => e.name), ['votes.rule_event', 'escrow.parked_event', 'escrow.upgrade_event']);
  assert.strictEqual(r.events[0].args.item, 'item-1');
  assert.deepStrictEqual(r.events[1].args.deals, ['9']);
  assert.strictEqual(r.events[2].args.code, CODE);
});
