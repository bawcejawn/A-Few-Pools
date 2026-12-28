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
const bootAt = () => Date.now() - os.uptime() * 1000;
function takeLock(file, extra = {}, { bootTime = bootAt } = {}) {
  const mine = JSON.stringify({ pid: process.pid, at: new Date().toISOString(), id: crypto.randomUUID(), ...extra });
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
    if (old && old.pid !== process.pid && !beforeBoot(old, bootTime) && alive(old.pid)) throw busy(old);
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
  const release = () => { try { const cur = parseLock(readText(file)); if (cur && cur.pid === process.pid) fs.unlinkSync(file); } catch (e) {} };
  process.on('exit', release);
  return release;
}
const readText = f => { try { return fs.readFileSync(f, 'utf8'); } catch (e) { if (e.code === 'ENOENT') return null; throw e; } };
const mtime = f => { try { return fs.statSync(f).mtimeMs; } catch (e) { return 0; } };
const parseLock = t => { try { const j = JSON.parse(t); return j && Number.isInteger(j.pid) && j.pid > 0 ? j : null; } catch (e) { return null; } };
function beforeBoot(lock, bootTime = bootAt) { return !!(lock && typeof lock.at === 'string' && Date.parse(lock.at) < bootTime() - BOOT_SLACK_MS); }
function alive(pid) { try { process.kill(pid, 0); return true; } catch (e) { return e.code === 'EPERM'; } }

module.exports = { takeLock, alive, beforeBoot };
