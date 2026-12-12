// A Few Pools bot alerts by email (moved off GitHub on 2026-12-11, when the GitHub account was suspended).
// Routes (all under https://<this worker>/):
//   POST /send   "Authorization: Bearer <ALERT_SECRET>", { kind, title, body, key, urgent }: emails ONE fixed inbox
//                (secret ALERT_TO, a verified Email Routing destination) through Cloudflare's send_email binding.
//   POST /beat   same secret, the bot's heartbeat (a few fields, never emailed): the cron below notices when it stops.
//   GET  /pause  the owner's newest SIGNED pause decision { seq, paused, sig } (public: the signature is the lock).
//   POST /pause  a new signed decision. Only kept when the Ed25519 signature checks out against PAUSE_PUBKEY and its
//                seq is higher than the one stored, so an old "running" decision can never be replayed (AB-085).
//   cron         every 30 min: emails when the bot has gone quiet or its upgrade watch has stopped working, and once
//                a day a short "the watch is alive" email, so a broken worker is noticed too (AB-084).
// Stored (Durable Object): hourly/daily email counters, the last heartbeat, the pause decision, the cron's own notes.
//
// Secrets (set with `wrangler secret put`, never in this repo): ALERT_SECRET, ALERT_TO, PAUSE_PUBKEY (base64 of the
// 32-byte Ed25519 public key; the private half stays on Carl's PC). Plain variable (wrangler.toml): ALERT_FROM.

// allowances: "urgent" (the bot's upgrade alerts) and "normal" (everything else), so a flood of one kind never
// blocks the other. "digest": when the urgent allowance is used up, ONE email an hour still goes out saying alerts are
// being held back (AB-087: a leaked secret can't silence the upgrade alert by filling the urgent allowance with junk).
// "system": the cron's own emails, which no caller can reach. Only emails that really went out count.
export const LIMITS = {
  urgent: { perHour: 20, perDay: 100 }, normal: { perHour: 10, perDay: 50 }, digest: { perHour: 1, perDay: 24 }, system: { perHour: 6, perDay: 12 },
  title: 200, body: 20000,
};
const BUCKETS = Object.keys(LIMITS).filter(k => LIMITS[k].perHour);
// cron thresholds
export const WATCH = { quietMs: 2 * 3600e3, staleWatchMs: 2 * 3600e3, repeatMs: 6 * 3600e3, aliveHourUtc: 13 };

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
  try { const msg = JSON.parse((await request.text()).slice(0, 100000)); if (msg && typeof msg === 'object') return { msg }; } catch (e) {}
  return { error: json(400, { ok: false, error: 'bad json' }) };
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
  const { msg, error } = await readJson(request);
  if (error) return error;
  const kind = oneLine(msg.kind, 40).replace(/[^a-z0-9-]/gi, '') || 'note';
  const title = oneLine(msg.title, LIMITS.title);
  if (!title) return json(400, { ok: false, error: 'no title' });
  const body = String(msg.body ?? '').replace(/\0/g, '').slice(0, LIMITS.body);
  const bucket = msg.urgent === true || kind === 'upgrade' ? 'urgent' : 'normal', lim = deps.limiter(env);
  if (!(await lim.take(bucket))) {
    // AB-087: the urgent allowance is used up. One email an hour still gets through and says so, with this alert's
    // title: a flood of junk can delay the upgrade alert's own email, never hide that something is wrong
    if (bucket !== 'urgent' || !(await lim.take('digest'))) return json(429, { ok: false, error: 'too many emails this hour or day' });
    const err = await mail(env, deps, lim, 'digest', `Upgrade alerts held back: ${title}`,
      `More than ${LIMITS.urgent.perHour} urgent alerts arrived within an hour, so the rest are being held back. That is not normal: ` +
      `the bot sends at most a few. Someone may have the alerts secret from config.json.\n\nThe alert that was held back:\n${title}\n\n${body}\n\n` +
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
  const { msg, error } = await readJson(request);
  if (error) return error;
  const t = v => { const n = typeof v === 'number' ? v : Date.parse(v); return Number.isFinite(n) && n > 0 ? n : null; };
  const beat = {
    at: Date.now(),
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
export async function verifyPause(pubB64, d) {
  if (!d || typeof d !== 'object' || !Number.isSafeInteger(d.seq) || d.seq <= 0 || typeof d.paused !== 'boolean' || typeof d.sig !== 'string') return false;
  const pub = b64bytes(pubB64), sig = b64bytes(d.sig);
  if (!pub || pub.length !== 32 || !sig || sig.length !== 64) return false;
  try {
    const key = await crypto.subtle.importKey('raw', pub, { name: 'Ed25519' }, false, ['verify']);
    return await crypto.subtle.verify({ name: 'Ed25519' }, key, sig, new TextEncoder().encode(pauseMessage(d.seq, d.paused)));
  } catch (e) { return false; }
}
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
  // a decision more than 10 minutes in the future is refused (a wrong PC clock would block every later decision)
  if (!(await verifyPause(env.PAUSE_PUBKEY, d)) || d.seq > Date.now() + 600e3) return json(403, { ok: false, error: 'bad signature' });
  const r = await lim.setPause(d);
  return r.ok ? json(200, { ok: true, paused: d.paused }) : json(409, { ok: false, error: 'an equal or newer decision is already stored' });
}

// AB-084: the cron check. Emails (from the "system" allowance no caller can reach) when the bot has gone quiet, when its
// upgrade watch has not had a good check for 2 hours, and once a day a short "watch alive" note. If that daily email
// stops coming, the worker itself is broken.
export async function cronCheck(env, deps, now = Date.now()) {
  if (!setUp(env)) return [];
  const lim = deps.limiter(env);
  const beat = await lim.get('beat'), st = (await lim.get('cron')) || {}, sent = [];
  const ago = t => (t ? `${Math.round((now - t) / 60e3)} minutes ago` : 'never');
  const say = async (key, title, text) => {
    if (key !== 'alive' && st[key] && now - st[key] < WATCH.repeatMs) return;
    if (!(await lim.take('system'))) return;
    if (!(await mail(env, deps, lim, 'system', title, text + '\n\n(sent by the afp-alerts worker\'s own check, every 30 minutes)\n'))) { st[key] = now; sent.push(key); }
  };
  const quiet = !beat || now - beat.at > WATCH.quietMs;
  if (beat && quiet) await say('quiet', 'Bot has gone QUIET', `The bot has not checked in since ${new Date(beat.at).toISOString()} (${ago(beat.at)}). While it is quiet, nothing watches your contracts for upgrades. Is the PC on and the bot window open?`);
  else if (beat && !(beat.watchOkAt && now - beat.watchOkAt < WATCH.staleWatchMs))
    await say('stale', 'Upgrade watch is NOT working', `The bot is running, but its upgrade watch last had a good check ${ago(beat.watchOkAt)}` + (beat.failing.length ? ` (failing: ${beat.failing.join(', ')})` : '') + '. Look at the bot window and bot.log.');
  const day = new Date(now).toISOString().slice(0, 10);
  if (new Date(now).getUTCHours() >= WATCH.aliveHourUtc && st.aliveDay !== day) {
    await say('alive', `Daily check: ${!beat ? 'no heartbeat yet' : quiet ? 'bot QUIET' : beat.watchOkAt && now - beat.watchOkAt < WATCH.staleWatchMs ? 'all OK' : 'watch NOT OK'}`,
      `Bot last checked in: ${ago(beat && beat.at)}.\nUpgrade watch last good check: ${ago(beat && beat.watchOkAt)}.\nEmails from the bot: ${beat ? (beat.emails ? 'set up' : 'NOT set up') : 'unknown'}.\nRemote pause: ${beat ? (beat.paused ? 'PAUSED' : 'running') : 'unknown'}.\nVersion: ${(beat && beat.version.slice(0, 7)) || 'unknown'}.\n\nThis email comes once a day. If it stops coming, the alerts worker itself is not working.`);
    if (sent.includes('alive')) st.aliveDay = day;
  }
  if (sent.length) await lim.put('cron', st);
  return sent;
}

// one counter object for the whole worker: hour and day buckets in UTC, per allowance; plus the heartbeat, the pause
// decision and the cron's notes
const STORED = new Set(['beat', 'cron', 'pause']);
export class AlertLimiter {
  constructor(ctx) { this.ctx = ctx; }
  async fetch(request) {
    const u = new URL(request.url);
    if (u.pathname === '/get' || u.pathname === '/put') {
      const k = u.searchParams.get('k');
      if (!STORED.has(k) || k === 'pause' && u.pathname === '/put') return new Response('no', { status: 400 });
      if (u.pathname === '/get') return new Response(JSON.stringify((await this.ctx.storage.get(k)) ?? null));
      await this.ctx.storage.put(k, await request.json()); return new Response('ok');
    }
    if (u.pathname === '/pause') { // only a higher seq replaces the stored decision (checked here, in one place)
      const d = await request.json(), cur = await this.ctx.storage.get('pause');
      if (cur && !(d.seq > cur.seq)) return new Response('no', { status: 409 });
      await this.ctx.storage.put('pause', { seq: d.seq, paused: d.paused, sig: d.sig }); return new Response('ok');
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
    setPause: async d => ({ ok: (await post('/pause', d)).ok }),
  };
};

export default {
  async fetch(request, env) {
    const { EmailMessage } = await import('cloudflare:email');
    return handle(request, env, { EmailMessage, limiter: doLimiter });
  },
  async scheduled(event, env, ctx) {
    const { EmailMessage } = await import('cloudflare:email');
    ctx.waitUntil(cronCheck(env, { EmailMessage, limiter: doLimiter }, event.scheduledTime || Date.now()));
  },
};
