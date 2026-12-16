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
  const { sentAt, ...sent0 } = JSON.parse(calls[0].opts.body);
  assert.deepStrictEqual(sent0, { kind: 'alert', title: 'Upgrade announced', body: 'body text', key: 'neutral', urgent: false });
  assert.ok(Math.abs(sentAt - Date.now()) < 60e3, 'sentAt: the time it was sent (the worker refuses old replays)');
  await n.send('alert', 'upgrade:pool:announce:1', 'Pool upgrade announced', 'b', 0);
  assert.strictEqual(JSON.parse(calls[1].opts.body).urgent, true, 'upgrade alerts use the urgent allowance');
  assert.ok(calls[0].opts.signal, 'a timeout, so a stuck request never holds the bot');
});

test('the heartbeat goes to the worker\'s /beat (never /send, so never an email), with only the fields its cron needs (AB-084)', async () => {
  const n = new Notifier({ alerts: { url: URL_OK, secret: SECRET } }, () => {}, tmp());
  const calls = []; n.fetch = async (url, opts) => { calls.push({ url, opts }); return { ok: true }; };
  const status = { at: '2026-12-12T10:00:00.000Z', paused: false, koin: 123456, address: '1Bot', version: { commit: 'abc1234def' },
    upgradeWatch: { emails: true, lastGoodCheck: '2026-12-12T09:55:00.000Z', failing: ['Baskets'], watching: ['Pool'] } };
  for (let i = 0; i < 3; i++) assert.strictEqual(await n.send('heartbeat', 'hb', 'heartbeat', JSON.stringify(status), 0, { quiet: true }), true);
  assert.strictEqual(calls.length, 3, 'every heartbeat is sent (no per-key limit)');
  assert.strictEqual(calls[0].url, 'https://afp-alerts.example.workers.dev/beat');
  assert.strictEqual(calls[0].opts.headers.authorization, 'Bearer ' + SECRET);
  assert.ok(calls[0].opts.signal);
  const { sentAt: _s, ...beat0 } = JSON.parse(calls[0].opts.body);
  assert.deepStrictEqual(beat0, { at: status.at, watchOkAt: '2026-12-12T09:55:00.000Z', failing: ['Baskets'], emails: true, paused: false, version: 'abc1234def' });
  // no route: nothing leaves the PC
  const none = new Notifier({}, () => {}, tmp()); let c2 = 0; none.fetch = async () => { c2++; return { ok: true }; };
  assert.strictEqual(await none.send('heartbeat', 'hb', 'heartbeat', '{}', 0, { quiet: true }), false);
  assert.strictEqual(c2, 0);
});

test('upgrade alerts are sent as kind "upgrade" so the worker gives them the urgent allowance by kind (AB-087)', async () => {
  const n = new Notifier({ alerts: { url: URL_OK, secret: SECRET } }, () => {}, tmp());
  const bodies = []; n.fetch = async (url, opts) => { bodies.push(JSON.parse(opts.body)); return { ok: true }; };
  await n.send('alert', 'upgrade-watch-broken', 'Pool upgrade watch is NOT working', 'b');
  await n.send('alert', 'vhp-edge', 'VHP gap', 'b');
  assert.deepStrictEqual(bodies.map(b => [b.kind, b.urgent]), [['upgrade', true], ['alert', false]]);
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

test('AB-101/102: with alert.key in the bot folder, heartbeats and alerts carry the bot\'s signature of the exact body', async () => {
  const crypto = require('crypto');
  const dir = tmp(), keyFile = path.join(dir, 'alert.key');
  const { privateKey, publicKey } = crypto.generateKeyPairSync('ed25519');
  const logs = [];
  const n = new Notifier({ alerts: { url: URL_OK, secret: SECRET } }, m => logs.push(m), tmp(), { keyFile });
  const calls = []; n.fetch = async (url, opts) => { calls.push({ url, opts }); return { ok: true }; };
  // no key yet: sent unsigned, and the log says what to do (once a day)
  await n.send('alert', 'upgrade:x', 'Pool CODE CHANGED', 'b');
  await n.send('heartbeat', 'hb', 'heartbeat', '{}', 0, { quiet: true });
  assert.ok(!calls[0].opts.headers['x-afp-sig'] && !calls[1].opts.headers['x-afp-sig']);
  assert.strictEqual(logs.filter(l => /alert\.key is missing.*setup-alerts\.mjs/.test(l)).length, 1);
  // the key appears (setup-alerts.mjs made it): used from the next send on, no restart
  fs.writeFileSync(keyFile, privateKey.export({ format: 'pem', type: 'pkcs8' }));
  await n.send('alert', 'upgrade:y', 'Pool CODE CHANGED', 'b');
  await n.send('heartbeat', 'hb', 'heartbeat', '{}', 0, { quiet: true });
  for (const [c, route] of [[calls[2], 'send'], [calls[3], 'beat']]) {
    const sig = Buffer.from(c.opts.headers['x-afp-sig'], 'base64');
    assert.strictEqual(crypto.verify(null, Buffer.from(`afp-bot:${route}:${c.opts.body}`), publicKey, sig), true, route);
    assert.strictEqual(crypto.verify(null, Buffer.from(`afp-bot:${route === 'send' ? 'beat' : 'send'}:${c.opts.body}`), publicKey, sig), false, 'bound to its route');
    assert.ok(Number.isSafeInteger(JSON.parse(c.opts.body).sentAt));
  }
  assert.ok(!JSON.stringify(calls).includes('PRIVATE KEY'), 'the key itself never leaves the PC');
});
