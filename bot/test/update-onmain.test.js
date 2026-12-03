// AB-022: the updater installs only a commit GitHub confirms is on main. AB-039 (updater part): paths never go
// inside the PowerShell command text.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const { spawnSync } = require('child_process');
const { onMain } = require('../src/update');

const C = 'a'.repeat(40);
const answer = obj => async () => Buffer.from(JSON.stringify(obj));

test('onMain: identical or behind is accepted; diverged, ahead, not found or no answer is refused', async () => {
  assert.strictEqual(await onMain(C, answer({ status: 'identical' })), 'identical');
  assert.strictEqual(await onMain(C, answer({ status: 'behind' })), 'behind');
  for (const bad of [{ status: 'diverged' }, { status: 'ahead' }, { message: 'Not Found' }, {}]) await assert.rejects(onMain(C, answer(bad)), /REFUSED/);
  await assert.rejects(onMain(C, async () => { throw new Error('offline'); }), /could not ask GitHub/);
  await assert.rejects(onMain(C, async () => Buffer.from('<html>')), /could not ask GitHub/);
  await assert.rejects(onMain('main', answer({ status: 'identical' })), /full commit/);
});

test('onMain asks GitHub to compare main with exactly that commit', async () => {
  let url;
  await onMain(C, async u => { url = u; return Buffer.from('{"status":"identical"}'); });
  assert.strictEqual(url, `https://api.github.com/repos/bawcejawn/A-Few-Pools/compare/main...${C}`);
});

// runs the real update.js with the network and the unzip step stubbed; returns what it contacted and printed
function run(status, zipPathTag = '') {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "upd-onmain-" + zipPathTag));
  const log = path.join(tmp, 'log');
  const ZIP = 'release bytes';
  const pre = path.join(tmp, 'stub.js');
  fs.writeFileSync(pre, `
    const fs = require('fs'); const { EventEmitter } = require('events'); const https = require('https'); const cp = require('child_process');
    const LOG = ${JSON.stringify(log)};
    https.get = (url, opts, cb) => { fs.appendFileSync(LOG, 'GET ' + url + '\\n'); const res = new EventEmitter(); res.headers = {}; res.resume = () => {}; res.statusCode = 200;
      const body = /codeload/.test(String(url)) ? Buffer.from(${JSON.stringify(ZIP)}) : Buffer.from(JSON.stringify({ status: ${JSON.stringify(status)} }));
      setImmediate(() => { cb(res); res.emit('data', body); res.emit('end'); }); const req = new EventEmitter(); return req; };
    cp.execFileSync = (cmd, args, o) => { fs.appendFileSync(LOG, 'EXEC ' + cmd + ' ' + JSON.stringify(args) + ' ENV ' + ((o && o.env && o.env.AFP_ZIP) || '') + '\\n'); throw new Error('STOP-HERE'); };
  `);
  const sha = crypto.createHash('sha256').update(ZIP).digest('hex');
  const r = spawnSync(process.execPath, ['-r', pre, path.join(__dirname, '..', 'src', 'update.js'), C, sha], { encoding: 'utf8', timeout: 30000, env: { ...process.env, TMP: tmp, TEMP: tmp, TMPDIR: tmp } });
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
