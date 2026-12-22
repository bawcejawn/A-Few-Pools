// AB-022: the updater installs only a commit GitHub confirms is on main (back from GitLab 2026-12-12). AB-039 (updater part): paths never go
// inside the PowerShell command text.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const { spawnSync } = require('child_process');
const { onMain, notOlder, compare, FLOOR_COMMIT, API } = require('../src/update');
const CMP = `https://api.github.com/repos/bawcejawn/A-Few-Pools/compare`;
const { fakeGitHub } = require('./fixtures/fake-github');

const C = 'a'.repeat(40);
const M = 'd'.repeat(40);

test('onMain: the tip of main or an older commit of main is accepted; diverged, ahead, not found or no answer is refused', async () => {
  assert.strictEqual(await onMain(C, fakeGitHub({}, { mainTip: C })), 'identical');
  assert.strictEqual(await onMain(C, fakeGitHub({ [`${M}...${C}`]: 'behind' })), 'behind');
  for (const bad of ['diverged', 'ahead', 'not found']) await assert.rejects(onMain(C, fakeGitHub({ [`${M}...${C}`]: bad })), /REFUSED/);
  await assert.rejects(onMain(C, async () => { throw new Error('offline'); }), /could not ask GitHub/);
  await assert.rejects(onMain(C, async () => Buffer.from('<html>')), /could not ask GitHub/);
  await assert.rejects(onMain(C, async () => Buffer.from('{"message":"Bad credentials"}')), /could not ask GitHub/, 'no compare status');
  await assert.rejects(onMain(C, async () => Buffer.from('{"status":"IDENTICAL "}')), /could not ask GitHub/, 'an unknown status');
  await assert.rejects(onMain('main', fakeGitHub({}, { mainTip: C })), /full commit/);
});

test('onMain asks GitHub to compare the main branch with exactly that commit', async () => {
  const get = fakeGitHub({ [`${M}...${C}`]: 'behind' });
  await onMain(C, get);
  assert.deepStrictEqual(get.urls, [`${CMP}/refs/heads/main...${C}`]);
  assert.strictEqual(API, 'https://api.github.com/repos/bawcejawn/A-Few-Pools');
});

test('compare: only full commit ids go into a URL', async () => {
  for (const [base, head] of [['main', 'main'], ['abc', C], [C, 'x'.repeat(40)], [C + '&refs[]=main', C]]) await assert.rejects(compare(base, head, fakeGitHub()), /only full commit ids/);
});

// runs the real update.js with the network and the unzip step stubbed; returns what it contacted and printed
// status: how the commit relates to main (GitHub compare: main check, then newer-than-installed check)
// floor: the answer for the compare with the updater's FLOOR_COMMIT (AB-079), 'ahead' unless a test says otherwise
function run(status, zipPathTag = '', { installed, args = [], older, floor } = {}) {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "upd-onmain-" + zipPathTag));
  const log = path.join(tmp, 'log');
  const ZIP = 'release bytes';
  const pre = path.join(tmp, 'stub.js');
  fs.writeFileSync(pre, `
    const fs = require('fs'); const { EventEmitter } = require('events'); const https = require('https'); const cp = require('child_process');
    const LOG = ${JSON.stringify(log)};
    https.get = (url, opts, cb) => { fs.appendFileSync(LOG, 'GET ' + url + '\\n'); const res = new EventEmitter(); res.headers = {}; res.resume = () => {}; res.statusCode = 200;
      const u = String(url), M = 'd'.repeat(40), C = 'a'.repeat(40), FLOOR = ${JSON.stringify(FLOOR_COMMIT)};
      // GitHub compare: status = C against main, older = C against installed, floor = C against FLOOR
      const cmp = /\\/compare\\/(refs\\/heads\\/main|[0-9a-f]{40})\\.\\.\\./.exec(u);
      const st = (from) => from === 'refs/heads/main' ? ${JSON.stringify(status)} : from === FLOOR ? ${JSON.stringify(floor || 'ahead')} : ${JSON.stringify(older || 'ahead')};
      const body = /^https:\\/\\/codeload\\.github\\.com\\/bawcejawn\\/A-Few-Pools\\/zip\\/a{40}$/.test(u) ? Buffer.from(${JSON.stringify(ZIP)})
        : Buffer.from(JSON.stringify({ status: st(cmp[1]) }));
      setImmediate(() => { cb(res); res.emit('data', body); res.emit('end'); }); const req = new EventEmitter(); return req; };
    cp.execFileSync = (cmd, args, o) => { fs.appendFileSync(LOG, 'EXEC ' + cmd + ' ' + JSON.stringify(args) + ' ENV ' + ((o && o.env && o.env.AFP_ZIP) || '') + '\\n'); throw new Error('STOP-HERE'); };
  `);
  const sha = crypto.createHash('sha256').update(ZIP).digest('hex');
  // a private copy of update.js in its own bot folder, so a test can give it a data/installed.json
  const bot = path.join(tmp, 'bot');
  fs.mkdirSync(path.join(bot, 'src'), { recursive: true }); fs.mkdirSync(path.join(bot, 'data'));
  fs.copyFileSync(path.join(__dirname, '..', 'src', 'update.js'), path.join(bot, 'src', 'update.js'));
  fs.copyFileSync(path.join(__dirname, '..', 'src', 'lock.js'), path.join(bot, 'src', 'lock.js'));
  if (installed) fs.writeFileSync(path.join(bot, 'data', 'installed.json'), installed);
  const r = spawnSync(process.execPath, ['-r', pre, path.join(bot, 'src', 'update.js'), C, sha, ...args], { encoding: 'utf8', timeout: 30000, env: { ...process.env, TMP: tmp, TEMP: tmp, TMPDIR: tmp } });
  const out = { log: fs.existsSync(log) ? fs.readFileSync(log, 'utf8') : '', stdout: r.stdout + r.stderr };
  fs.rmSync(tmp, { recursive: true, force: true });
  return out;
}

test('a commit that is not on main (fork / unmerged PR) is refused before anything is unpacked or installed', () => {
  const r = run('diverged');
  assert.match(r.stdout, /REFUSED: commit a{40} is not on the main branch/);
  assert.ok(!/EXEC/.test(r.log), 'nothing unpacked');
});

test('a commit on main goes on to unpacking; the zip path is passed in the environment, never in the command text', () => {
  const r = run('behind', "o'brien-");
  const exec = r.log.split('\n').find(l => l.startsWith('EXEC'));
  assert.ok(exec, 'unpacking started:\n' + r.log + r.stdout);
  assert.match(exec, /\$env:AFP_ZIP/);
  assert.ok(!/o'brien/.test(exec.split(' ENV ')[0]), 'no path inside the command');
  assert.match(exec.split(' ENV ')[1], /o'brien/, 'the path travels in the environment');
});

test('notOlder: a commit older than (or beside) the installed one is refused; newer or first install is fine', async () => {
  const OLD = 'b'.repeat(40);
  const get = fakeGitHub({ [`${OLD}...${C}`]: 'ahead' });
  assert.strictEqual(await notOlder(OLD, C, get), 'ahead');
  assert.deepStrictEqual(get.urls, [`${CMP}/${OLD}...${C}`]);
  assert.strictEqual(await notOlder(null, C, fakeGitHub({ [`${OLD}...${C}`]: 'behind' })), 'first', 'nothing installed yet: nothing to compare');
  assert.strictEqual(await notOlder(C, C, fakeGitHub()), 'first', 'reinstalling the same commit is fine');
  await assert.rejects(notOlder(OLD, C, fakeGitHub({ [`${OLD}...${C}`]: 'behind' })), /REFUSED: .* is older/);
  for (const bad of ['diverged', 'not found']) await assert.rejects(notOlder(OLD, C, fakeGitHub({ [`${OLD}...${C}`]: bad })), /REFUSED: the installed b{40} is not in the history of a{40} on GitHub .*add --downgrade/, 'a GitLab-era install');
  await assert.rejects(notOlder(OLD, C, async () => { throw new Error('offline'); }), /could not ask GitHub/);
});

test('main(): code older than the installed version is refused (nothing unpacked) unless --downgrade is given', () => {
  const OLD = JSON.stringify({ commit: 'b'.repeat(40) });
  let r = run('behind', '', { installed: OLD, older: 'behind' });
  assert.match(r.stdout, /REFUSED: commit a{40} is older than the installed b{40}/);
  assert.ok(!/EXEC/.test(r.log), 'nothing unpacked');
  assert.match(r.log, /compare\/b{40}\.\.\.a{40}/);
  r = run('behind', '', { installed: OLD, older: 'behind', args: ['--downgrade'] });
  assert.match(r.stdout, /--downgrade given/);
  assert.ok(/EXEC/.test(r.log), 'unpacking started with --downgrade');
  r = run('behind', '', { installed: OLD, older: 'ahead' });
  assert.match(r.stdout, /newer than the installed version/);
  assert.ok(/EXEC/.test(r.log));
});

test('AB-079 main(): below the floor is refused before anything is unpacked, with no installed.json and even with --downgrade', () => {
  let r = run('behind', '', { floor: 'behind' });
  assert.match(r.stdout, /REFUSED: .* oldest version this updater installs/);
  assert.ok(!/EXEC/.test(r.log), 'nothing unpacked');
  r = run('behind', '', { installed: JSON.stringify({ commit: 'b'.repeat(40) }), older: 'behind', floor: 'behind', args: ['--downgrade'] });
  assert.match(r.stdout, /--downgrade can't go below it/);
  assert.ok(!/EXEC/.test(r.log), 'nothing unpacked');
  r = run('behind', '', { floor: 'ahead' });
  assert.ok(/EXEC/.test(r.log), 'above the floor with no record: unpacking started');
});

test('main(): a missing or damaged installed.json is said out loud; an unknown third argument only prints usage', () => {
  let r = run('behind', '', { installed: '{broken' });
  assert.match(r.stdout, /No record of the installed version/);
  r = run('behind', '', { args: ['--force'] });
  assert.match(r.stdout, /Usage: update-bot\.bat/);
  assert.ok(!/GET/.test(r.log), 'nothing downloaded');
});

test('a redirect anywhere but codeload.github.com or api.github.com is refused (the zip and the compare answer)', async () => {
  const https = require('https');
  const { EventEmitter } = require('events');
  const real = https.get;
  const seen = [];
  https.get = (url, opts, cb) => {
    seen.push(String(url));
    const res = new EventEmitter(); res.resume = () => {};
    res.statusCode = 302; res.headers = { location: /gist/.test(url) ? 'https://api.github.com/x' : 'https://gist.githubusercontent.com/evil/compare.json' };
    setImmediate(() => cb(res)); return new EventEmitter();
  };
  try {
    delete require.cache[require.resolve('../src/update')];
    const u = require('../src/update');
    await assert.rejects(u.onMain(C), /refused redirect to gist\.githubusercontent\.com/);
    assert.deepStrictEqual(seen, [`${CMP}/refs/heads/main...${C}`], 'the redirect target was never contacted');
  } finally { https.get = real; delete require.cache[require.resolve('../src/update')]; }
});
