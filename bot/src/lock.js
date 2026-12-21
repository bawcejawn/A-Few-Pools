// The one-program-at-a-time lock (data\bot.lock), shared by the bot and the updater. Uses nothing but Node itself.
const fs = require('fs');

// AB-208: takes data\bot.lock for this process (the bot, and the updater while it works). The file is made with "wx"
// (fails when it already exists), so two programs starting together can never both get it. A lock left by a process
// that is gone is moved aside first; if what was moved turns out to be somebody's new lock, it is put back.
function takeLock(file, extra = {}) {
  const mine = JSON.stringify({ pid: process.pid, at: new Date().toISOString(), ...extra });
  const busy = (o) => new Error(`Another bot is already running (${o && o.pid ? `PID ${o.pid}, started ${o.at}` : 'it is starting right now'}). Close it first, or delete ${file} if it is not running.`);
  for (let i = 0; ; i++) {
    try { fs.writeFileSync(file, mine, { flag: 'wx' }); break; } catch (e) { if (e.code !== 'EEXIST' || i >= 5) throw e; }
    const text = readText(file);
    if (text === null) continue; // released just now: try again
    const old = parseLock(text);
    if (old && old.pid !== process.pid && alive(old.pid)) throw busy(old);
    // no PID in it: another program may be writing it this very moment
    if (!old && Date.now() - mtime(file) < 5000) throw busy(null);
    const aside = `${file}.old-${process.pid}`;
    try { fs.renameSync(file, aside); } catch (e) { if (e.code === 'ENOENT') continue; throw e; }
    if (readText(aside) !== text) { try { fs.linkSync(aside, file); } catch (e) {} fs.rmSync(aside, { force: true }); throw busy(null); }
    fs.rmSync(aside, { force: true });
  }
  const release = () => { try { const cur = parseLock(readText(file)); if (cur && cur.pid === process.pid) fs.unlinkSync(file); } catch (e) {} };
  process.on('exit', release);
  return release;
}
const readText = f => { try { return fs.readFileSync(f, 'utf8'); } catch (e) { if (e.code === 'ENOENT') return null; throw e; } };
const mtime = f => { try { return fs.statSync(f).mtimeMs; } catch (e) { return 0; } };
const parseLock = t => { try { const j = JSON.parse(t); return j && Number.isInteger(j.pid) && j.pid > 0 ? j : null; } catch (e) { return null; } };
function alive(pid) { try { process.kill(pid, 0); return true; } catch (e) { return e.code === 'EPERM'; } }

module.exports = { takeLock, alive };
