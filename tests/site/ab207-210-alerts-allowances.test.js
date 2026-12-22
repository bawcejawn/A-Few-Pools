// AB-207/210 (audit 2026-12-20): the alerts worker's allowances. The bot's signed "notes" have their own; resume emails
// have their own, at most one per 15 minutes with a count of the ones in between; only the cron uses "system".
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { pathToFileURL } = require('url');
const FILE = path.join(__dirname, '..', '..', 'workers', 'alerts', 'worker.mjs');
const load = () => import(pathToFileURL(FILE).href);

const SECRET = 'x'.repeat(40);
class FakeMsg { constructor(from, to, raw) { Object.assign(this, { from, to, raw }); } }
const pair = () => { const { privateKey, publicKey } = crypto.generateKeyPairSync('ed25519'); return { priv: privateKey, pub: publicKey.export({ format: 'der', type: 'spki' }).subarray(-32).toString('base64') }; };
const PAUSE = pair(), BOT = pair();
const decode = raw => Buffer.from(raw.split('\r\n\r\n')[1].replace(/\r\n/g, ''), 'base64').toString('utf8');
const subjectOf = raw => /Subject: ((?:=\?UTF-8\?B\?[^?]+\?=(?:\r\n )?)+)/.exec(raw)[1].split('\r\n ').map(w => Buffer.from(w.slice(10, -2), 'base64').toString('utf8')).join('');

async function setup() {
  const W = await load(), store = new Map(), sent = [];
  W.WATCH.aliveHourUtc = 24; // no daily "watch alive" email here: it goes out from 13:00 UTC on, and these tests count emails
  const st = { down: false, store };
  const lim = new W.AlertLimiter({ storage: { get: async k => store.get(k), put: async (k, v) => { store.set(k, v); } } });
  const f = async (p, body) => lim.fetch(new Request('https://limiter' + p, body === undefined ? undefined : { method: 'POST', body: JSON.stringify(body) }));
  const limiter = () => ({ take: async b => (await f('/take?b=' + b)).ok, refund: async b => { await f('/refund?b=' + b); }, get: async k => (await f('/get?k=' + k)).json(), put: async (k, v) => { await f('/put?k=' + k, v); }, setPause: async d => { if (st.race) { const g = st.race; st.race = null; await g(); } const r = await f('/pause', d); return r.ok ? { ok: true, resumed: (await r.json()).resumed } : { ok: false }; } });
  const env = { ALERT_SECRET: SECRET, ALERT_TO: 'owner@example.com', ALERT_FROM: 'bot-alerts@afewpools.com', PAUSE_PUBKEY: PAUSE.pub, BOT_PUBKEY: BOT.pub,
    EMAIL: { send: async m => { if (st.down) throw new Error('down'); sent.push({ title: subjectOf(m.raw), body: decode(m.raw) }); } } };
  const deps = { EmailMessage: FakeMsg, limiter };
  const send = (body, signed) => { const text = JSON.stringify({ ...body, sentAt: Date.now() }); const headers = { authorization: 'Bearer ' + SECRET }; if (signed) headers['x-afp-sig'] = crypto.sign(null, Buffer.from('afp-bot:send:' + text), BOT.priv).toString('base64'); return W.handle(new Request('https://w.example/send', { method: 'POST', headers, body: text }), env, deps); };
  let seq = Date.now();
  const decide = async (paused, ahead = 0) => { const s = ++seq + ahead; const r = await W.handle(new Request('https://w.example/pause', { method: 'POST', body: JSON.stringify({ seq: s, paused, sig: crypto.sign(null, Buffer.from(W.pauseMessage(s, paused)), PAUSE.priv).toString('base64') }) }), env, deps); assert.strictEqual(r.status, 200); return s; };
  return { W, store, sent, st, env, deps, limiter, send, decide, cron: now => W.cronCheck(env, deps, now) };
}

test('AB-207: the bot\'s signed notes still go out after someone with the alerts secret used up every other allowance', async () => {
  const { W, sent, send } = await setup();
  for (let i = 0; i <= W.LIMITS.normal.perHour; i++) await send({ kind: 'alert', title: 'junk ' + i });
  for (let i = 0; i <= W.LIMITS.normal.perHour; i++) await send({ kind: 'notes', title: 'forged ' + i });
  assert.strictEqual((await send({ kind: 'notes', title: 'forged' })).status, 429, 'unsigned notes share the normal allowance');
  const r = await send({ kind: 'notes', title: 'Pool: 2 pause or settings notes', body: 'x' }, true);
  assert.strictEqual(r.status, 200);
  assert.match(sent.at(-1).title, /Pool: 2 pause or settings notes/);
  // a flood of signed notes never eats the upgrade allowance or its digest
  for (let i = 0; i < W.LIMITS.notes.perHour + 5; i++) await send({ kind: 'notes', title: 'n' }, true);
  assert.strictEqual((await send({ kind: 'notes', title: 'n' }, true)).status, 429);
  assert.deepStrictEqual(await (await send({ kind: 'upgrade', title: 'ALERT: real' }, true)).json(), { ok: true });
});

test('AB-210: flipping the pause decision many times gives one resume email now, and one more with the count later', async () => {
  const { sent, decide, cron, limiter } = await setup();
  await decide(true);
  for (let i = 0; i < 13; i++) { await decide(false); await decide(true); }
  assert.strictEqual(sent.length, 1);
  assert.match(sent[0].title, /remote pause turned OFF/);
  const last = await decide(false);
  assert.strictEqual(sent.length, 1);
  await limiter().put('beat', { at: Date.now() - 3 * 3600e3, watchOkAt: Date.now() - 3 * 3600e3, failing: [], emails: true, paused: false, version: 'abc' });
  assert.ok((await cron(Date.now())).includes('quiet'), 'the cron\'s own email is not held back');
  const n = sent.length;
  const keys = await cron(Date.now() + 16 * 60e3);
  assert.ok(keys.includes('resumes'));
  assert.strictEqual(sent.length, n + 1);
  assert.match(sent.at(-1).body, /13 such resumes/);
  assert.match(sent.at(-1).body, /resumes trading/);
  assert.ok(sent.at(-1).body.includes(new Date(last).toISOString()));
  assert.ok(!(await cron(Date.now() + 40 * 60e3)).includes('resumes'), 'told once');
});

test('AB-210: a resume email that can\'t be sent, or that is over by the time it is told, is not lost', async () => {
  const { sent, st, decide, cron } = await setup();
  await decide(true);
  st.down = true; await decide(false); st.down = false;
  assert.strictEqual(sent.length, 0);
  await decide(true);
  assert.ok((await cron(Date.now())).includes('resumes'));
  const m = sent.find(x => /for a moment/.test(x.title));
  assert.match(m.body, /newest decision is "paused"/);
});

test('AB-210: resumes that arrive while an email is going out are counted, not lost', async () => {
  const { W, sent, env, deps, decide, store } = await setup();
  await decide(true); await decide(false);
  const real = env.EMAIL.send;
  let once = true;
  await decide(true); await decide(false);
  env.EMAIL.send = async m => { if (once) { once = false; await decide(true); await decide(false); } return real(m); };
  await W.cronCheck(env, deps, Date.now() + 16 * 60e3);
  assert.match(sent.at(-1).body, /remote|resumes trading/);
  assert.strictEqual(store.get('pausemail').total - store.get('pausemail').told, 1, 'the one that came during the send is told next time');
});

test('AB-210: a pause that lands while a "running" decision is being stored: undoing it is a resume, and is emailed', async () => {
  const { sent, st, decide } = await setup();
  await decide(false); sent.length = 0;
  // the owner's pause arrives after the other request read "running already" and before it is stored
  st.race = async () => { await decide(true); };
  await decide(false, 1000);
  assert.strictEqual(sent.length, 0, 'within 15 minutes of the last email: counted');
  const { store } = st;
  assert.strictEqual(store.get('pausemail').total - store.get('pausemail').told, 1);
});

test('AB-210: counting emails never touches the stored pause decision, heartbeat or notes', async () => {
  const { W, store, decide, limiter } = await setup();
  const seq = await decide(false);
  for (const b of Object.keys(W.LIMITS).filter(k => W.LIMITS[k].perHour)) { assert.ok(!W.STORED.has(b), b); await limiter().take(b); await limiter().refund(b); }
  assert.strictEqual(store.get('pause').seq, seq);
  assert.strictEqual(store.get('pause').paused, false);
});

test('AB-210: only the cron check uses the cron\'s allowance', () => {
  const src = fs.readFileSync(FILE, 'utf8');
  const cron = src.slice(src.indexOf('export async function cronCheck('), src.indexOf('export const STORED'));
  assert.match(cron, /take\('system'\)/);
  assert.doesNotMatch(src.replace(cron, ''), /'system'/);
});
