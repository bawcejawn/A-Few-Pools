// A Few Pools bot alerts by email (moved off GitHub on 2026-12-11, when the GitHub account was suspended).
// The bot on Carl's PC POSTs { kind, title, body, key } to https://<this worker>/send with
// "Authorization: Bearer <ALERT_SECRET>". The worker emails it to ONE fixed inbox (secret ALERT_TO, a verified
// Email Routing destination address) through Cloudflare's send_email binding. Nothing is stored except an hourly and
// a daily counter (Durable Object), so a leaked secret can at most send a few emails to that one inbox.
//
// Secrets (set with `wrangler secret put`, never in this repo): ALERT_SECRET, ALERT_TO.
// Plain variable (wrangler.toml): ALERT_FROM, an address on the domain that has Email Routing on.

// two allowances: "urgent" (the bot's upgrade alerts) and "normal" (everything else), so a flood of one kind never
// blocks the other. Only emails that really went out count.
export const LIMITS = { urgent: { perHour: 20, perDay: 100 }, normal: { perHour: 10, perDay: 50 }, title: 200, body: 20000 };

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

// deps: { EmailMessage, limiter(env) -> { take(bucket) -> Promise<boolean>, refund(bucket) } } (tests pass their own)
export async function handle(request, env, deps) {
  const url = new URL(request.url);
  if (url.pathname !== '/send') return json(404, { ok: false, error: 'not found' });
  if (request.method !== 'POST') return json(405, { ok: false, error: 'POST only' });
  const auth = request.headers.get('authorization') || '';
  const given = auth.startsWith('Bearer ') ? auth.slice(7) : '';
  if (!(typeof env.ALERT_SECRET === 'string' && env.ALERT_SECRET.length >= 32) || !(await sameSecret(given, env.ALERT_SECRET))) return json(401, { ok: false, error: 'not allowed' });
  if (!isAddr(env.ALERT_TO) || !isAddr(env.ALERT_FROM)) return json(500, { ok: false, error: 'worker not set up (ALERT_TO / ALERT_FROM)' });
  const len = +request.headers.get('content-length') || 0;
  if (len > 100000) return json(413, { ok: false, error: 'too big' });
  let msg;
  try { msg = JSON.parse((await request.text()).slice(0, 100000)); } catch (e) { return json(400, { ok: false, error: 'bad json' }); }
  if (!msg || typeof msg !== 'object') return json(400, { ok: false, error: 'bad json' });
  const kind = oneLine(msg.kind, 40).replace(/[^a-z0-9-]/gi, '') || 'note';
  const title = oneLine(msg.title, LIMITS.title);
  if (!title) return json(400, { ok: false, error: 'no title' });
  const body = String(msg.body ?? '').replace(/\0/g, '').slice(0, LIMITS.body);
  const bucket = msg.urgent === true ? 'urgent' : 'normal', lim = deps.limiter(env);
  if (!(await lim.take(bucket))) return json(429, { ok: false, error: 'too many emails this hour or day' });
  const raw = buildMime({ from: env.ALERT_FROM, to: env.ALERT_TO, subject: `[A Few Pools bot] ${title}`, text: `${body}\n\n(${kind}, sent by the A Few Pools bot)\n` });
  try { await env.EMAIL.send(new deps.EmailMessage(env.ALERT_FROM, env.ALERT_TO, raw)); }
  catch (e) { await lim.refund(bucket); return json(502, { ok: false, error: 'send failed: ' + oneLine(e && e.message, 200) }); }
  return json(200, { ok: true });
}

// one counter object for the whole worker: hour and day buckets in UTC, per allowance
export class AlertLimiter {
  constructor(ctx) { this.ctx = ctx; }
  async fetch(request) {
    const u = new URL(request.url), bucket = u.searchParams.get('b') === 'urgent' ? 'urgent' : 'normal', lim = LIMITS[bucket];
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
  return {
    take: async b => (await stub().fetch(`https://limiter/take?b=${b}`)).ok,
    refund: async b => { try { await stub().fetch(`https://limiter/refund?b=${b}`); } catch (e) {} },
  };
};

export default {
  async fetch(request, env) {
    const { EmailMessage } = await import('cloudflare:email');
    return handle(request, env, { EmailMessage, limiter: doLimiter });
  },
};
