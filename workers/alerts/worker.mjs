// A Few Pools bot alerts by email (moved off GitHub on 2026-12-11, when the GitHub account was suspended).
// Routes (all under https://<this worker>/):
//   POST /send   "Authorization: Bearer <ALERT_SECRET>", { kind, title, body, key, urgent, sentAt }: emails ONE fixed
//                inbox (secret ALERT_TO, a verified Email Routing destination) through Cloudflare's send_email binding.
//                An upgrade alert that also carries the bot's signature (header x-afp-sig, see botSigned) gets its own
//                allowance, "upgrade", which nobody holding only the alerts secret can fill (AB-101).
//   POST /beat   same secret AND the bot's signature (AB-102): the bot's heartbeat (a few fields, never emailed); the
//                cron below notices when it stops. The secret alone can't fake a heartbeat for a dead bot.
//   GET  /pause  the owner's newest SIGNED pause decision { seq, paused, sig } (public: the signature is the lock).
//   POST /pause  a new signed decision. Only kept when the Ed25519 signature checks out against PAUSE_PUBKEY, its seq
//                (the signing time) is within a minute of this worker's clock (AB-102), and its seq is higher than the
//                one stored, so an old "running" decision can never be replayed (AB-085). A "paused" decision also
//                replaces a stored "running" one with a higher seq: pausing always wins (AB-102).
//   cron         every 30 min: emails when the bot has gone quiet or its upgrade watch has stopped working, and once
//                a day a short "the watch is alive" email, so a broken worker is noticed too (AB-084).
//   cron         every 5 min: the contract watch (chain-watch.mjs): reads our contracts on the chain and emails any
//                upgrade announcement, code upload, owner or settings change, also while the bot is off (AB-100).
// Stored (Durable Object): hourly/daily email counters, the last heartbeat, the pause decision, the cron's own notes,
// what the contract watch saw last.
//
// Secrets (set with `wrangler secret put`, never in this repo): ALERT_SECRET, ALERT_TO, PAUSE_PUBKEY and BOT_PUBKEY
// (base64 of 32-byte Ed25519 public keys; the private halves, pause.key and alert.key, stay in the bot folder on Carl's
// PC). Plain variable (wrangler.toml): ALERT_FROM.

import { chainWatch, chainHealth } from './chain-watch.mjs';

// allowances: "upgrade" (upgrade alerts signed with the bot's alert.key: only the bot can use it, AB-101), "urgent"
// (other urgent emails, and upgrade alerts without the bot's signature) and "normal" (everything else), so a flood of
// one kind never blocks another. "digest": when the upgrade or urgent allowance is used up, ONE email an hour still
// goes out saying alerts are being held back (AB-087). "notes": the bot's signed summaries of small changes (AB-207).
// "resume": the resume emails of the /pause route (AB-210). "system": the cron's own emails, which no caller can reach.
// "chain": the contract watch's emails (at most one per run), which no caller can reach either; "switch": its emails
// that hold only pauses, resumes and limits (one that must wait goes out with the next, within the hour).
// Only emails that really went out count.
export const LIMITS = {
  upgrade: { perHour: 30, perDay: 300 }, urgent: { perHour: 20, perDay: 100 }, normal: { perHour: 10, perDay: 50 }, digest: { perHour: 1, perDay: 24 },
  notes: { perHour: 10, perDay: 60 }, resume: { perHour: 4, perDay: 96 }, system: { perHour: 6, perDay: 12 }, chain: { perHour: 12, perDay: 100 }, switch: { perHour: 2, perDay: 48 },
  title: 200, body: 20000,
};
// (a counter is stored under its allowance's name, so no allowance may be called like a STORED value: 'beat', 'pause'...)
const BUCKETS = Object.keys(LIMITS).filter(k => LIMITS[k].perHour);
// cron thresholds
export const WATCH = { quietMs: 2 * 3600e3, staleWatchMs: 2 * 3600e3, repeatMs: 6 * 3600e3, aliveHourUtc: 13 };
// AB-210: at most one resume email in this time; the ones in between are counted and told in the next email (not exported: see the note at BOT_SKEW_MS)
const RESUME_EVERY_MS = 15 * 60e3;

// AB-087: links only to these sites stay clickable in an email; any other address is written so a mail program can't
// turn it into a link (hxxps://evil[.]example/...), because whoever holds the secret writes the whole body
export const LINK_HOSTS = ['afewpools.com', 'koinosscan.com', 'koinosblocks.com', 'koinos.io'];
const hostOk = h => { h = String(h || '').toLowerCase().replace(/\.$/, ''); return LINK_HOSTS.some(a => h === a || h.endsWith('.' + a)); };
// file names the bot writes in its emails (bot.log, config.json, ...): not top-level domains, so no mail program links them
const NOT_TLD = new Set(['log', 'json', 'bat', 'mjs', 'cjs', 'js', 'csv', 'txt', 'key', 'wasm', 'ts', 'html', 'lock', 'tmp']);
const HOSTLIKE = /(?<![\p{L}\p{N}_-])((?:[\p{L}\p{N}](?:[\p{L}\p{N}-]{0,61}[\p{L}\p{N}])?\.)+(\p{L}[\p{L}\p{N}-]*)|\d{1,3}(?:\.\d{1,3}){3})(?![\p{L}\p{N}_-])/gu;
export function defang(text) {
  const keep = [];
  const hold = t => { keep.push(t); return `${keep.length - 1}`; };
  let out = String(text).replace(/[]/g, '')
    // anything with a scheme: only http(s):// to an allowed site stays a link; others lose their "scheme:"
    .replace(/(?<![\p{L}\p{N}+.-])([a-z][a-z0-9+.-]{1,15}):(\/\/|\\\\|\/|\\)?([^\s<>"'`]*)/giu, (m, scheme, sep, rest) => {
      if (!sep && !/@/.test(rest)) return m; // "Error: x", "x:evil.com" (its host is handled below)
      const host = rest.split(/[/\\?#]/)[0];
      if (/^https?$/i.test(scheme) && sep === '//' && !/@/.test(host) && hostOk(host.replace(/:\d+$/, ''))) return hold(m);
      return `${scheme.replace(/^http/i, 'hxxp')}[:]${sep || ''}${rest}`;
    })
    // every other name that looks like a host, wherever it stands, and every IPv4 address
    .replace(HOSTLIKE, (m, host, tld) => (tld && (hostOk(m) || NOT_TLD.has(tld.toLowerCase())) ? m : m.replace(/\./g, '[.]')));
  return out.replace(/(\d+)/g, (m, i) => keep[+i]);
}

const json = (status, obj) => new Response(JSON.stringify(obj), { status, headers: { 'content-type': 'application/json', 'cache-control': 'no-store' } });

// constant-time compare of two strings (same length check leaks only the length)
async function sameSecret(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string' || !a || !b) return false;
  const enc = new TextEncoder();
  const [ha, hb] = await Promise.all([crypto.subtle.digest('SHA-256', enc.encode(a)), crypto.subtle.digest('SHA-256', enc.encode(b))]);
  const x = new Uint8Array(ha), y = new Uint8Array(hb);
  let d = 0; for (let i = 0; i < x.length; i++) d |= x[i] ^ y[i];
  return d === 0;
}

const oneLine = (s, max) => String(s ?? '').replace(/[\r\n\t\0]+/g, ' ').replace(/[^\x20-\x7e -￿]/g, '').trim().slice(0, max);
const isAddr = s => typeof s === 'string' && /^[^\s@<>",;:\\]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}$/.test(s);

// base64 of UTF-8 text, wrapped at 76 characters (RFC 2045)
function b64(text) {
  const bytes = new TextEncoder().encode(text);
  let bin = ''; for (const c of bytes) bin += String.fromCharCode(c);
  return btoa(bin).replace(/.{1,76}/g, '$&\r\n');
}

// RFC 2047 encoded words of at most 66 characters (so even the first line, after "Subject: ", stays under 76), never splitting a character
function encodeSubject(subject) {
  const words = []; let cur = '';
  const enc = t => `=?UTF-8?B?${btoa(String.fromCharCode(...new TextEncoder().encode(t)))}?=`;
  for (const ch of subject) { if (enc(cur + ch).length > 66) { words.push(enc(cur)); cur = ch; } else cur += ch; }
  if (cur || !words.length) words.push(enc(cur));
  return words.join('\r\n ');
}

// a plain-text email: every header value is one line with no CR/LF (no header injection), the body is base64
export function buildMime({ from, to, subject, text, date = new Date(), id = crypto.randomUUID() }) {
  const domain = from.split('@')[1];
  return [
    `From: A Few Pools bot <${from}>`,
    `To: <${to}>`,
    `Subject: ${encodeSubject(subject)}`,
    `Date: ${date.toUTCString()}`,
    `Message-ID: <${id}@${domain}>`,
    'MIME-Version: 1.0',
    'Content-Type: text/plain; charset=UTF-8',
    'Content-Transfer-Encoding: base64',
    '',
    b64(text.replace(/\r?\n/g, '\r\n')),
  ].join('\r\n');
}

const auth = async (request, env) => {
  const a = request.headers.get('authorization') || '';
  const given = a.startsWith('Bearer ') ? a.slice(7) : '';
  return typeof env.ALERT_SECRET === 'string' && env.ALERT_SECRET.length >= 32 && sameSecret(given, env.ALERT_SECRET);
};
async function readJson(request) {
  const len = +request.headers.get('content-length') || 0;
  if (len > 100000) return { error: json(413, { ok: false, error: 'too big' }) };
  try { const text = (await request.text()).slice(0, 100000); const msg = JSON.parse(text); if (msg && typeof msg === 'object') return { msg, text }; } catch (e) {}
  return { error: json(400, { ok: false, error: 'bad json' }) };
}
// AB-101/102: a request really from the bot. The bot signs "afp-bot:<path>:<the exact JSON body>" with alert.key (in the
// bot folder, never in config.json) and sends the signature in the x-afp-sig header; the body's sentAt (ms) must be
// within 5 minutes of this worker's clock, so a captured request can't be replayed later. BOT_PUBKEY not set: false.
// (never export a plain number or text from this file: Cloudflare's runtime then refuses to start in a local run)
const BOT_SKEW_MS = 5 * 60e3;
export const botMessage = (route, text) => `afp-bot:${route}:${text}`;
async function botSigned(request, env, route, msg, text) {
  if (!Number.isSafeInteger(msg.sentAt) || Math.abs(Date.now() - msg.sentAt) > BOT_SKEW_MS) return false;
  return verifyEd25519(env.BOT_PUBKEY, botMessage(route, text), request.headers.get('x-afp-sig'));
}
const setUp = env => isAddr(env.ALERT_TO) && isAddr(env.ALERT_FROM);

// one email to the fixed inbox; the body has its foreign links defanged; a failed send gives the slot back
async function mail(env, deps, lim, bucket, title, text) {
  const raw = buildMime({ from: env.ALERT_FROM, to: env.ALERT_TO, subject: `[A Few Pools bot] ${oneLine(defang(title), LIMITS.title + 40)}`, text: defang(text) });
  try { await env.EMAIL.send(new deps.EmailMessage(env.ALERT_FROM, env.ALERT_TO, raw)); return null; }
  catch (e) { await lim.refund(bucket); return oneLine(e && e.message, 200); }
}

// deps: { EmailMessage, limiter(env) -> { take(bucket), refund(bucket), get(name), put(name, value), setPause(decision) } }
// (tests pass their own; the alert route needs only take and refund)
export async function handle(request, env, deps) {
  const url = new URL(request.url);
  if (url.pathname === '/pause') return pauseRoute(request, env, deps);
  if (url.pathname !== '/send' && url.pathname !== '/beat') return json(404, { ok: false, error: 'not found' });
  if (request.method !== 'POST') return json(405, { ok: false, error: 'POST only' });
  if (!(await auth(request, env))) return json(401, { ok: false, error: 'not allowed' });
  if (url.pathname === '/beat') return beatRoute(request, env, deps);
  if (!setUp(env)) return json(500, { ok: false, error: 'worker not set up (ALERT_TO / ALERT_FROM)' });
  const { msg, text, error } = await readJson(request);
  if (error) return error;
  const kind = oneLine(msg.kind, 40).replace(/[^a-z0-9-]/gi, '') || 'note';
  const title = oneLine(msg.title, LIMITS.title);
  if (!title) return json(400, { ok: false, error: 'no title' });
  const body = String(msg.body ?? '').replace(/\0/g, '').slice(0, LIMITS.body);
  // AB-101: the bot's signed upgrade alerts have their own allowance; whoever holds only the alerts secret lands in "urgent"
  // (the same for the bot's signed "notes", AB-207)
  const bucket = (kind === 'upgrade' || kind === 'notes') && await botSigned(request, env, 'send', msg, text) ? kind
    : msg.urgent === true || kind === 'upgrade' ? 'urgent' : 'normal', lim = deps.limiter(env);
  if (!(await lim.take(bucket))) {
    // AB-087: the upgrade or urgent allowance is used up. One email an hour still gets through and says so, with this
    // alert's title: a flood of junk can delay the upgrade alert's own email, never hide that something is wrong
    if (bucket === 'normal' || bucket === 'notes' || !(await lim.take('digest'))) return json(429, { ok: false, error: 'too many emails this hour or day' });
    const err = await mail(env, deps, lim, 'digest', `Upgrade alerts held back: ${title}`,
      `More than ${LIMITS[bucket].perHour} ${bucket} alerts arrived within an hour, so the rest are being held back. That is not normal: ` +
      (bucket === 'upgrade' ? 'these were signed by the bot itself, so something is changing your contracts again and again (or someone has the bot folder).'
        : 'the bot sends at most a few. Someone may have the alerts secret from config.json.') +
      `\n\nThe alert that was held back:\n${title}\n\n${body}\n\n` +
      'Check your pool, Baskets and lock contracts yourself on https://koinosscan.com now, and look at the bot window. ' +
      'Then make a new alerts secret: run setup-alerts.mjs again and restart the bot.\n');
    if (err) return json(502, { ok: false, error: 'send failed: ' + err });
    return json(200, { ok: true, held: true });
  }
  const err = await mail(env, deps, lim, bucket, title, `${body}\n\n(${kind}, sent by the A Few Pools bot)\n`);
  if (err) return json(502, { ok: false, error: 'send failed: ' + err });
  return json(200, { ok: true });
}

// AB-084: the bot's heartbeat. Only a few plain fields are kept (never balances, addresses or error texts).
async function beatRoute(request, env, deps) {
  const { msg, text, error } = await readJson(request);
  if (error) return error;
  // AB-102: the alerts secret alone (it is in config.json) can't post a heartbeat: a dead bot must not look alive
  if (!(await botSigned(request, env, 'beat', msg, text))) return json(401, { ok: false, error: 'heartbeat not signed with the bot\'s alert.key (run setup-alerts.mjs again, then restart the bot)' });
  const t = v => { const n = typeof v === 'number' ? v : Date.parse(v); return Number.isFinite(n) && n > 0 ? n : null; };
  // AB-222: "last seen" is when the bot SENT it (never later than now), and one that is not newer than the last is not taken
  // again, so a copy of an old heartbeat can't make a bot that stopped look alive. (It still answers ok: a retry is no error.)
  const now = Date.now(), last = await deps.limiter(env).get('beat');
  if (last && last.at >= msg.sentAt) return json(200, { ok: true });
  const beat = {
    at: Math.min(now, msg.sentAt),
    watchOkAt: t(msg.watchOkAt),
    failing: (Array.isArray(msg.failing) ? msg.failing : []).slice(0, 10).map(x => oneLine(x, 40)).filter(Boolean),
    emails: msg.emails === true, paused: msg.paused === true,
    version: oneLine(msg.version, 40).replace(/[^0-9a-f]/gi, ''),
  };
  await deps.limiter(env).put('beat', beat);
  return json(200, { ok: true });
}

// AB-085: the remote pause. The bot reads GET /pause and checks the signature itself with the public key in its
// config.json, so neither this worker nor anyone who reaches it can unpause the bot; this route only keeps the newest
// decision, so the bot sees it.
export const pauseMessage = (seq, paused) => `afp-pause:${seq}:${paused ? 1 : 0}`;
const b64bytes = s => { try { const b = atob(String(s)); return Uint8Array.from(b, c => c.charCodeAt(0)); } catch (e) { return null; } };
async function verifyEd25519(pubB64, message, sigB64) {
  const pub = b64bytes(pubB64), sig = b64bytes(sigB64);
  if (!pub || pub.length !== 32 || !sig || sig.length !== 64) return false;
  try {
    const key = await crypto.subtle.importKey('raw', pub, { name: 'Ed25519' }, false, ['verify']);
    return await crypto.subtle.verify({ name: 'Ed25519' }, key, sig, new TextEncoder().encode(message));
  } catch (e) { return false; }
}
export async function verifyPause(pubB64, d) {
  if (!d || typeof d !== 'object' || !Number.isSafeInteger(d.seq) || d.seq <= 0 || typeof d.paused !== 'boolean' || typeof d.sig !== 'string') return false;
  return verifyEd25519(pubB64, pauseMessage(d.seq, d.paused), d.sig);
}
// AB-102: a decision's seq is the time it was signed; one more than a minute away from this worker's clock is refused,
// so a stolen pause.key can't store a "running" decision dated ahead that would block the owner's next pause
const PAUSE_SKEW_MS = 60e3;
async function pauseRoute(request, env, deps) {
  const lim = deps.limiter(env);
  if (request.method === 'GET') {
    const d = await lim.get('pause');
    return d ? json(200, { ok: true, seq: d.seq, paused: d.paused, sig: d.sig }) : json(404, { ok: false, error: 'no pause decision stored yet' });
  }
  if (request.method !== 'POST') return json(405, { ok: false, error: 'GET or POST only' });
  const { msg, error } = await readJson(request);
  if (error) return error;
  const d = { seq: msg.seq, paused: msg.paused, sig: msg.sig };
  if (!(await verifyPause(env.PAUSE_PUBKEY, d))) return json(403, { ok: false, error: 'bad signature' });
  if (Math.abs(d.seq - Date.now()) > PAUSE_SKEW_MS) return json(403, { ok: false, error: 'the decision\'s time is more than a minute away from the worker clock: set your PC clock right (Windows: Settings > Time > Sync now) and try again' });
  let before = null; if (!d.paused) try { before = await lim.get('pause'); } catch (e) { /* the email is extra: never stop storing */ }
  const r = await lim.setPause(d);
  if (!r.ok) return json(409, { ok: false, error: 'an equal or newer decision is already stored' });
  // AB-146 (1): a resume (paused -> running) is emailed, so a resume by someone holding pause.key is seen at once, not
  // only in the next daily note. The email can't fail the stored decision. Whether this WAS a resume is answered (and
  // counted) by the storage in the same step that stores the decision (AB-210): a pause that lands between two requests
  // can't make one look like "running already". `before` is only for a storage that does not say
  const resumed = r.resumed ?? (!d.paused && (!before || before.paused !== false));
  if (resumed && setUp(env)) {
    try { await resumeMail(env, deps, lim); } catch (e) { /* never undo the decision because an email failed */ }
  }
  return json(200, { ok: true, paused: d.paused });
}

// AB-210: the resume email, from its own "resume" allowance (never the cron's), at most one per RESUME_EVERY_MS. The
// storage counts every resume (`pausemail.total`) in the step that stores it. One that comes sooner, or that finds the
// allowance used up or the send failing, is told by the next resume or the next cron run, in one email that says how
// many there were and what the state is now, so none stays silent.
async function resumeMail(env, deps, lim, { now = Date.now() } = {}) {
  const st = (await lim.get('pausemail')) || {}, waiting = (st.total || 0) - (st.told || 0), last = st.seq || null;
  if (!(waiting > 0)) return false;
  if (st.at && now - st.at < RESUME_EVERY_MS && now >= st.at) return false;
  if (!(await lim.take('resume'))) return false;
  const cur = await lim.get('pause'), running = !!(cur && cur.paused === false);
  const err = await mail(env, deps, lim, 'resume', running ? 'Bot remote pause turned OFF (the bot trades again)' : 'Bot remote pause was turned OFF for a moment (it is paused again now)',
    `A signed "running" decision dated ${last ? new Date(last).toISOString() : 'unknown'} was stored on the worker. ` +
    (waiting > 1 ? `There were ${waiting} such resumes since the last email about it. ` : '') +
    (running ? 'The bot resumes trading within a few minutes.' : 'The newest decision is "paused", so the bot stays stopped.') +
    '\n\nIf you did not run remote-pause-off.bat, run remote-pause-on.bat now and make a new pause key (setup-alerts.mjs).');
  if (err) return false;
  await lim.put('pausemail', { told: st.total, at: now });
  return true;
}

// AB-084: the cron check. Emails (from the "system" allowance no route can reach) when the bot has gone quiet, when its
// upgrade watch has not had a good check for 2 hours, and once a day a short "watch alive" note. If that daily email
// stops coming, the worker itself is broken.
export async function cronCheck(env, deps, now = Date.now()) {
  if (!setUp(env)) return [];
  const lim = deps.limiter(env);
  const beat = await lim.get('beat'), chain = await lim.get('contracts'), watch = chainHealth(chain, now), st = (await lim.get('cron')) || {}, sent = [];
  const ago = t => (t ? `${Math.round((now - t) / 60e3)} minutes ago` : 'never');
  const say = async (key, title, text) => {
    if (key !== 'alive' && st[key] && now - st[key] < WATCH.repeatMs) return;
    if (!(await lim.take('system'))) return;
    if (!(await mail(env, deps, lim, 'system', title, text + '\n\n(sent by the afp-alerts worker\'s own check, every 30 minutes)\n'))) { st[key] = now; sent.push(key); }
  };
  const quiet = !beat || now - beat.at > WATCH.quietMs;
  if (beat && quiet) await say('quiet', 'Bot has gone QUIET', `The bot has not checked in since ${new Date(beat.at).toISOString()} (${ago(beat.at)}). While it is quiet, its own checks of your contracts are off. This worker checks them too, every 5 minutes: ${watch.ok ? '' : 'NOT working, '}${watch.text}. Is the PC on and the bot window open?`);
  else if (beat && !(beat.watchOkAt && now - beat.watchOkAt < WATCH.staleWatchMs))
    await say('stale', 'Upgrade watch is NOT working', `The bot is running, but its upgrade watch last had a good check ${ago(beat.watchOkAt)}` + (beat.failing.length ? ` (failing: ${beat.failing.join(', ')})` : '') + '. Look at the bot window and bot.log.');
  if (chain && !watch.ok) await say('chain', 'Contract watch is NOT working', `This worker could not check your contracts on the chain for over 2 hours (${watch.text}). While the bot is off too, nothing watches them.`);
  // AB-210: resumes that got no email of their own yet
  try { if (await resumeMail(env, deps, lim, { now })) sent.push('resumes'); } catch (e) { /* tried again next run */ }
  const day = new Date(now).toISOString().slice(0, 10);
  if (new Date(now).getUTCHours() >= WATCH.aliveHourUtc && st.aliveDay !== day) {
    await say('alive', `Daily check: ${!beat ? 'no heartbeat yet' : quiet ? 'bot QUIET' : beat.watchOkAt && now - beat.watchOkAt < WATCH.staleWatchMs ? 'all OK' : 'watch NOT OK'}${watch.ok ? '' : chain ? ' for the bot, contract watch NOT OK' : ' (contract watch not started)'}`,
      `Bot last checked in: ${ago(beat && beat.at)}.\nUpgrade watch last good check: ${ago(beat && beat.watchOkAt)}.\nEmails from the bot: ${beat ? (beat.emails ? 'set up' : 'NOT set up') : 'unknown'}.\nRemote pause: ${beat ? (beat.paused ? 'PAUSED' : 'running') : 'unknown'}.\nVersion: ${(beat && beat.version.slice(0, 7)) || 'unknown'}.\nContract watch (this worker, also while the bot is off): ${watch.text}.\n\nThis email comes once a day. If it stops coming, the alerts worker itself is not working.`);
    if (sent.includes('alive')) st.aliveDay = day;
  }
  if (sent.length) await lim.put('cron', st);
  return sent;
}

// the 5-minute cron: one read-only look at our contracts, at most one email (its own allowance)
const CHAIN_CRON = '*/5 * * * *';
export async function chainCheck(env, deps, now = Date.now()) {
  if (!setUp(env)) return null;
  const lim = deps.limiter(env);
  return chainWatch({ fetch: deps.fetch, store: lim, now, mail: async (title, text, small, bucket = small ? 'switch' : 'chain') =>
    await lim.take(bucket) && !(await mail(env, deps, lim, bucket, title, text + '\n\n(sent by the afp-alerts worker\'s own contract watch, every 5 minutes)\n')) });
}

// one counter object for the whole worker: hour and day buckets in UTC, per allowance; plus the heartbeat, the pause
// decision and the cron's notes
export const STORED = new Set(['beat', 'cron', 'pause', 'pausemail', 'contracts']);
export class AlertLimiter {
  constructor(ctx) { this.ctx = ctx; }
  async fetch(request) {
    const u = new URL(request.url);
    if (u.pathname === '/get' || u.pathname === '/put') {
      const k = u.searchParams.get('k');
      if (!STORED.has(k) || k === 'pause' && u.pathname === '/put') return new Response('no', { status: 400 });
      if (u.pathname === '/get') return new Response(JSON.stringify((await this.ctx.storage.get(k)) ?? null));
      let v = await request.json();
      // the resumes counted (total) only change where decisions are stored, below; this only says how many were told
      if (k === 'pausemail') { const c = (await this.ctx.storage.get(k)) || {}; v = { ...c, told: Math.max(c.told || 0, v.told || 0), at: Math.max(c.at || 0, v.at || 0) }; }
      await this.ctx.storage.put(k, v); return new Response('ok');
    }
    if (u.pathname === '/pause') { // only a higher seq replaces the stored decision, or a pause a "running" one (AB-102; checked here, in one place)
      const d = await request.json(), cur = await this.ctx.storage.get('pause');
      // floor: the highest seq ever stored. A pause stored under a later-dated "running" decision keeps that floor, so
      // re-posting the (public) "running" decision can't undo the pause; only a newer one can
      const floor = cur ? Math.max(cur.floor ?? cur.seq, cur.seq) : 0;
      if (cur && !(d.seq > floor) && !(d.paused === true && cur.paused === false)) return new Response('no', { status: 409 });
      await this.ctx.storage.put('pause', { seq: d.seq, paused: d.paused, sig: d.sig, floor: Math.max(floor, d.seq) });
      const resumed = d.paused === false && (!cur || cur.paused !== false);
      if (resumed) { const c = (await this.ctx.storage.get('pausemail')) || {}; await this.ctx.storage.put('pausemail', { ...c, total: (c.total || 0) + 1, seq: d.seq }); }
      return new Response(JSON.stringify({ resumed }));
    }
    const b = u.searchParams.get('b'), bucket = BUCKETS.includes(b) ? b : 'normal', lim = LIMITS[bucket];
    const now = new Date(), hour = now.toISOString().slice(0, 13), day = hour.slice(0, 10);
    const s = (await this.ctx.storage.get(bucket)) || {};
    const h = s.hour === hour ? s.h : 0, d = s.day === day ? s.d : 0;
    if (u.pathname === '/refund') { await this.ctx.storage.put(bucket, { hour, h: Math.max(0, h - 1), day, d: Math.max(0, d - 1) }); return new Response('ok'); }
    if (h >= lim.perHour || d >= lim.perDay) return new Response('no', { status: 429 });
    await this.ctx.storage.put(bucket, { hour, h: h + 1, day, d: d + 1 });
    return new Response('ok');
  }
}

const doLimiter = env => {
  const stub = () => env.LIMITER.get(env.LIMITER.idFromName('all'));
  const post = (p, v) => stub().fetch(`https://limiter${p}`, { method: 'POST', body: JSON.stringify(v) });
  return {
    take: async b => (await stub().fetch(`https://limiter/take?b=${b}`)).ok,
    refund: async b => { try { await stub().fetch(`https://limiter/refund?b=${b}`); } catch (e) {} },
    get: async k => (await stub().fetch(`https://limiter/get?k=${k}`)).json(),
    put: async (k, v) => { await post(`/put?k=${k}`, v); },
    setPause: async d => { const r = await post('/pause', d); return r.ok ? { ok: true, resumed: (await r.json()).resumed } : { ok: false }; },
  };
};

export default {
  async fetch(request, env) {
    const { EmailMessage } = await import('cloudflare:email');
    return handle(request, env, { EmailMessage, limiter: doLimiter });
  },
  async scheduled(event, env, ctx) {
    const { EmailMessage } = await import('cloudflare:email');
    const now = event.scheduledTime || Date.now();
    if (event.cron === CHAIN_CRON) ctx.waitUntil(chainCheck(env, { EmailMessage, limiter: doLimiter, fetch: (...a) => fetch(...a) }, now));
    else ctx.waitUntil(cronCheck(env, { EmailMessage, limiter: doLimiter }, now));
  },
};
