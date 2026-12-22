// Process-level safety: one bot at a time, and a remote pause (signed by the owner, kept on the alerts worker).
const fs = require('fs');
const path = require('path');

// Single-instance lock: refuses to start if another bot process with a live PID holds the lock.
function acquireLock(dir) {
  const file = path.join(dir, 'bot.lock');
  try {
    const old = JSON.parse(fs.readFileSync(file, 'utf8'));
    if (old.pid && old.pid !== process.pid && alive(old.pid)) {
      throw new Error(`Another bot is already running (PID ${old.pid}, started ${old.at}). Close it first, or delete ${file} if it is not running.`);
    }
  } catch (e) { if (/already running/.test(e.message)) throw e; }
  fs.writeFileSync(file, JSON.stringify({ pid: process.pid, at: new Date().toISOString() }));
  const release = () => { try { const cur = JSON.parse(fs.readFileSync(file, 'utf8')); if (cur.pid === process.pid) fs.unlinkSync(file); } catch (e) {} };
  process.on('exit', release);
  return { file, release };
}
function alive(pid) { try { process.kill(pid, 0); return true; } catch (e) { return e.code === 'EPERM'; } }

// Remote pause (AB-085, since 2026-12-12; it used to be a file on GitHub). The owner's decision lives on the afp-alerts
// Cloudflare worker as { seq, paused, sig }: sig is an Ed25519 signature of "afp-pause:<seq>:<1|0>" made with pause.key
// on Carl's PC (remote-pause-on.bat / remote-pause-off.bat). The bot checks the signature itself against the public key
// pinned in config.json ("pause": { "publicKey" }), so the worker, Cloudflare or anyone who reaches the worker can't
// unpause it, and a decision older than the newest one ever seen (seq, kept on disk) never counts again.
// Fails closed: until a good decision has been read the bot stays paused, and if none can be read for an hour it
// pauses again. Anything other than a correctly signed "paused": false means paused.
// It never contacts GitHub. Without a worker address or public key in config.json it stays paused and says why.
const crypto = require('crypto');
const { performance } = require('perf_hooks');
const FUTURE_SLACK_MS = 10 * 60e3; // AB-130: how far ahead of this PC's clock a signed decision may be
// AB-206: a saved number further ahead than this can't come from a PC clock that is a few days off: it is a wrong number
const WRONG_SEQ_MS = 30 * 864e5;
const SPKI_ED25519 = Buffer.from('302a300506032b6570032100', 'hex');
const pauseMessage = (seq, paused) => `afp-pause:${seq}:${paused ? 1 : 0}`;
function pauseKey(b64) {
  const raw = typeof b64 === 'string' && /^[A-Za-z0-9+/]{43}=$/.test(b64) ? Buffer.from(b64, 'base64') : null;
  if (!raw || raw.length !== 32) return null;
  try { return crypto.createPublicKey({ key: Buffer.concat([SPKI_ED25519, raw]), format: 'der', type: 'spki' }); } catch (e) { return null; }
}
function verifyPause(key, d) {
  if (!key || !d || typeof d !== 'object' || !Number.isSafeInteger(d.seq) || d.seq <= 0 || typeof d.paused !== 'boolean' || typeof d.sig !== 'string') return false;
  const sig = Buffer.from(d.sig, 'base64');
  if (sig.length !== 64) return false;
  try { return crypto.verify(null, Buffer.from(pauseMessage(d.seq, d.paused)), key, sig); } catch (e) { return false; }
}
// the worker's /pause address, from the alerts address in config.json (https://<worker>/send)
function pauseUrlFrom(alertsUrl) {
  return typeof alertsUrl === 'string' && /^https:\/\/[^\s/]+\/send$/.test(alertsUrl) ? alertsUrl.replace(/\/send$/, '/pause') : '';
}

class WorkerPause {
  constructor(url, publicKey, everyMs = 180e3, opts = {}) {
    this.url = url || ''; this.key = pauseKey(publicKey); this.everyMs = everyMs;
    this.staleMs = opts.staleMs ?? 60 * 60e3;
    // AB-106: a signed "running" decision is good for this long after it was signed (its seq is the signing time);
    // after that the bot pauses until Carl signs a fresh one (remote-pause-off.bat). "paused" never expires. So whoever
    // controls what the worker serves can't keep an old "running" decision alive after Carl signed a pause.
    this.runningMaxMs = opts.runningMaxMs ?? 7 * 24 * 3600e3;
    this.paused = true; this.reason = 'pause state not read yet'; this.checkedAt = 0; this.okAt = 0;
    this.fetch = globalThis.fetch;
    // the newest owner decision ever seen (its seq), kept on disk: an older decision never lifts a pause (AB-077)
    this.stateFile = opts.stateFile || null;
    this.seen = 0;
    // AB-206: the saved number is kept exactly as it was read; floor() decides how much of it counts (AB-130)
    this.savedSeq = 0; this.savedReal = 0;
    this.savedAt = 0; // when the file was last written, by this PC's own clock then: a clock that now shows less is behind
    this.startedMono = performance.now();
    if (this.stateFile) { try { const j = JSON.parse(fs.readFileSync(this.stateFile, 'utf8')); if (j && Number.isSafeInteger(j.seq) && j.seq > 0) this.savedSeq = j.seq; if (j && Number.isSafeInteger(j.real) && j.real > 0) this.savedReal = j.real; this.savedAt = fs.statSync(this.stateFile).mtimeMs; } catch (e) {} }
  }
  // The oldest decision that may count now (AB-206). Normally the saved number, also when it lies some days in the future:
  // then this PC's clock is behind, and only waiting for the right time is safe (an old "running" would look fresh).
  // A number more than 30 days ahead, while the clock is NOT behind the time the file was written, is wrong (AB-130) and
  // must not lock the owner out: until a real decision has been
  // accepted, one signed after this bot started counts; from then on that decision (kept as "real" next to the saved
  // number, which itself never goes down) is the oldest, also after a restart.
  floor() {
    const now = Date.now();
    if (this.savedSeq <= now + FUTURE_SLACK_MS) { this.savedReal = 0; return Math.max(this.seen, this.savedSeq); }
    if (now + FUTURE_SLACK_MS < this.savedAt) return Math.max(this.seen, this.savedSeq);
    if (this.savedReal) return Math.max(this.seen, this.savedReal);
    if (this.savedSeq <= now + WRONG_SEQ_MS) return Math.max(this.seen, this.savedSeq);
    return Math.max(this.seen, Math.floor(now - (performance.now() - this.startedMono)) + FUTURE_SLACK_MS);
  }
  saveSeq(seq) {
    if (!this.stateFile) return;
    if (seq > this.savedSeq) { this.savedSeq = seq; this.savedReal = 0; } // the saved number never goes down
    else if (seq < this.savedSeq && seq > this.savedReal) this.savedReal = seq;
    else return;
    this.savedAt = Math.max(this.savedAt, Date.now());
    try { const tmp = this.stateFile + '.tmp'; fs.writeFileSync(tmp, JSON.stringify({ seq: this.savedSeq, ...(this.savedReal ? { real: this.savedReal } : {}) })); fs.renameSync(tmp, this.stateFile); } catch (e) {}
  }
  async read() {
    if (!this.url) return { paused: true, reason: 'remote pause not set up: no "alerts" worker address in config.json (run workers/alerts/setup-alerts.mjs)' };
    const r = await this.fetch(this.url, { headers: { 'user-agent': 'a-few-pools-bot', 'cache-control': 'no-store' }, signal: AbortSignal.timeout(30e3) });
    if (r && r.status === 404) return { paused: true, reason: 'no pause decision stored on the worker yet (run setup-alerts.mjs, then remote-pause-off.bat)' };
    if (!r || !r.ok) throw new Error('worker ' + (r ? 'HTTP ' + r.status : 'unreachable'));
    const d = await r.json();
    if (!this.key) return { paused: true, reason: 'remote pause not set up: no "pause": { "publicKey" } in config.json (run workers/alerts/setup-alerts.mjs)' };
    if (!verifyPause(this.key, d)) return { paused: true, reason: 'the pause decision on the worker is NOT signed with your pause key: ignored, staying paused' };
    // AB-130: a decision dated in the future is not trusted (whoever serves the worker could keep a "running" one for
    // a year): it counts as paused and is not remembered, so the owner's real decisions still go through
    if (d.seq > Date.now() + FUTURE_SLACK_MS) return { paused: true, reason: `the pause decision on the worker is dated ${new Date(d.seq).toISOString()}, in the future (this PC's clock or the worker is wrong): ignored, staying paused. Check the PC clock, then sign a fresh decision (remote-pause-off.bat)` };
    if (d.seq < this.floor()) {
      if (this.savedSeq > Date.now() + FUTURE_SLACK_MS) return { paused: true, reason: `the newest decision this bot has seen is dated ${new Date(this.savedSeq).toISOString()}, later than this PC's clock says it is now: staying paused. Set the PC clock right (Windows: Settings > Time > Sync now). If the clock IS right, delete data\\${path.basename(this.stateFile)} in the bot folder, sign a fresh decision (remote-pause-off.bat) and restart the bot` };
      return { paused: true, reason: 'the worker gave an older pause decision than the newest one seen: staying paused until a NEWER decision (remote-pause-off.bat)' };
    }
    if (d.seq > this.seen) { this.seen = d.seq; this.saveSeq(d.seq); }
    const paused = d.paused !== false;
    this.runningUntil = paused ? 0 : Math.min(d.seq, Date.now()) + this.runningMaxMs; // AB-130
    if (!paused && Date.now() - d.seq > this.runningMaxMs) {
      return { paused: true, reason: `your signed "running" decision of ${new Date(d.seq).toISOString()} is older than ${Math.round(this.runningMaxMs / 86400e3)} days (AB-106): staying paused until you sign a fresh one (remote-pause-off.bat)` };
    }
    return { paused, reason: paused ? `paused by your signed decision of ${new Date(d.seq).toISOString()}` : '' };
  }
  async check() {
    if (Date.now() - this.checkedAt < this.everyMs) return this.paused;
    this.checkedAt = Date.now();
    try {
      const st = await this.read();
      this.paused = st.paused; this.reason = st.reason; this.okAt = Date.now(); this.readFailed = false;
    } catch (e) {
      if (!this.okAt || Date.now() - this.okAt > this.staleMs) { this.paused = true; this.reason = `can't read the pause decision from the worker (${e.message})`; this.readFailed = true; }
    }
    return this.paused;
  }
  // what Carl should do about the current pause: nothing when the worker just can't be reached (the bot resumes by
  // itself once a read works again, and remote-pause-off.bat would fail the same way), otherwise sign a new decision
  // AB-106: when the signed "running" decision runs out within `withinMs`, the time it runs out (else 0)
  expiresSoon(withinMs = 24 * 3600e3) {
    return !this.paused && this.runningUntil && this.runningUntil - Date.now() < withinMs ? this.runningUntil : 0;
  }
  resumeHint() {
    return this.readFailed
      ? 'It resumes by itself when the worker is reachable again; nothing to run.'
      : 'To resume, run remote-pause-off.bat in the bot folder.';
  }
}

module.exports = { acquireLock, WorkerPause, pauseMessage, pauseKey, verifyPause, pauseUrlFrom, alive };
