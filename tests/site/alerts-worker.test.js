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

// AB-087/084/088 (2026-12-12)
const realLimiter = async () => {
  const { AlertLimiter } = await load();
  const store = new Map();
  const lim = new AlertLimiter({ storage: { get: async k => store.get(k), put: async (k, v) => { store.set(k, v); } } });
  return () => ({
    take: async b => (await lim.fetch(new Request('https://limiter/take?b=' + b))).ok,
    refund: async b => { await lim.fetch(new Request('https://limiter/refund?b=' + b)); },
    get: async k => (await (await lim.fetch(new Request('https://limiter/get?k=' + k))).json()),
    put: async (k, v) => { await lim.fetch(new Request('https://limiter/put?k=' + k, { method: 'POST', body: JSON.stringify(v) })); },
  });
};

test('AB-087: kind "upgrade" uses the urgent allowance; when it is used up, ONE "held back" email an hour still goes out', async () => {
  const { handle, LIMITS } = await load();
  const env = ENV(), limiter = await realLimiter(), deps = { EmailMessage: FakeMsg, limiter };
  for (let i = 0; i < LIMITS.urgent.perHour; i++) assert.strictEqual((await handle(req({ kind: 'upgrade', title: 'junk ' + i }), env, deps)).status, 200);
  const r = await handle(req({ kind: 'upgrade', title: 'ALERT: pool upgrade ANNOUNCED', body: 'real' }), env, deps);
  assert.strictEqual(r.status, 200);
  assert.deepStrictEqual(await r.json(), { ok: true, held: true });
  const last = env.sent[env.sent.length - 1];
  assert.match(subjectOf(last.raw), /Upgrade alerts held back: ALERT: pool upgrade ANNOUNCED/);
  assert.match(decode(last.raw), /Someone may have the alerts secret/);
  assert.strictEqual((await handle(req({ kind: 'upgrade', title: 'more' }), env, deps)).status, 429, 'one held-back email an hour');
  assert.strictEqual(env.sent.length, LIMITS.urgent.perHour + 1);
  // a full normal allowance gets no digest (the bot retries those)
  const env2 = ENV(), deps2 = { EmailMessage: FakeMsg, limiter: await realLimiter() };
  for (let i = 0; i < LIMITS.normal.perHour; i++) await handle(req({ kind: 'alert', title: 'n' + i }), env2, deps2);
  assert.strictEqual((await handle(req({ kind: 'alert', title: 'over' }), env2, deps2)).status, 429);
});

test('AB-087: links to foreign hosts are not mailed as links; the site\'s own and the explorers stay', async () => {
  const { handle, defang } = await load();
  const env = ENV();
  await handle(req({ kind: 'upgrade', title: 'Cancel at https://evil.example/x', body: 'Go to https://evil.example/owner-cancel or www.evil.com or evil.com/x. See https://afewpools.com/pools.html and https://koinosscan.com/tx/0x1. Not https://afewpools.com.evil.io/ nor https://afewpools.com@evil.io/' }), env, { EmailMessage: FakeMsg, limiter: () => open() });
  const text = decode(env.sent[0].raw), subj = subjectOf(env.sent[0].raw);
  assert.doesNotMatch(text + subj, /https?:\/\/evil|www\.evil|evil\.com|evil\.io/i);
  assert.match(text, /https:\/\/afewpools\.com\/pools\.html/);
  assert.match(text, /https:\/\/koinosscan\.com\/tx\/0x1/);
  assert.match(text, /hxxps\[:\]\/\/evil\[\.\]example\/owner-cancel/);
  assert.strictEqual(defang('bot.log and config.json stay readable'), 'bot.log and config.json stay readable');
  // any host, any TLD, wherever it stands; IPv4; broken or other schemes (reviewer cases)
  for (const bad of ['evil.ai/x', 'evil.store/x', '[evil.com]', '*evil.com*', 'x:evil.com/a', '1.2.3.4/x', 'https:/evil.com', 'https:\\\\evil.com', 'mailto:a@evil.com', 'HTTPS://EVIL.EXAMPLE/x', 'xn--80ak6aa92e.com', 'evil.co.uk', 'https://evil.example:8443/a']) {
    const out = defang('see ' + bad + ' now');
    assert.doesNotMatch(out, /(?<!\[)\.(?:ai|store|com|example|uk)\b|\d\.\d+\.\d+\.\d|https?:|mailto:/i, `${bad} -> ${out}`);
  }
  assert.strictEqual(defang('Error: 0.001 KOIN, v1.2.3, 12.5%'), 'Error: 0.001 KOIN, v1.2.3, 12.5%');
  assert.strictEqual(defang('https://afewpools.com:443/x and sub.koinos.io'), 'https://afewpools.com:443/x and sub.koinos.io');
});

// AB-101/102: the bot's alert.key (made by setup-alerts.mjs) and a request signed with it, as bot/src/notify.js does
const BOT = (() => { const { privateKey, publicKey } = require('crypto').generateKeyPairSync('ed25519'); return { priv: privateKey, pub: publicKey.export({ format: 'der', type: 'spki' }).subarray(-32).toString('base64') }; })();
const signedReq = (route, body, { key = BOT.priv, secret = SECRET, sentAt = Date.now(), tamper } = {}) => {
  const text = JSON.stringify({ ...body, sentAt });
  const sig = require('crypto').sign(null, Buffer.from(`afp-bot:${route}:${text}`), key).toString('base64');
  return new Request('https://w.example/' + route, { method: 'POST', headers: { authorization: 'Bearer ' + secret, 'content-type': 'application/json', 'x-afp-sig': sig }, body: tamper ? tamper(text) : text });
};

test('AB-084/102: /beat needs the secret AND the bot\'s signature, keeps only a few fields, never emails', async () => {
  const { handle } = await load();
  const env = { ...ENV(), BOT_PUBKEY: BOT.pub }, limiter = await realLimiter(), deps = { EmailMessage: FakeMsg, limiter };
  const beat = (b, secret) => handle(signedReq('beat', b, { secret }), env, deps);
  assert.strictEqual((await beat({ watchOkAt: 1 }, 'y'.repeat(40))).status, 401);
  assert.strictEqual((await beat({ at: 'x', watchOkAt: '2026-12-12T10:00:00Z', failing: ['Pool', 'x'.repeat(99)], emails: true, paused: 'yes', version: 'abc123<script>', koin: 5, address: '1x' })).status, 200);
  const st = await limiter().get('beat');
  assert.deepStrictEqual(Object.keys(st).sort(), ['at', 'emails', 'failing', 'paused', 'version', 'watchOkAt']);
  assert.strictEqual(st.watchOkAt, Date.parse('2026-12-12T10:00:00Z'));
  assert.strictEqual(st.paused, false);
  assert.strictEqual(st.version, 'abc123c');
  assert.strictEqual(st.failing[1].length, 40);
  assert.strictEqual(env.sent.length, 0);
  assert.strictEqual((await handle(new Request('https://w.example/beat'), env, deps)).status, 405);
});

test('AB-084: the cron emails when the bot goes quiet or its watch is stale (once per 6 h), and a daily "alive" note', async () => {
  const { cronCheck, WATCH } = await load();
  const env = ENV(), limiter = await realLimiter(), deps = { EmailMessage: FakeMsg, limiter };
  const t0 = Date.parse('2026-12-12T08:00:00Z');
  assert.deepStrictEqual(await cronCheck(env, deps, t0), [], 'no heartbeat yet and before the daily hour: nothing');
  await limiter().put('beat', { at: t0, watchOkAt: t0, failing: [], emails: true, paused: false, version: 'abc' });
  assert.deepStrictEqual(await cronCheck(env, deps, t0 + 30 * 60e3), [], 'fresh heartbeat and watch: nothing');
  assert.deepStrictEqual(await cronCheck(env, deps, t0 + WATCH.quietMs + 60e3), ['quiet']);
  assert.match(subjectOf(env.sent[0].raw), /Bot has gone QUIET/);
  assert.deepStrictEqual(await cronCheck(env, deps, t0 + WATCH.quietMs + 31 * 60e3), [], 'not again within 6 hours');
  await limiter().put('beat', { at: t0 + 3 * 3600e3, watchOkAt: t0, failing: ['Baskets'], emails: true, paused: false, version: 'abc' });
  assert.deepStrictEqual(await cronCheck(env, deps, t0 + 3 * 3600e3 + 60e3), ['stale'], 'beats, but the watch has had no good check for 3 h');
  assert.match(decode(env.sent[1].raw), /failing: Baskets/);
  const day = Date.parse('2026-12-12T13:05:00Z');
  await limiter().put('beat', { at: day - 60e3, watchOkAt: day - 60e3, failing: [], emails: true, paused: false, version: 'abc1234' });
  assert.deepStrictEqual(await cronCheck(env, deps, day), ['alive']);
  assert.match(subjectOf(env.sent[2].raw), /Daily check: all OK/);
  assert.deepStrictEqual(await cronCheck(env, deps, day + 30 * 60e3), [], 'once a day');
  assert.deepStrictEqual(await cronCheck(env, deps, day + 24 * 3600e3), ['quiet', 'alive'], 'next day: quiet again (6 h passed) and the daily note');
  // the cron's emails use their own allowance: a caller filling urgent/normal/digest can't touch it
  const src = require('fs').readFileSync(path.join(__dirname, '..', '..', 'workers', 'alerts', 'worker.mjs'), 'utf8');
  assert.match(src, /async scheduled\(/);
  assert.doesNotMatch(src.slice(src.indexOf('export async function handle'), src.indexOf('async function beatRoute')), /'system'/, 'no caller route can use the system allowance');
});

test('AB-088: wrangler is pinned to one exact version with a lockfile and run from node_modules (never npx)', () => {
  const dir = path.join(__dirname, '..', '..', 'workers', 'alerts'), fs = require('fs');
  const pkg = JSON.parse(fs.readFileSync(path.join(dir, 'package.json'), 'utf8'));
  assert.match(pkg.devDependencies.wrangler, /^\d+\.\d+\.\d+$/);
  const lock = JSON.parse(fs.readFileSync(path.join(dir, 'package-lock.json'), 'utf8'));
  assert.strictEqual(lock.packages['node_modules/wrangler'].version, pkg.devDependencies.wrangler);
  assert.match(lock.packages['node_modules/wrangler'].integrity, /^sha512-/);
  const setup = fs.readFileSync(path.join(dir, 'setup-alerts.mjs'), 'utf8'), toml = fs.readFileSync(path.join(dir, 'wrangler.toml'), 'utf8');
  assert.doesNotMatch(setup + toml, /\bnpx\b[^\n]*wrangler(?!\.js)|wrangler@(?!\d+\.\d+\.\d+)/, 'no npx / floating wrangler');
  assert.match(setup, /npm ci --ignore-scripts/);
  assert.match(setup, /node_modules', 'wrangler', 'bin', 'wrangler\.js'/);
});

test('AB-102: a heartbeat with only the alerts secret (unsigned, wrong key, edited, replayed or routed as /send) is refused', async () => {
  const { handle } = await load();
  const other = require('crypto').generateKeyPairSync('ed25519').privateKey;
  const env = { ...ENV(), BOT_PUBKEY: BOT.pub }, limiter = await realLimiter(), deps = { EmailMessage: FakeMsg, limiter };
  const fine = { watchOkAt: Date.now(), emails: true, paused: false, version: 'abc' };
  assert.strictEqual((await handle(req(fine, { url: 'https://w.example/beat' }), env, deps)).status, 401, 'unsigned');
  assert.strictEqual((await handle(signedReq('beat', fine, { key: other }), env, deps)).status, 401, 'another key');
  assert.strictEqual((await handle(signedReq('beat', fine, { tamper: t => t.replace('"paused":false', '"paused":true') }), env, deps)).status, 401, 'edited');
  assert.strictEqual((await handle(signedReq('beat', fine, { sentAt: Date.now() - 10 * 60e3 }), env, deps)).status, 401, 'an old capture');
  const asSend = signedReq('send', fine); // a signature made for /send does not open /beat
  assert.strictEqual((await handle(new Request('https://w.example/beat', { method: 'POST', headers: asSend.headers, body: await asSend.text() }), env, deps)).status, 401);
  assert.strictEqual((await handle(signedReq('beat', fine), { ...env, BOT_PUBKEY: undefined }, deps)).status, 401, 'no BOT_PUBKEY set: refused');
  assert.strictEqual(await limiter().get('beat'), null, 'nothing stored');
  assert.strictEqual((await handle(signedReq('beat', fine), env, deps)).status, 200, 'the real bot');
});

test('AB-101: the bot\'s signed upgrade alerts have their own allowance: a junk flood with the alerts secret can\'t hold them back', async () => {
  const { handle, LIMITS } = await load();
  const env = { ...ENV(), BOT_PUBKEY: BOT.pub }, limiter = await realLimiter(), deps = { EmailMessage: FakeMsg, limiter };
  // whoever has the alerts secret floods kind "upgrade" (unsigned): it fills "urgent" and its one digest
  for (let i = 0; i <= LIMITS.urgent.perHour; i++) await handle(req({ kind: 'upgrade', urgent: true, title: 'junk ' + i, body: 'x' }), env, deps);
  assert.strictEqual((await handle(req({ kind: 'upgrade', urgent: true, title: 'junk more' }), env, deps)).status, 429);
  // the real alert from the bot still goes out, in full (not as a digest)
  const r = await handle(signedReq('send', { kind: 'upgrade', urgent: true, title: 'ALERT: pool contract CODE CHANGED', body: 'real' }), env, deps);
  assert.strictEqual(r.status, 200);
  assert.deepStrictEqual(await r.json(), { ok: true });
  assert.match(subjectOf(env.sent.at(-1).raw), /ALERT: pool contract CODE CHANGED/);
  // a signed alert of another kind gets no upgrade allowance; the signature only counts for kind "upgrade"
  const l = open();
  await handle(signedReq('send', { kind: 'alert', title: 'n' }), env, { EmailMessage: FakeMsg, limiter: () => l });
  await handle(signedReq('send', { kind: 'upgrade', title: 'u' }, { key: require('crypto').generateKeyPairSync('ed25519').privateKey }), env, { EmailMessage: FakeMsg, limiter: () => l });
  await handle(signedReq('send', { kind: 'upgrade', title: 'u' }), env, { EmailMessage: FakeMsg, limiter: () => l });
  assert.deepStrictEqual(l.taken, ['normal', 'urgent', 'upgrade']);
});
