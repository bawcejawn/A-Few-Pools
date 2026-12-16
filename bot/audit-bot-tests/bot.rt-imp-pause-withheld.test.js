// Audit Bot red-team IMPERSONATOR (A-Few-Pools 1f8ec10, 2026-12-15). Lead RT-IMP-04 (Low/Medium, owner decision) plus
// the blocked remote-pause attacks (forge, older replay, tampered fields, wrong key) as passing controls.
// Project: "bot". Runs as bot/audit-bot-tests/bot.rt-imp-pause-withheld.test.js. Offline: fetch is stubbed; the keys are
// throwaway keys made here.
// Attack (RT-IMP-04): whoever controls what GET /pause returns (the Cloudflare account, the worker code, a DNS/route
// takeover of the worker host) keeps serving the owner's last signed "running" decision after the owner signs a newer
// "paused" one (remote-pause-on.bat). bot/src/guard.js:66-73 accepts any validly signed decision whose seq is >= the
// newest seen, with no age limit, so a withheld pause is never noticed: the bot keeps trading for as long as the old
// "running" decision is served (the 1-hour stale rule, guard.js:82, only applies when the read FAILS). On a fresh data
// folder (restore, new PC: remote-pause-seen.json missing, guard.js:57) any old "running" decision is also accepted.
// The comment at guard.js:24-25 ("the worker, Cloudflare or anyone who reaches the worker can't unpause it") holds only
// once the bot has already read the pause.
// Asserts the SAFE behaviour (one possible fix: a "running" decision expires, e.g. after 7 days, and must be re-signed;
// "paused" never expires). Fixed by AB-106: both tests pass.
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const { WorkerPause, pauseMessage } = require('../src/guard.js');

const DAY = 24 * 3600e3;
function keys() {
  const { publicKey, privateKey } = crypto.generateKeyPairSync('ed25519');
  const raw = publicKey.export({ format: 'der', type: 'spki' }).subarray(-32);
  return { pub: raw.toString('base64'), priv: privateKey };
}
const signed = (k, seq, paused) => ({ ok: true, seq, paused, sig: crypto.sign(null, Buffer.from(pauseMessage(seq, paused)), k.priv).toString('base64') });
function served(body, status = 200) {
  return async () => ({ status, ok: status === 200, json: async () => body });
}
function mk(pub, body) { const p = new WorkerPause('https://afp-alerts.example.workers.dev/pause', pub, 0); p.fetch = served(body); return p; }

test('RT-IMP-04: a 30-day-old signed "running" decision does not keep the bot trading', async () => {
  const k = keys();
  const old = signed(k, Date.now() - 30 * DAY, false);
  const st = await mk(k.pub, old).read();
  assert.equal(st.paused, true, 'an old "running" decision (a newer pause may be withheld) must leave the bot paused');
});

test('blocked: forged, tampered, wrong-key and older decisions never lift the pause', async () => {
  const owner = keys(), attacker = keys();
  // forged with another key
  assert.equal((await mk(owner.pub, signed(attacker, Date.now(), false)).read()).paused, true);
  // owner's signed "paused" with the paused field flipped (downgrade)
  const p = signed(owner, Date.now(), true);
  assert.equal((await mk(owner.pub, { ...p, paused: false }).read()).paused, true);
  // owner's signature replayed with another seq
  const r = signed(owner, Date.now() - 1000, false);
  assert.equal((await mk(owner.pub, { ...r, seq: Date.now() }).read()).paused, true);
  // seq given as a string / non-integer
  assert.equal((await mk(owner.pub, { ...r, seq: String(r.seq) }).read()).paused, true);
  // older than the newest seen
  const w = mk(owner.pub, signed(owner, Date.now(), true));
  assert.equal((await w.read()).paused, true);
  w.fetch = served(r);
  assert.equal((await w.read()).paused, true, 'an older "running" decision after a newer pause is ignored');
  // nothing stored / worker down: paused
  const none = new WorkerPause('https://afp-alerts.example.workers.dev/pause', owner.pub, 0); none.fetch = served({}, 404);
  assert.equal((await none.read()).paused, true);
});

test('AB-106: a fresh signed "running" decision runs; a signed "paused" never expires; the limit is configurable', async () => {
  const k = keys();
  assert.equal((await mk(k.pub, signed(k, Date.now() - 1000, false)).read()).paused, false, 'a fresh "running" decision runs');
  assert.equal((await mk(k.pub, signed(k, Date.now() - 6 * DAY, false)).read()).paused, false, '6 days old is still inside the 7-day default');
  const r8 = await mk(k.pub, signed(k, Date.now() - 8 * DAY, false)).read();
  assert.equal(r8.paused, true);
  assert.match(r8.reason, /older than 7 days.*remote-pause-off\.bat/);
  assert.equal((await mk(k.pub, signed(k, Date.now() - 90 * DAY, true)).read()).paused, true, 'an old "paused" decision still pauses');
  const short = new WorkerPause('https://afp-alerts.example.workers.dev/pause', k.pub, 0, { runningMaxMs: DAY });
  short.fetch = served(signed(k, Date.now() - 2 * DAY, false));
  assert.equal((await short.read()).paused, true, 'runningMaxMs sets the limit');
});

test('AB-106: the bot warns a day before the "running" decision runs out', async () => {
  const k = keys();
  const soon = mk(k.pub, signed(k, Date.now() - 6.5 * DAY, false));
  assert.equal(await soon.check(), false);
  assert.ok(soon.expiresSoon() > Date.now(), 'runs out within a day');
  const fresh = mk(k.pub, signed(k, Date.now(), false));
  assert.equal(await fresh.check(), false);
  assert.equal(fresh.expiresSoon(), 0, 'a fresh decision is not about to run out');
  const p = mk(k.pub, signed(k, Date.now(), true));
  assert.equal(await p.check(), true);
  assert.equal(p.expiresSoon(), 0, 'nothing to warn about while paused');
  const src = require('node:fs').readFileSync(require('node:path').join(__dirname, '..', 'src', 'bot.js'), 'utf8');
  assert.match(src, /expiresSoon\(\)[\s\S]{0,400}remote-pause-off\.bat in the bot folder to renew it/);
});

test('AB-106: config.json "pause": { "runningDays" } sets the limit (1 to 30 days, default 7)', () => {
  const { Bot } = require('../src/bot.js');
  assert.equal(Bot.runningDays({}), 7);
  assert.equal(Bot.runningDays({ pause: { runningDays: 1 } }), 1);
  assert.equal(Bot.runningDays({ pause: { runningDays: 365 } }), 30);
  assert.equal(Bot.runningDays({ pause: { runningDays: 0.5 } }), 1, 'below a day: one day');
  for (const bad of [0, -3, 'x', null]) assert.equal(Bot.runningDays({ pause: { runningDays: bad } }), 7, String(bad));
  const src = require('node:fs').readFileSync(require('node:path').join(__dirname, '..', 'src', 'bot.js'), 'utf8');
  assert.match(src, /new WorkerPause\([^\n]*runningMaxMs: Bot\.runningDays\(cfg\) \* 24 \* 3600e3/);
});
