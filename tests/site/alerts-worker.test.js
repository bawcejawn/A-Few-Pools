// workers/alerts (2026-12-11): the Cloudflare worker that emails the bot's alerts to one fixed inbox.
// Checks: only POST /send with the right secret, one fixed recipient, header injection impossible, size and rate limits.
const test = require('node:test');
const assert = require('node:assert');
const path = require('path');
const { pathToFileURL } = require('url');
const load = () => import(pathToFileURL(path.join(__dirname, '..', '..', 'workers', 'alerts', 'worker.mjs')).href);

const SECRET = 'x'.repeat(40);
const ENV = () => {
  const sent = [];
  return { sent, ALERT_SECRET: SECRET, ALERT_TO: 'owner@example.com', ALERT_FROM: 'bot-alerts@afewpools.com', EMAIL: { send: async m => { sent.push(m); } } };
};
class FakeMsg { constructor(from, to, raw) { Object.assign(this, { from, to, raw }); } }
const open = () => { const l = { taken: [], refunded: [], take: async b => { l.taken.push(b); return true; }, refund: async b => { l.refunded.push(b); } }; return l; };
const req = (body, { secret = SECRET, method = 'POST', url = 'https://afp-alerts.example.workers.dev/send' } = {}) =>
  new Request(url, { method, headers: { authorization: 'Bearer ' + secret, 'content-type': 'application/json' }, body: method === 'POST' ? JSON.stringify(body) : undefined });
const decode = raw => Buffer.from(raw.split('\r\n\r\n')[1].replace(/\r\n/g, ''), 'base64').toString('utf8');
const subjectOf = raw => /Subject: ((?:=\?UTF-8\?B\?[^?]+\?=(?:\r\n )?)+)/.exec(raw)[1].split('\r\n ').map(w => Buffer.from(w.slice(10, -2), 'base64').toString('utf8')).join('');

test('a good request is emailed to the one fixed inbox, from the fixed sender', async () => {
  const { handle } = await load();
  const env = ENV();
  const r = await handle(req({ kind: 'alert', title: 'Upgrade announced', body: 'Pool upgrade announced.' }), env, { EmailMessage: FakeMsg, limiter: () => open() });
  assert.strictEqual(r.status, 200);
  assert.strictEqual(env.sent.length, 1);
  const m = env.sent[0];
  assert.strictEqual(m.to, 'owner@example.com');
  assert.strictEqual(m.from, 'bot-alerts@afewpools.com');
  assert.match(m.raw, /^From: A Few Pools bot <bot-alerts@afewpools\.com>\r\nTo: <owner@example\.com>\r\nSubject: =\?UTF-8\?B\?/);
  assert.match(decode(m.raw), /^Pool upgrade announced\.\r\n\r\n\(alert, sent by the A Few Pools bot\)/);
  assert.strictEqual(subjectOf(m.raw), '[A Few Pools bot] Upgrade announced');
});

test('wrong or missing secret, a short worker secret, wrong path or method: refused and nothing sent', async () => {
  const { handle } = await load();
  const deps = { EmailMessage: FakeMsg, limiter: () => open() };
  let env = ENV();
  assert.strictEqual((await handle(req({ title: 't' }, { secret: 'y'.repeat(40) }), env, deps)).status, 401);
  assert.strictEqual((await handle(req({ title: 't' }, { secret: '' }), env, deps)).status, 401);
  assert.strictEqual((await handle(req({ title: 't' }, { url: 'https://w.example/other' }), env, deps)).status, 404);
  assert.strictEqual((await handle(req({ title: 't' }, { method: 'GET' }), env, deps)).status, 405);
  env = { ...ENV(), ALERT_SECRET: 'short' };
  assert.strictEqual((await handle(req({ title: 't' }, { secret: 'short' }), env, deps)).status, 401, 'a weak worker secret never works');
  env = { ...ENV(), ALERT_TO: 'a@b.com, evil@x.com' };
  assert.strictEqual((await handle(req({ title: 't' }), env, deps)).status, 500, 'only one plain address');
  assert.strictEqual(env.sent.length, 0);
});

test('no header injection: CR/LF in the title never makes a new header; the body is base64', async () => {
  const { handle } = await load();
  const env = ENV();
  await handle(req({ kind: 'a\r\nBcc: x@y.com', title: 'Hi\r\nBcc: evil@example.com', body: 'line\r\nBcc: evil@example.com' }), env, { EmailMessage: FakeMsg, limiter: () => open() });
  const head = env.sent[0].raw.split('\r\n\r\n')[0];
  assert.ok(!/^Bcc:/mi.test(head), head);
  const fields = head.split('\r\n').filter(l => !l.startsWith(' ')); // folded Subject lines start with a space
  assert.deepStrictEqual(fields.map(l => l.split(':')[0]), ['From', 'To', 'Subject', 'Date', 'Message-ID', 'MIME-Version', 'Content-Type', 'Content-Transfer-Encoding']);
});

test('a long subject is folded into encoded words of at most 66 characters, without splitting a character', async () => {
  const { buildMime } = await load();
  const title = 'Ünïcödé ' + 'é'.repeat(80) + ' 🙂 end';
  const raw = buildMime({ from: 'a@afewpools.com', to: 'b@example.com', subject: title, text: 'x' });
  const words = /Subject: ([\s\S]*?)\r\nDate:/.exec(raw)[1].split('\r\n ');
  assert.ok(words.length > 1);
  for (const w of words) assert.ok(w.length <= 66 && /^=\?UTF-8\?B\?[A-Za-z0-9+/=]+\?=$/.test(w), w);
  assert.strictEqual(subjectOf(raw), title);
});

test('urgent emails (upgrade alerts) use their own allowance; a failed send gives its slot back', async () => {
  const { handle } = await load();
  let env = ENV(), l = open();
  await handle(req({ title: 'u', urgent: true }), env, { EmailMessage: FakeMsg, limiter: () => l });
  await handle(req({ title: 'n' }), env, { EmailMessage: FakeMsg, limiter: () => l });
  await handle(req({ title: 'n', urgent: 'yes' }), env, { EmailMessage: FakeMsg, limiter: () => l });
  assert.deepStrictEqual(l.taken, ['urgent', 'normal', 'normal']);
  env = { ...ENV(), EMAIL: { send: async () => { throw new Error('down'); } } }; l = open();
  await handle(req({ title: 'u', urgent: true }), env, { EmailMessage: FakeMsg, limiter: () => l });
  assert.deepStrictEqual(l.refunded, ['urgent']);
});

test('bad JSON, no title or a huge request is refused; the rate limit says 429 and sends nothing', async () => {
  const { handle } = await load();
  const env = ENV(), deps = { EmailMessage: FakeMsg, limiter: () => open() };
  const bad = new Request('https://w.example/send', { method: 'POST', headers: { authorization: 'Bearer ' + SECRET }, body: '{nope' });
  assert.strictEqual((await handle(bad, env, deps)).status, 400);
  assert.strictEqual((await handle(req({ body: 'no title' }), env, deps)).status, 400);
  const big = new Request('https://w.example/send', { method: 'POST', headers: { authorization: 'Bearer ' + SECRET, 'content-length': '200000' }, body: 'x' });
  assert.strictEqual((await handle(big, env, deps)).status, 413);
  assert.strictEqual((await handle(req({ title: 't' }), env, { EmailMessage: FakeMsg, limiter: () => ({ take: async () => false, refund: async () => {} }) })).status, 429);
  assert.strictEqual(env.sent.length, 0);
});

test('a failed send answers 502 (the bot retries later)', async () => {
  const { handle } = await load();
  const env = { ...ENV(), EMAIL: { send: async () => { throw new Error('destination address not verified'); } } };
  const r = await handle(req({ title: 't' }), env, { EmailMessage: FakeMsg, limiter: () => open() });
  assert.strictEqual(r.status, 502);
  assert.match(await r.text(), /not verified/);
});

test('the limiter: each allowance has its own hour and day caps; a refund gives a slot back', async () => {
  const { AlertLimiter, LIMITS } = await load();
  const store = new Map();
  const lim = new AlertLimiter({ storage: { get: async k => store.get(k), put: async (k, v) => { store.set(k, v); } } });
  const take = b => lim.fetch(new Request('https://limiter/take?b=' + b)).then(r => r.ok);
  let ok = 0;
  for (let i = 0; i < 25; i++) if (await take('normal')) ok++;
  assert.strictEqual(ok, LIMITS.normal.perHour);
  assert.strictEqual(await take('urgent'), true, 'a full normal allowance never blocks an upgrade alert');
  await lim.fetch(new Request('https://limiter/refund?b=normal'));
  assert.strictEqual(await take('normal'), true, 'the refunded slot is usable');
  const s = store.get('urgent');
  store.set('urgent', { ...s, hour: '2000-01-01T00', d: LIMITS.urgent.perDay });
  assert.strictEqual(await take('urgent'), false, 'the day cap holds in a new hour');
});

test('wrangler.toml holds no inbox address and no secret (they are wrangler secrets)', () => {
  const toml = require('fs').readFileSync(path.join(__dirname, '..', '..', 'workers', 'alerts', 'wrangler.toml'), 'utf8');
  const addrs = (toml.match(/[^\s"'<>]+@[A-Za-z0-9-]+\.[A-Za-z.]+/g) || []);
  assert.deepStrictEqual(addrs, ['bot-alerts@afewpools.com']);
  assert.ok(!/ALERT_SECRET\s*=|ALERT_TO\s*=/.test(toml));
});
