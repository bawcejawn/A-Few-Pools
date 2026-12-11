// 2026-12-11: the bot's emails go through the afp-alerts Cloudflare worker (config.json "alerts": url + secret)
// now that the GitHub route is dead. The worker route wins when it is set; a bad url or short secret is ignored.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');
const { Notifier } = require('../src/notify');

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'alerts-route-'));
const SECRET = 's'.repeat(43);
const URL_OK = 'https://afp-alerts.example.workers.dev/send';

test('with url + secret the email is POSTed to the worker (bearer secret, JSON), never to GitHub', async () => {
  const n = new Notifier({ alerts: { url: URL_OK, secret: SECRET }, github: { token: 'old' } }, () => {}, tmp());
  const calls = [];
  n.fetch = async (url, opts) => { calls.push({ url, opts }); return { ok: true }; };
  assert.strictEqual(n.canEmail, true);
  assert.strictEqual(n.route, 'email worker');
  assert.strictEqual(await n.send('alert', 'k1', 'Upgrade announced', 'body text', 0, { publicKey: 'neutral' }), true);
  assert.strictEqual(calls.length, 1);
  assert.strictEqual(calls[0].url, URL_OK);
  assert.strictEqual(calls[0].opts.method, 'POST');
  assert.strictEqual(calls[0].opts.headers.authorization, 'Bearer ' + SECRET);
  assert.deepStrictEqual(JSON.parse(calls[0].opts.body), { kind: 'alert', title: 'Upgrade announced', body: 'body text', key: 'neutral', urgent: false });
  await n.send('alert', 'upgrade:pool:announce:1', 'Pool upgrade announced', 'b', 0);
  assert.strictEqual(JSON.parse(calls[1].opts.body).urgent, true, 'upgrade alerts use the urgent allowance');
  assert.ok(calls[0].opts.signal, 'a timeout, so a stuck request never holds the bot');
});

test('the heartbeat (a status record every few minutes) is never emailed on the worker route', async () => {
  const n = new Notifier({ alerts: { url: URL_OK, secret: SECRET } }, () => {}, tmp());
  let calls = 0; n.fetch = async () => { calls++; return { ok: true }; };
  for (let i = 0; i < 5; i++) assert.strictEqual(await n.send('heartbeat', 'hb', 'heartbeat', '{}', 0, { quiet: true }), false);
  assert.strictEqual(calls, 0);
});

test('a wrong secret (HTTP 401) says plainly what to do', async () => {
  const logs = [];
  const n = new Notifier({ alerts: { url: URL_OK, secret: SECRET } }, m => logs.push(m), tmp());
  n.fetch = async () => ({ ok: false, status: 401 });
  await n.send('alert', 'k', 'T', 'b', 0);
  assert.match(logs.join('\n'), /HTTP 401 - the alerts secret in config\.json does not match the worker: run workers\/alerts\/setup-alerts\.mjs again, then restart the bot/);
});

test('a worker failure is logged with the route and retried later, like the GitHub route', async () => {
  const logs = [];
  const n = new Notifier({ alerts: { url: URL_OK, secret: SECRET } }, m => logs.push(m), tmp());
  n.fetch = async () => ({ ok: false, status: 429 });
  assert.strictEqual(await n.send('alert', 'k', 'T', 'b', 3600e3), false);
  assert.match(logs.join('\n'), /email failed \(email worker\): HTTP 429/);
  assert.ok(n.state['f:k'] && !n.state['k:k']);
});

test('a bad worker url (not https, not /send) or a short secret is ignored: no route unless a GitHub token is set', () => {
  for (const alerts of [{ url: 'http://afp-alerts.example.workers.dev/send', secret: SECRET }, { url: 'https://afp-alerts.example.workers.dev/', secret: SECRET },
    { url: 'https://a b/send', secret: SECRET }, { url: URL_OK, secret: 'short' }, { url: URL_OK }, {}]) {
    const n = new Notifier({ alerts }, () => {}, tmp());
    n.token = '';
    assert.strictEqual(n.canEmail, false, JSON.stringify(alerts));
    assert.strictEqual(n.route, 'none');
  }
});

test('a live bot with the worker route set passes the email check at start (it fails later only on the missing key)', () => {
  const dir = tmp(), cfgFile = path.join(dir, 'config.json');
  fs.writeFileSync(cfgFile, JSON.stringify({ mode: 'live', producerAddress: '1DAHmrQJMAbn4FmMMrew78wPUizjVdbBrd', rpc: ['http://127.0.0.1:1'], github: {}, alerts: { url: URL_OK, secret: SECRET }, keyFile: path.join(dir, 'none.key') }));
  const env = { ...process.env }; delete env.GITHUB_TOKEN; delete env.GH_TOKEN;
  const r = spawnSync(process.execPath, [path.join(__dirname, '..', 'src', 'index.js'), '--config', cfgFile], { env, encoding: 'utf8', timeout: 8000 });
  assert.ok(!/No email route/.test(r.stderr + r.stdout), r.stderr + r.stdout);
  assert.match(r.stderr, /Live mode needs the bot key/, 'it got past the email check');
});
