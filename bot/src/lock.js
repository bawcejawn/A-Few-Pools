// The one-program-at-a-time lock (data\bot.lock), shared by the bot and the updater. Uses nothing but Node itself.
const fs = require('fs');
const os = require('os');
const crypto = require('crypto');

// AB-208: takes data\bot.lock for this process (the bot, and the updater while it works). The file is made with "wx"
// (fails when it already exists), so two programs starting together can never both get it. A lock left by a program that
// is gone is only ever removed by the one program holding a second "wx" file (bot.lock.clear), which reads the lock
// again first, and looks once more afterwards that the lock is still its own.
const CLOCK_SLACK_MS = 2000; // a file made this very moment can carry a time slightly ahead of Date.now()
const CLEAR_STALE_MS = 10e3; // clearing takes milliseconds: an older .clear file was left by a crash
// 2026-12-28: a lock written before the PC last started can't belong to a running program, whatever its PID: after a
// restart or power cut Windows hands old PIDs to new programs, and the bot then thought a bot was "already running"
// and closed its own window for good. 30 minutes of slack: a clock set forward by Windows time sync moves the boot time
// with it, so a running bot's lock must never look older than the boot (a lock left by a restart is hours old).
const BOOT_SLACK_MS = 30 * 60e3;
// 2026-12-30 (B-03): a clock jumping forward more than BOOT_SLACK_MS made a RUNNING program's lock look older than the
// boot, so a second bot (or an update) could start beside it. The holder now writes the time since the PC started
// (os.uptime, which no clock change moves) into its lock as `up`, every minute (`at` stays the start time):
// - `up` ahead of ours: written in an earlier start of the PC, so left behind (whatever the clock says);
// - the clock says "before this start" but `up` beat in the last 10 minutes of this same start: can't be told apart
//   from a program that died young in an earlier start, so the lock is neither trusted nor taken: 'unsure'
//   (start-bot.bat tries again 10 seconds later; a dead program's lock stops beating and is taken within 10 minutes).
const BEAT_MS = 60e3, BEAT_FRESH_S = 600;
const bootAt = () => Date.now() - os.uptime() * 1000;
const upNow = () => os.uptime();
function takeLock(file, extra = {}, { bootTime = bootAt, uptime = upNow, beatMs = BEAT_MS } = {}) {
  const body = { pid: process.pid, at: new Date().toISOString(), up: uptime(), id: crypto.randomUUID(), ...extra };
  let mine = JSON.stringify(body);
  // code BOT_RUNNING (a program that really runs holds the lock) makes start-bot.bat close its window (see index.js). Any
  // other trouble does not: it tries again 10 seconds later, so a lock left by a crash never keeps the bot off
  const busy = o => (o && o.pid ? Object.assign(new Error(`Another bot is already running (PID ${o.pid}, started ${o.at}). Close it first, or delete ${file} if it is not running.`), { code: 'BOT_RUNNING' })
    : new Error(`Another bot or update is starting right now (${file}). Try again in a few seconds.`));
  const make = f => { try { fs.writeFileSync(f, mine, { flag: 'wx' }); return true; } catch (e) { if (e.code === 'EEXIST') return false; throw e; } };
  // throws when the lock belongs to a running program; true = left behind, false = gone
  const stale = () => {
    const text = readText(file);
    if (text === null) return false;
    const old = parseLock(text);
    if (old && old.pid !== process.pid) {
      const b = beforeBoot(old, bootTime, uptime);
      if (b === 'unsure' && alive(old.pid)) throw new Error(`A bot may still be running (PID ${old.pid}): the PC clock moved, so its lock can't be judged by the time in it. Trying again; if no bot is running, this clears by itself within 10 minutes.`);
      if (!b && alive(old.pid)) throw busy(old);
    }
    // no PID in it: another program may be writing it this very moment
    const age = Date.now() - mtime(file);
    if (!old && age > -CLOCK_SLACK_MS && age < 5000) throw busy(null);
    return true;
  };
  if (!make(file)) {
    stale();
    const clear = file + '.clear';
    if (!make(clear)) {
      const age = Date.now() - mtime(clear);
      if (age > -CLOCK_SLACK_MS && age < CLEAR_STALE_MS) throw busy(null); // another program is taking over the lock right now
      // left by a crash: removed for the NEXT start; this one steps back
      try { fs.unlinkSync(clear); } catch (e) {}
      throw busy(null);
    }
    try {
      if (stale()) {
        // the .clear file must still be this program's (another start may have taken it for a crash's leftover)
        if (readText(clear) !== mine) throw busy(null);
        fs.unlinkSync(file);
      }
      if (!make(file)) throw busy(parseLock(readText(file)));
    } finally { if (readText(clear) === mine) try { fs.unlinkSync(clear); } catch (e) {} }
    // and the lock must still be this program's a moment later
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 100);
    if (readText(file) !== mine) throw busy(parseLock(readText(file)));
  }
  // the heartbeat: only while the lock is still exactly this program's; written to a side file, then renamed over the
  // lock, so a reader never sees half a file (and the lock file never stops existing)
  const beat = () => {
    try {
      if (readText(file) !== mine) return;
      const next = JSON.stringify({ ...body, up: uptime() });
      fs.writeFileSync(file + '.beat', next);
      fs.renameSync(file + '.beat', file);
      mine = next;
    } catch (e) { try { fs.unlinkSync(file + '.beat'); } catch (e2) {} }
  };
  const timer = beatMs > 0 ? setInterval(beat, beatMs) : null;
  if (timer && timer.unref) timer.unref();
  const release = () => { if (timer) clearInterval(timer); try { const cur = parseLock(readText(file)); if (cur && cur.pid === process.pid) fs.unlinkSync(file); } catch (e) {} };
  process.on('exit', release);
  release.beat = beat;
  return release;
}
const readText = f => { try { return fs.readFileSync(f, 'utf8'); } catch (e) { if (e.code === 'ENOENT') return null; throw e; } };
const mtime = f => { try { return fs.statSync(f).mtimeMs; } catch (e) { return 0; } };
const parseLock = t => { try { const j = JSON.parse(t); return j && Number.isInteger(j.pid) && j.pid > 0 ? j : null; } catch (e) { return null; } };
// true = written before this start of the PC (left behind), false = not, 'unsure' = see B-03 above (never taken over)
function beforeBoot(lock, bootTime = bootAt, uptime = upNow) {
  if (!lock) return false;
  const up = Number(lock.up), now = Number(uptime()), hasUp = lock.up != null && Number.isFinite(up) && Number.isFinite(now);
  if (hasUp && up > now + 5) return true; // its uptime is ahead of ours: an earlier start of the PC
  if (!(typeof lock.at === 'string' && Date.parse(lock.at) < bootTime() - BOOT_SLACK_MS)) return false;
  // the updater runs long steps that stop its heartbeat (npm ci, unzip): its lock gets an hour
  if (hasUp && now - up < (lock.by === 'update-bot' ? 3600 : BEAT_FRESH_S)) return 'unsure';
  return true;
}
function alive(pid) { try { process.kill(pid, 0); return true; } catch (e) { return e.code === 'EPERM'; } }

module.exports = { takeLock, alive, beforeBoot };
