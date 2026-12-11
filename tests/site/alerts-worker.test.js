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
const open = () => ({ take: async () => true });
const req = (body, { secret = SECRET, method = 'POST', url = 'https://afp-alerts.example.workers.dev/send' } = {}) =>
  new Request(url, { method, headers: { authorization: 'Bearer ' + secret, 'content-type': 'application/json' }, body: method === 'POST' ? JSON.stringify(body) : undefined });
const decode = raw => Buffer.from(raw.split('\r\n\r\n')[1].replace(/\r\n/g, ''), 'base64').toString('utf8');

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
  assert.match(decode(m.raw), /^Pool upgrade announced\.\n\n\(alert, sent by the A Few Pools bot\)/);
  const subj = /Subject: =\?UTF-8\?B\?([^?]+)\?=/.exec(m.raw)[1];
  assert.strictEqual(Buffer.from(subj, 'base64').toString('utf8'), '[A Few Pools bot] Upgrade announced');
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
  assert.strictEqual(head.split('\r\n').length, 8);
});

test('bad JSON, no title or a huge request is refused; the rate limit says 429 and sends nothing', async () => {
  const { handle } = await load();
  const env = ENV(), deps = { EmailMessage: FakeMsg, limiter: () => open() };
  const bad = new Request('https://w.example/send', { method: 'POST', headers: { authorization: 'Bearer ' + SECRET }, body: '{nope' });
  assert.strictEqual((await handle(bad, env, deps)).status, 400);
  assert.strictEqual((await handle(req({ body: 'no title' }), env, deps)).status, 400);
  const big = new Request('https://w.example/send', { method: 'POST', headers: { authorization: 'Bearer ' + SECRET, 'content-length': '200000' }, body: 'x' });
  assert.strictEqual((await handle(big, env, deps)).status, 413);
  assert.strictEqual((await handle(req({ title: 't' }), env, { EmailMessage: FakeMsg, limiter: () => ({ take: async () => false }) })).status, 429);
  assert.strictEqual(env.sent.length, 0);
});

test('a failed send answers 502 (the bot retries later)', async () => {
  const { handle } = await load();
  const env = { ...ENV(), EMAIL: { send: async () => { throw new Error('destination address not verified'); } } };
  const r = await handle(req({ title: 't' }), env, { EmailMessage: FakeMsg, limiter: () => open() });
  assert.strictEqual(r.status, 502);
  assert.match(await r.text(), /not verified/);
});

test('the limiter allows 20 an hour and 100 a day', async () => {
  const { AlertLimiter, LIMITS } = await load();
  const store = new Map();
  const lim = new AlertLimiter({ storage: { get: async k => store.get(k), put: async (k, v) => { store.set(k, v); } } });
  let ok = 0;
  for (let i = 0; i < 25; i++) if ((await lim.fetch()).ok) ok++;
  assert.strictEqual(ok, LIMITS.perHour);
  const s = store.get('c');
  store.set('c', { ...s, hour: '2000-01-01T00', d: LIMITS.perDay });
  assert.strictEqual((await lim.fetch()).ok, false, 'the day cap holds in a new hour');
});

test('wrangler.toml holds no inbox address and no secret (they are wrangler secrets)', () => {
  const toml = require('fs').readFileSync(path.join(__dirname, '..', '..', 'workers', 'alerts', 'wrangler.toml'), 'utf8');
  const addrs = (toml.match(/[^\s"'<>]+@[A-Za-z0-9-]+\.[A-Za-z.]+/g) || []);
  assert.deepStrictEqual(addrs, ['bot-alerts@afewpools.com']);
  assert.ok(!/ALERT_SECRET\s*=|ALERT_TO\s*=/.test(toml));
});
