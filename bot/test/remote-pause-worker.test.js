// AB-085 (2026-12-12): the remote pause is a decision signed with the owner's pause.key and kept on the afp-alerts worker.
// The bot checks the signature itself against the public key pinned in config.json. Replaces the GitHub pause.json
// tests (AB-009/024/077): same promises, new source. Fails closed; only a correctly signed "paused": false runs; an
// older decision (lower seq) never lifts a pause, also after a restart; a wrong key, a forged or edited decision is
// ignored; the worker being down keeps the last state for an hour, then pauses. Never contacts GitHub.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const { WorkerPause, pauseMessage, pauseKey, verifyPause, pauseUrlFrom } = require('../src/guard');
const { Bot } = require('../src/bot');
const remote = require('../src/remote-pause');

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'wpause-'));
const URL_P = 'https://afp-alerts.example.workers.dev/pause';
const keys = () => {
  const { publicKey, privateKey } = crypto.generateKeyPairSync('ed25519');
  return { priv: privateKey, pub: publicKey.export({ format: 'der', type: 'spki' }).subarray(-32).toString('base64') };
};
const owner = keys(), other = keys();
const decide = (seq, paused, k = owner) => ({ seq, paused, sig: crypto.sign(null, Buffer.from(pauseMessage(seq, paused)), k.priv).toString('base64') });
const serve = d => { const urls = []; const f = async (u, o) => { urls.push(String(u)); return d === 404 ? { ok: false, status: 404 } : d instanceof Error ? Promise.reject(d) : typeof d === 'number' ? { ok: false, status: d } : { ok: true, status: 200, json: async () => d }; }; f.urls = urls; return f; };
const mk = (opts = {}) => { const p = new WorkerPause(URL_P, owner.pub, 0, { runningMaxMs: Infinity, ...opts }); return p; };

test('starts paused until a good decision is read; a correctly signed "running" decision runs', async () => {
  const p = mk();
  assert.strictEqual(p.paused, true);
  p.fetch = serve(new Error('offline'));
  assert.strictEqual(await p.check(), true, 'unreadable at start: paused');
  p.fetch = serve(404);
  assert.strictEqual(await p.check(), true, 'no decision stored yet: paused');
  p.fetch = serve(decide(1000, false));
  assert.strictEqual(await p.check(), false);
  assert.strictEqual(p.fetch.urls[0], URL_P, 'read from the worker');
  p.fetch = serve(decide(2000, true));
  assert.strictEqual(await p.check(), true, 'a newer signed pause pauses');
  assert.match(p.reason, /paused by your signed decision/);
});

test('forged, edited or wrongly-keyed decisions are ignored (stay paused)', async () => {
  const p = mk();
  p.fetch = serve(decide(1000, false, other));
  assert.strictEqual(await p.check(), true, 'signed with another key');
  assert.match(p.reason, /NOT signed with your pause key/);
  const d = decide(1000, true); d.paused = false;
  p.fetch = serve(d);
  assert.strictEqual(await p.check(), true, 'a "paused" flipped after signing');
  const e = decide(1000, false); e.seq = 5000;
  p.fetch = serve(e);
  assert.strictEqual(await p.check(), true, 'a seq changed after signing');
  for (const bad of [{ seq: 1, paused: 'false', sig: decide(1, false).sig }, { seq: '1', paused: false, sig: decide(1, false).sig }, { seq: 1, paused: false }, { seq: 1, paused: false, sig: 'AAAA' }, null, [], 'x']) {
    p.fetch = serve(bad);
    assert.strictEqual(await p.check(), true, JSON.stringify(bad));
  }
});

test('no public key or no worker address in config.json: always paused, and it says why', async () => {
  const noKey = new WorkerPause(URL_P, '', 0);
  noKey.fetch = serve(decide(1000, false));
  assert.strictEqual(await noKey.check(), true);
  assert.match(noKey.reason, /publicKey/);
  const badKey = new WorkerPause(URL_P, 'not-a-key', 0);
  badKey.fetch = serve(decide(1000, false));
  assert.strictEqual(await badKey.check(), true);
  const noUrl = new WorkerPause('', owner.pub, 0);
  noUrl.fetch = serve(decide(1000, false));
  assert.strictEqual(await noUrl.check(), true);
  assert.match(noUrl.reason, /setup-alerts/);
  assert.strictEqual(noUrl.fetch.urls.length, 0);
});

test('an older decision never lifts a pause (rollback / replay), also in a NEW bot process', async () => {
  const dir = tmp(), stateFile = path.join(dir, 'remote-pause-seen.json');
  const p = mk({ stateFile });
  p.fetch = serve(decide(1000, false));
  assert.strictEqual(await p.check(), false);
  p.fetch = serve(decide(2000, true));
  assert.strictEqual(await p.check(), true);
  p.fetch = serve(decide(1000, false));
  assert.strictEqual(await p.check(), true, 'the old "running" decision replayed: still paused');
  assert.match(p.reason, /older pause decision/);
  const p2 = mk({ stateFile });
  p2.fetch = serve(decide(1000, false));
  assert.strictEqual(await p2.check(), true, 'after a restart the old decision still does not count');
  p2.fetch = serve(decide(3000, false));
  assert.strictEqual(await p2.check(), false, 'a NEWER owner decision resumes');
  assert.deepStrictEqual(JSON.parse(fs.readFileSync(stateFile, 'utf8')), { seq: 3000 });
  // a broken state file is ignored
  fs.writeFileSync(stateFile, '{nope');
  const p3 = mk({ stateFile });
  p3.fetch = serve(decide(1000, false));
  assert.strictEqual(await p3.check(), false);
  // a forged decision with a huge seq is never remembered (it could lock out the owner's real decisions)
  const p4 = mk({ stateFile });
  p4.fetch = serve(decide(9e15, false, other));
  await p4.check();
  p4.fetch = serve(decide(4000, false));
  assert.strictEqual(await p4.check(), false);
});

test('the worker down after a good read: the last state is kept for an hour, then paused', async () => {
  const p = mk();
  p.fetch = serve(decide(1000, false));
  assert.strictEqual(await p.check(), false);
  p.fetch = serve(502);
  assert.strictEqual(await p.check(), false, 'a short outage keeps the last state');
  p.okAt = Date.now() - 61 * 60e3;
  assert.strictEqual(await p.check(), true, 'unreadable for an hour: paused');
  assert.match(p.reason, /can't read the pause decision/);
});

test('the bot builds its remote pause from config.json: the worker next to "alerts", the pinned key; never GitHub', async () => {
  const dir = tmp();
  const base = { mode: 'paper', rpc: [], producerAddress: '1DAHmrQJMAbn4FmMMrew78wPUizjVdbBrd', reserveKoin: 100, lowBalanceKoin: 150, pollMs: 3000,
    vhp: { enabled: false }, loops: { enabled: false }, paper: { startKoin: 1 } };
  const n = { state: {}, async send() { return true; }, dailyDue() { return null; } };
  const bot = new Bot({ ...base, alerts: { url: 'https://afp-alerts.example.workers.dev/send', secret: 's'.repeat(43) }, pause: { publicKey: owner.pub }, github: { repo: 'x/y', token: 't' } },
    { chain: {}, dataDir: dir, notifier: n, stopFile: path.join(dir, 'STOP') });
  assert.ok(bot.remotePause instanceof WorkerPause);
  bot.remotePause.fetch = serve(decide(Date.now(), false));
  assert.strictEqual(await bot.remotePause.check(), false);
  assert.deepStrictEqual(bot.remotePause.fetch.urls, [URL_P]);
  assert.strictEqual(new Bot({ ...base, remotePause: false }, { chain: {}, dataDir: tmp(), notifier: n }).remotePause, null, '"remotePause": false turns it off');
  const src = fs.readFileSync(path.join(__dirname, '..', 'src', 'guard.js'), 'utf8');
  assert.ok(!/api\.github\.com|github\.com\//.test(src), 'guard.js names no GitHub address');
  assert.strictEqual(pauseUrlFrom('https://w.example/send'), 'https://w.example/pause');
  for (const bad of ['http://w.example/send', 'https://w.example/send/x', 'https://w.example/other', '', null]) assert.strictEqual(pauseUrlFrom(bad), '', String(bad));
});

test('pause and worker agree on the signed message; the worker refuses a bad or older decision (AB-085)', async () => {
  const W = await import(require('url').pathToFileURL(path.join(__dirname, '..', '..', 'workers', 'alerts', 'worker.mjs')).href);
  assert.strictEqual(W.pauseMessage(5, true), pauseMessage(5, true));
  assert.strictEqual(await W.verifyPause(owner.pub, decide(5, false)), true);
  assert.strictEqual(verifyPause(pauseKey(owner.pub), decide(5, false)), true);
  assert.strictEqual(await W.verifyPause(owner.pub, decide(5, false, other)), false);
  const store = new Map();
  const lim = new W.AlertLimiter({ storage: { get: async k => store.get(k), put: async (k, v) => { store.set(k, v); } } });
  const limiter = () => ({
    get: async k => (await (await lim.fetch(new Request('https://limiter/get?k=' + k))).json()),
    put: async (k, v) => { await lim.fetch(new Request('https://limiter/put?k=' + k, { method: 'POST', body: JSON.stringify(v) })); },
    setPause: async d => ({ ok: (await lim.fetch(new Request('https://limiter/pause', { method: 'POST', body: JSON.stringify(d) }))).ok }),
  });
  const env = { PAUSE_PUBKEY: owner.pub };
  const deps = { EmailMessage: class {}, limiter };
  const post = d => W.handle(new Request('https://w.example/pause', { method: 'POST', body: JSON.stringify(d) }), env, deps);
  const get = () => W.handle(new Request('https://w.example/pause'), env, deps);
  const T = Date.now();
  assert.strictEqual((await get()).status, 404, 'nothing stored yet');
  assert.strictEqual((await post(decide(T, false, other))).status, 403, 'wrong key');
  assert.strictEqual((await post(decide(T + 3600e3, false))).status, 403, 'far in the future');
  // AB-102: the signing time must be within a minute of the worker clock (either way)
  assert.strictEqual((await post(decide(T + 2 * 60e3, false))).status, 403, 'two minutes ahead');
  const late = await post(decide(T - 2 * 60e3, true));
  assert.strictEqual(late.status, 403, 'two minutes old');
  assert.match((await late.json()).error, /PC clock/);
  assert.strictEqual((await post(decide(T - 2000, true))).status, 200);
  assert.strictEqual((await post(decide(T - 3000, false))).status, 409, 'an older decision is never stored again');
  assert.strictEqual((await post(decide(T - 2000, true))).status, 409, 'nor the same one');
  const r = await (await get()).json();
  assert.deepStrictEqual({ seq: r.seq, paused: r.paused }, { seq: T - 2000, paused: true });
  assert.strictEqual(verifyPause(pauseKey(owner.pub), r), true, 'what the worker serves is exactly what was signed');
  // the limiter refuses a plain put of the pause decision (only the seq-checked route can store it)
  assert.strictEqual((await lim.fetch(new Request('https://limiter/put?k=pause', { method: 'POST', body: '{}' }))).status, 400);
});

test('AB-102: a signed "paused" always replaces a stored "running" one, even one dated later (pausing wins)', async () => {
  const W = await import(require('url').pathToFileURL(path.join(__dirname, '..', '..', 'workers', 'alerts', 'worker.mjs')).href);
  const store = new Map();
  const lim = new W.AlertLimiter({ storage: { get: async k => store.get(k), put: async (k, v) => { store.set(k, v); } } });
  const limiter = () => ({
    get: async k => (await (await lim.fetch(new Request('https://limiter/get?k=' + k))).json()),
    setPause: async d => ({ ok: (await lim.fetch(new Request('https://limiter/pause', { method: 'POST', body: JSON.stringify(d) }))).ok }),
  });
  const env = { PAUSE_PUBKEY: owner.pub }, deps = { EmailMessage: class {}, limiter };
  const post = d => W.handle(new Request('https://w.example/pause', { method: 'POST', body: JSON.stringify(d) }), env, deps);
  const T = Date.now();
  // a stolen pause.key stores "running" dated as far ahead as the worker allows
  assert.strictEqual((await post(decide(T + 55e3, false))).status, 200);
  // the owner's remote-pause-on.bat a moment later still lands
  assert.strictEqual((await post(decide(T, true))).status, 200, 'the owner\'s pause is kept');
  assert.strictEqual((await limiter().get('pause')).paused, true);
  // a "running" decision never replaces a pause unless it is newer
  assert.strictEqual((await post(decide(T - 1000, false))).status, 409);
  // the "running" decision the worker served before (public) can't be posted again to undo the pause
  assert.strictEqual((await post(decide(T + 55e3, false))).status, 409, 'replaying the later-dated "running" decision');
  assert.strictEqual((await limiter().get('pause')).paused, true);
  assert.strictEqual((await post(decide(T + 56e3, false))).status, 200, 'a newer "running" decision resumes as before');
  // and the bot, which saw the later-dated "running" first, still takes the owner's pause (it only ever pauses)
  const p = mk(); p.fetch = serve(decide(T + 55e3, false)); assert.strictEqual(await p.check(), false);
  p.checkedAt = 0; p.fetch = serve(decide(T, true)); assert.strictEqual(await p.check(), true);
});

test('remote-pause.js on/off signs with pause.key, refuses a key that does not match config.json', async () => {
  const dir = tmp();
  fs.writeFileSync(path.join(dir, 'config.json'), JSON.stringify({ alerts: { url: 'https://afp-alerts.example.workers.dev/send' }, pause: { publicKey: owner.pub } }));
  fs.writeFileSync(path.join(dir, 'pause.key'), owner.priv.export({ format: 'pem', type: 'pkcs8' }));
  const posts = [];
  const f = async (u, o) => { if (o.method === 'GET') return { ok: true, headers: { get: () => null } }; posts.push({ u, b: JSON.parse(o.body) }); return { ok: true, text: async () => '' }; };
  const log = console.log; console.log = () => {};
  try {
    assert.strictEqual(await remote.main(['on'], dir, f), 0);
    assert.strictEqual(await remote.main(['off'], dir, f), 0);
    assert.strictEqual(posts[0].u, URL_P);
    assert.deepStrictEqual(posts.map(p => p.b.paused), [true, false]);
    for (const p of posts) assert.strictEqual(verifyPause(pauseKey(owner.pub), p.b), true);
    fs.writeFileSync(path.join(dir, 'pause.key'), other.priv.export({ format: 'pem', type: 'pkcs8' }));
    assert.strictEqual(await remote.main(['on'], dir, f), 1);
    assert.strictEqual(posts.length, 2, 'nothing sent with the wrong key');
    assert.strictEqual(await remote.main(['maybe'], dir, f), 2);
  } finally { console.log = log; }
});

test('the PAUSED hint: an unreachable worker says it resumes by itself; a signed pause says run remote-pause-off.bat', async () => {
  const p = mk();
  p.fetch = serve(new Error('fetch failed'));
  assert.strictEqual(await p.check(), true);
  assert.match(p.reason, /can't read the pause decision from the worker/);
  assert.match(p.resumeHint(), /resumes by itself when the worker is reachable/);
  assert.doesNotMatch(p.resumeHint(), /remote-pause-off/);
  p.fetch = serve(decide(5000, true));
  assert.strictEqual(await p.check(), true);
  assert.match(p.resumeHint(), /run remote-pause-off\.bat/);
  p.fetch = serve(decide(6000, false));
  assert.strictEqual(await p.check(), false, 'resumes by itself once a read works');
  const src = fs.readFileSync(path.join(__dirname, '..', 'src', 'bot.js'), 'utf8');
  assert.match(src, /PAUSED remotely: \$\{this\.remotePause\.reason\}\. \$\{typeof this\.remotePause\.resumeHint === 'function' \? this\.remotePause\.resumeHint\(\)/);
});

test('AB-102: remote-pause.js signs with the worker\'s time when this PC\'s clock is off by more than 30 seconds', async () => {
  const dir = tmp();
  fs.writeFileSync(path.join(dir, 'config.json'), JSON.stringify({ alerts: { url: 'https://afp-alerts.example.workers.dev/send' }, pause: { publicKey: owner.pub } }));
  fs.writeFileSync(path.join(dir, 'pause.key'), owner.priv.export({ format: 'pem', type: 'pkcs8' }));
  const posts = [], logs = [];
  const mkF = offset => async (u, o) => { if (o.method === 'GET') return { ok: true, headers: { get: h => (h === 'date' ? new Date(Date.now() + offset).toUTCString() : null) } }; posts.push(JSON.parse(o.body)); return { ok: true, text: async () => '' }; };
  const log = console.log; console.log = m => logs.push(m);
  try {
    assert.strictEqual(await remote.main(['on'], dir, mkF(5 * 60e3)), 0);
    assert.ok(Math.abs(posts[0].seq - (Date.now() + 5 * 60e3)) < 5000, 'signed with the worker time');
    assert.strictEqual(verifyPause(pauseKey(owner.pub), posts[0]), true);
    assert.ok(logs.some(l => /PC clock is -?\d+ seconds off/.test(l)));
    assert.strictEqual(await remote.main(['off'], dir, mkF(2000)), 0);
    assert.ok(Math.abs(posts[1].seq - Date.now()) < 5000, 'a small difference: the PC time');
  } finally { console.log = log; }
});

// AB-130 (audit 2026-12-18): a "running" decision dated in the future (a lying worker or Cloudflare account) is not
// trusted, is not remembered (the owner's real decisions still land), and never extends running past now + 7 days.
test('AB-130: a future-dated decision counts as paused and is not remembered; the expiry is based on min(seq, now)', async () => {
  const YEAR = 365 * 86400e3, WEEK = 7 * 86400e3;
  const p = mk({ runningMaxMs: WEEK });
  p.fetch = serve(decide(Date.now() + YEAR, false));
  assert.strictEqual(await p.check(), true);
  assert.match(p.reason, /in the future/);
  assert.strictEqual(p.seen, 0, 'not remembered');
  // the owner's real "running" decision of now still runs
  p.checkedAt = 0; p.fetch = serve(decide(Date.now(), false));
  assert.strictEqual(await p.check(), false);
  // a few minutes ahead (clock drift) is fine, and running ends at most 7 days from now
  const q = mk({ runningMaxMs: WEEK });
  q.fetch = serve(decide(Date.now() + 5 * 60e3, false));
  assert.strictEqual(await q.check(), false);
  assert.ok(q.runningUntil <= Date.now() + WEEK + 1000);
});

test('AB-130: remote-pause-off.bat refuses to sign "running" when the worker clock is far off; a pause still goes', async () => {
  const dir = tmp();
  fs.writeFileSync(path.join(dir, 'config.json'), JSON.stringify({ alerts: { url: 'https://afp-alerts.example.workers.dev/send' }, pause: { publicKey: owner.pub } }));
  fs.writeFileSync(path.join(dir, 'pause.key'), owner.priv.export({ format: 'pem', type: 'pkcs8' }));
  const posts = [];
  const ahead = new Date(Date.now() + 365 * 86400e3).toUTCString();
  const f = async (u, o) => { if (o.method === 'GET') return { ok: true, headers: { get: k => (k === 'date' ? ahead : null) } }; posts.push(JSON.parse(o.body)); return { ok: true, text: async () => '' }; };
  const log = console.log; console.log = () => {};
  try {
    assert.strictEqual(await remote.main(['off'], dir, f), 1);
    assert.strictEqual(posts.length, 0, 'no "running" decision signed with a far-off time');
    assert.strictEqual(await remote.main(['on'], dir, f), 0);
    assert.deepStrictEqual(posts.map(p => p.paused), [true]);
  } finally { console.log = log; }
});

test('AB-130 review: a future seq saved before the fix is clamped, so a real decision of now still counts', async () => {
  const dir = tmp(); const f = path.join(dir, 'remote-pause-seen.json');
  fs.writeFileSync(f, JSON.stringify({ seq: Date.now() + 365 * 86400e3 }));
  const p = mk({ stateFile: f });
  assert.ok(p.seen <= Date.now() + 10 * 60e3 + 1000);
  p.fetch = serve(decide(Date.now() + 11 * 60e3 - 60e3, false));
  assert.strictEqual(await p.check(), false);
});

// AB-146 (1) (audit 2026-12-18): the worker emails when a stored pause turns into "running" (from its system allowance)
test('AB-146: a remote resume is emailed at once; a pause, or running again, is not', async () => {
  const W = await import(require('url').pathToFileURL(path.join(__dirname, '..', '..', 'workers', 'alerts', 'worker.mjs')).href);
  const store = new Map();
  const lim = new W.AlertLimiter({ storage: { get: async k => store.get(k), put: async (k, v) => { store.set(k, v); } } });
  const limiter = () => ({
    get: async k => (await (await lim.fetch(new Request('https://limiter/get?k=' + k))).json()),
    setPause: async d => ({ ok: (await lim.fetch(new Request('https://limiter/pause', { method: 'POST', body: JSON.stringify(d) }))).ok }),
    take: async b => (await lim.fetch(new Request('https://limiter/take?b=' + b))).ok,
    refund: async b => (await lim.fetch(new Request('https://limiter/refund?b=' + b))).ok,
  });
  const mails = [];
  const env = { PAUSE_PUBKEY: owner.pub, ALERT_TO: 'owner@example.com', ALERT_FROM: 'bot@example.com', EMAIL: { send: async m => { mails.push(m); } } };
  const deps = { EmailMessage: class { constructor(f, t, raw) { this.raw = raw; } }, limiter };
  const post = d => W.handle(new Request('https://w.example/pause', { method: 'POST', body: JSON.stringify(d) }), env, deps);
  const T = Date.now();
  assert.strictEqual((await post(decide(T - 3000, true))).status, 200);
  assert.strictEqual(mails.length, 0, 'a pause is not emailed here');
  assert.strictEqual((await post(decide(T - 2000, false))).status, 200);
  assert.strictEqual(mails.length, 1);
  assert.match(Buffer.from(mails[0].raw.split('\r\n\r\n')[1].replace(/\r\n/g, ''), 'base64').toString(), /resumes trading/);
  assert.strictEqual((await post(decide(T - 1000, false))).status, 200);
  assert.strictEqual(mails.length, 1, 'running again: no second email');
});

test('AB-146 review: a failing email, allowance or read never stops the decision being stored', async () => {
  const W = await import(require('url').pathToFileURL(path.join(__dirname, '..', '..', 'workers', 'alerts', 'worker.mjs')).href);
  let stored = null;
  const limiter = () => ({
    get: async () => { throw new Error('storage hiccup'); },
    setPause: async d => { stored = d; return { ok: true }; },
    take: async () => { throw new Error('no'); }, refund: async () => true,
  });
  const env = { PAUSE_PUBKEY: owner.pub, ALERT_TO: 'owner@example.com', ALERT_FROM: 'bot@example.com', EMAIL: { send: async () => { throw new Error('mail down'); } } };
  const deps = { EmailMessage: class {}, limiter };
  const r = await W.handle(new Request('https://w.example/pause', { method: 'POST', body: JSON.stringify(decide(Date.now(), false)) }), env, deps);
  assert.strictEqual(r.status, 200);
  assert.strictEqual(stored && stored.paused, false);
});
