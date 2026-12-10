// Process-level safety: one bot at a time, and a remote pause you can trigger from your phone.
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

// Remote pause: a small file, pause.json, on the "bot-control" branch of the repo: {"paused": true} or {"paused": false}.
// Only a change made by the repo OWNER counts: the bot reads the file's history and uses the newest version whose
// commit was authored AND committed by the owner's account (or committed by GitHub's web-flow for an edit made on
// github.com) AND verified by GitHub. Anyone else's
// change to that file is ignored. Branch protection on bot-control (owner only) is the second lock.
// Fails closed: until the file has been read once the bot stays paused, and if it can't be read for 30 minutes
// it pauses again. Anything other than exactly "paused": false means paused.
class RemotePause {
  constructor(repo, token, everyMs = 180e3, opts = {}) {
    this.repo = repo; this.token = token; this.everyMs = everyMs;
    this.owner = String(repo.split('/')[0] || '').toLowerCase();
    this.branch = opts.branch || 'bot-control'; this.file = opts.file || 'pause.json';
    this.staleMs = opts.staleMs ?? 30 * 60e3;
    this.paused = true; this.reason = 'pause state not read yet'; this.checkedAt = 0; this.okAt = 0;
    this.fetch = globalThis.fetch;
    // AB-077: the newest owner decision ever seen (sha + commit time), kept on disk. A bot-control history that goes
    // back to an older owner commit (force-push, or the branch deleted and re-created) never lifts a pause: only a
    // NEWER owner commit counts.
    this.stateFile = opts.stateFile || null;
    this.seen = null;
    if (this.stateFile) { try { const j = JSON.parse(fs.readFileSync(this.stateFile, 'utf8')); if (j && /^[0-9a-f]{40}$/.test(j.sha) && Date.parse(j.at) > 0) this.seen = { sha: j.sha, at: j.at }; } catch (e) {} }
  }
  headers(raw) {
    const h = { accept: raw ? 'application/vnd.github.raw+json' : 'application/vnd.github+json', 'user-agent': 'a-few-pools-bot' };
    if (this.token) h.authorization = `Bearer ${this.token}`;
    return h;
  }
  async read() {
    const api = `https://api.github.com/repos/${this.repo}`;
    const r = await this.fetch(`${api}/commits?sha=${encodeURIComponent(this.branch)}&path=${encodeURIComponent(this.file)}&per_page=30`, { headers: this.headers() });
    if (!r || !r.ok) throw new Error('GitHub ' + (r ? r.status : 'unreachable'));
    const list = await r.json();
    if (!Array.isArray(list)) throw new Error('unexpected reply');
    // AB-024: "verified" proves who SIGNED the commit (the committer), not who authored it (free text). So the
    // committer must be the owner too, or GitHub's web-flow signer (an edit on github.com by the owner). A commit
    // signed by github-actions[bot] or a collaborator that only names the owner as author is ignored. This narrows
    // who can fake a pause edit but can't prove it: a commit made through GitHub's API with the owner's public email
    // also shows web-flow. The real lock is branch protection on bot-control (only the owner may push there).
    const low = x => String((x && x.login) || '').toLowerCase();
    const mine = list.find(c => c && c.sha && low(c.author) === this.owner
      && (low(c.committer) === this.owner || low(c.committer) === 'web-flow')
      && c.commit && c.commit.verification && c.commit.verification.verified === true);
    if (!mine) return { paused: true, reason: `no change to ${this.file} by ${this.owner} yet` };
    const at = String((mine.commit.committer && mine.commit.committer.date) || (mine.commit.author && mine.commit.author.date) || '');
    if (this.seen && mine.sha !== this.seen.sha && !(Date.parse(at) > Date.parse(this.seen.at))) {
      return { paused: true, reason: `bot-control went back to an older change than the newest one seen (${this.seen.sha.slice(0, 7)}): staying paused until a NEWER change by ${this.owner}` };
    }
    const f = await this.fetch(`${api}/contents/${encodeURIComponent(this.file)}?ref=${mine.sha}`, { headers: this.headers(true) });
    if (!f || !f.ok) throw new Error('GitHub ' + (f ? f.status : 'unreachable'));
    const text = await f.text();
    // remember this change as the newest seen (only with a real commit time), before reading what it says, so even a
    // broken edit can't be rolled back to an older "paused": false. Written to a temp file, then renamed (no torn file).
    if (Date.parse(at) > 0 && (!this.seen || mine.sha !== this.seen.sha)) {
      this.seen = { sha: mine.sha, at };
      if (this.stateFile) { try { const tmp = this.stateFile + '.tmp'; fs.writeFileSync(tmp, JSON.stringify(this.seen)); fs.renameSync(tmp, this.stateFile); } catch (e) {} }
    }
    let j; try { j = JSON.parse(text); } catch (e) { return { paused: true, reason: `${this.file} is not valid JSON` }; }
    const paused = !(j && j.paused === false);
    return { paused, reason: paused ? `${this.file} says paused (${mine.sha.slice(0, 7)})` : '' };
  }
  async check() {
    if (Date.now() - this.checkedAt < this.everyMs) return this.paused;
    this.checkedAt = Date.now();
    try {
      const st = await this.read();
      this.paused = st.paused; this.reason = st.reason; this.okAt = Date.now();
    } catch (e) {
      if (!this.okAt || Date.now() - this.okAt > this.staleMs) { this.paused = true; this.reason = `can't read the pause file (${e.message})`; }
    }
    return this.paused;
  }
}

module.exports = { acquireLock, RemotePause, alive };
