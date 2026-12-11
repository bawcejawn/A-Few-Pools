// Red-team INSIDER (A-Few-Pools, commit 89c4f22). Place at bot/audit-bot-tests/update.rt-ins-forkcommit.test.js
// Abuse: update-bot.bat installs ANY commit id that codeload.github.com/bawcejawn/A-Few-Pools/zip/<id> serves,
// as long as its SHA-256 matches the value pasted from "the release notes in the chat". Nothing checks that the
// commit is on main (or on any branch of the repo at all). GitHub serves commits that only exist in a fork or an
// unmerged pull request under the parent repo's URL (shared fork network), and anyone who writes release notes
// (a collaborator, an assistant session, a forged chat message) supplies BOTH values. One pasted line then gives
// the attacker's code the bot's hot key (bot.key is never copied but is read by the new code at start), and
// autostart runs it at every login.
// 2026-12-11 (adopted on purpose): the code moved to GitLab, so the download is GitLab's archive.zip and the check
// is GitLab's merge base of main and the commit (project 90174472); the stub answers in GitLab's shapes.
// Asserts the SAFE behaviour: before extracting anything, the updater asks GitHub whether the commit is on main
// (any api.github.com request naming the commit, e.g. /compare/main...<id> or /commits/<id>/branches-where-head).
// FAILS on the audited commit (only codeload is contacted). All network and the extraction step are stubbed;
// the stubbed extraction throws, so nothing is ever written into the bot folder.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const { spawnSync } = require('child_process');

const BOT_DIR = path.join(__dirname, '..');
const COMMIT = 'f'.repeat(40);
const ZIP = 'not-really-a-zip: attacker commit from a fork';

test('rt-ins-forkcommit: the updater checks the commit is on main before installing it', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'rtins-upd-'));
  const log = path.join(tmp, 'urls.log');
  const preload = path.join(tmp, 'stub.js');
  fs.writeFileSync(preload, `
    const fs = require('fs');
    const { EventEmitter } = require('events');
    const LOG = ${JSON.stringify(log)};
    const https = require('https');
    https.get = (url, opts, cb) => {
      if (typeof opts === 'function') { cb = opts; }
      fs.appendFileSync(LOG, 'GET ' + String(url) + '\\n');
      const res = new EventEmitter();
      res.headers = {}; res.resume = () => {};
      const u = String(url);
      res.statusCode = 200;
      const body = /\\/repository\\/archive\\.zip/.test(u) ? Buffer.from(${JSON.stringify(ZIP)})
        : /\\/repository\\/branches\\/main$/.test(u) ? Buffer.from(JSON.stringify({ name: 'main', commit: { id: '0'.repeat(40) } }))
        : Buffer.from(JSON.stringify({ id: 'e'.repeat(40) })); // merge base: neither commit, so the fork commit is not on main
      setImmediate(() => { cb(res); res.emit('data', body); res.emit('end'); });
      const req = new EventEmitter(); req.end = () => {}; return req;
    };
    const realFetch = globalThis.fetch;
    globalThis.fetch = async (url) => { fs.appendFileSync(LOG, 'FETCH ' + String(url) + '\\n');
      return { ok: true, status: 200, json: async () => ({ status: 'diverged' }), text: async () => '{}' }; };
    const cp = require('child_process');
    cp.execFileSync = (cmd) => { fs.appendFileSync(LOG, 'EXEC ' + cmd + '\\n'); throw new Error('STOP-HERE: extraction stubbed by the audit test'); };
  `);
  const sha = crypto.createHash('sha256').update(ZIP).digest('hex');
  const r = spawnSync(process.execPath, ['-r', preload, path.join(BOT_DIR, 'src', 'update.js'), COMMIT, sha], { cwd: BOT_DIR, encoding: 'utf8', timeout: 30000 });
  const urls = fs.existsSync(log) ? fs.readFileSync(log, 'utf8') : '';
  fs.rmSync(tmp, { recursive: true, force: true });
  assert.match(urls, /gitlab\.com\/api\/v4\/projects\/90174472\/repository\/archive\.zip/, 'setup: the updater downloaded the zip (output: ' + (r.stdout || '') + (r.stderr || '') + ')');
  const lines = urls.split('\n');
  const firstExec = lines.findIndex(l => l.startsWith('EXEC'));
  const before = firstExec < 0 ? lines : lines.slice(0, firstExec);
  const checked = before.some(l => /gitlab\.com\/api\/v4\/projects\/90174472\/repository\/merge_base/.test(l) && l.includes(COMMIT));
  assert.ok(checked, 'rt-ins-forkcommit: the updater would install a commit without checking it is on main (a fork / unmerged PR commit is accepted). URLs seen:\n' + urls);
});
