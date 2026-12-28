// Set-up of the bot's alert emails, heartbeat check and remote pause (run on Carl's PC, from this folder):
//   node setup-alerts.mjs --to <your inbox> [--bot C:\koin-chart\bot]
// Before it: in Cloudflare, Email Routing is ON for afewpools.com and your inbox is a VERIFIED destination address.
// It: 1. installs the ONE wrangler version pinned in package-lock.json (npm ci --ignore-scripts; AB-088: never npx,
//        never "whatever wrangler 4.x npm serves today"), and runs it from node_modules with your existing wrangler login,
//     2. uploads the afp-alerts worker,
//     3. makes a new random alerts secret and gives it to the worker with the inbox (wrangler secrets; never printed),
//     4. remote pause (AB-085): makes pause.key in the bot folder if it is not there yet (the private half never leaves
//        your PC and is never printed), gives the worker its PUBLIC half, and, the first time only, stores a signed
//        "running" decision so the bot starts unpaused; and makes alert.key there too (AB-101/102: the bot signs its
//        heartbeats and upgrade alerts with it), giving the worker its PUBLIC half (BOT_PUBKEY),
//     5. writes "alerts", "pause" and "remotePause": true into the bot's config.json (a dated backup is kept next to it),
//     6. sends one test email.
// Run it again any time to make a new alerts secret (the old one stops working). The pause key, alert key and decision
// are kept.
import { spawnSync } from 'node:child_process';
import { randomBytes, generateKeyPairSync, createPrivateKey, createPublicKey, sign, verify } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const arg = n => { const i = process.argv.indexOf(n); return i > 0 ? process.argv[i + 1] : undefined; };
const to = arg('--to');
const botDir = arg('--bot') || 'C:\\koin-chart\\bot';
const fail = m => { console.log('STOPPED: ' + m + '\nNothing more was changed.'); process.exit(1); };
if (!to || !/^[^\s@<>",;:\\]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}$/.test(to)) fail('give your inbox: node setup-alerts.mjs --to you@example.com');
const cfgFile = path.join(botDir, 'config.json');
if (!fs.existsSync(cfgFile)) fail(`no config.json in ${botDir} (use --bot <bot folder>)`);
let cfg;
try { cfg = JSON.parse(fs.readFileSync(cfgFile, 'utf8').replace(/^\uFEFF/, '')) /* a byte-order mark (PowerShell 5.1) is allowed */; } catch (e) { fail('config.json could not be read: ' + e.message); }

// npm is a .cmd file on Windows, so it runs through cmd.exe (full path) with one fixed command line
const win = process.platform === 'win32';
console.log('1/6 Installing the pinned wrangler (npm ci --ignore-scripts) ...');
const ci = win
  ? spawnSync(path.win32.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'cmd.exe'), ['/d', '/s', '/c', 'npm ci --ignore-scripts --workspaces=false --no-audit --no-fund'], { cwd: here, encoding: 'utf8', env: { ...process.env, NoDefaultCurrentDirectoryInExePath: '1' } })
  : spawnSync('npm', ['ci', '--ignore-scripts', '--workspaces=false', '--no-audit', '--no-fund'], { cwd: here, encoding: 'utf8' });
if (ci.status !== 0) fail('npm ci failed:\n' + ((ci.stdout || '') + (ci.stderr || '')).slice(-1500));
const WRANGLER = path.join(here, 'node_modules', 'wrangler', 'bin', 'wrangler.js');
const want = JSON.parse(fs.readFileSync(path.join(here, 'package.json'), 'utf8')).devDependencies.wrangler;
const got = JSON.parse(fs.readFileSync(path.join(here, 'node_modules', 'wrangler', 'package.json'), 'utf8')).version;
if (got !== want) fail(`node_modules has wrangler ${got}, package.json pins ${want}`);

// wrangler from node_modules, run by this same node (no shell, no npx); secrets go in on stdin only
function wrangler(args, input) {
  const r = spawnSync(process.execPath, [WRANGLER, ...args], { cwd: here, input, encoding: 'utf8', env: { ...process.env, WRANGLER_SEND_METRICS: 'false' } });
  return { ok: r.status === 0, out: (r.stdout || '') + (r.stderr || '') };
}

console.log(`2/6 Uploading the afp-alerts worker (wrangler ${got}) ...`);
const dep = wrangler(['deploy']);
if (!dep.ok) fail('wrangler deploy failed:\n' + dep.out.slice(-1500));
const m = dep.out.match(/https:\/\/afp-alerts\.[a-z0-9-]+\.workers\.dev/);
if (!m) fail('could not find the worker address in the wrangler output:\n' + dep.out.slice(-1500));
const origin = m[0], url = origin + '/send';
console.log('    worker: ' + origin);

console.log('3/6 Giving the worker your inbox and a new alerts secret (not shown) ...');
const secret = randomBytes(32).toString('base64url');
for (const [name, value] of [['ALERT_TO', to], ['ALERT_SECRET', secret]]) {
  const r = wrangler(['secret', 'put', name], value);
  if (!r.ok) fail(`wrangler secret put ${name} failed:\n` + r.out.replaceAll(secret, '<secret>').slice(-1500));
}

console.log('4/6 Remote pause key and the bot\'s alert key (pause.key and alert.key in the bot folder, never shown) ...');
const keyFile = path.join(botDir, 'pause.key');
let priv;
if (fs.existsSync(keyFile)) {
  try { priv = createPrivateKey(fs.readFileSync(keyFile, 'utf8')); } catch (e) { fail('pause.key could not be read: ' + e.message); }
  if (priv.asymmetricKeyType !== 'ed25519') fail('pause.key is not an Ed25519 key');
  console.log('    kept the pause.key you already have');
} else {
  priv = generateKeyPairSync('ed25519').privateKey;
  fs.writeFileSync(keyFile, priv.export({ format: 'pem', type: 'pkcs8' }), { mode: 0o600, flag: 'wx' });
  console.log('    made a new pause.key (back it up with your other keys; never share it)');
}
// the raw 32 bytes of the public half: the last 32 bytes of its SPKI form
const publicKey = createPublicKey(priv).export({ format: 'der', type: 'spki' }).subarray(-32).toString('base64');
const pk = wrangler(['secret', 'put', 'PAUSE_PUBKEY'], publicKey);
if (!pk.ok) fail('wrangler secret put PAUSE_PUBKEY failed:\n' + pk.out.slice(-1500));

// AB-101/102: the bot's own signing key, separate from the alerts secret in config.json: the worker takes a heartbeat
// only when it is signed with it, and gives the bot's signed upgrade alerts their own allowance
const botKeyFile = path.join(botDir, 'alert.key');
let botPriv;
if (fs.existsSync(botKeyFile)) {
  try { botPriv = createPrivateKey(fs.readFileSync(botKeyFile, 'utf8')); } catch (e) { fail('alert.key could not be read: ' + e.message); }
  if (botPriv.asymmetricKeyType !== 'ed25519') fail('alert.key is not an Ed25519 key');
  console.log('    kept the alert.key you already have');
} else {
  botPriv = generateKeyPairSync('ed25519').privateKey;
  fs.writeFileSync(botKeyFile, botPriv.export({ format: 'pem', type: 'pkcs8' }), { mode: 0o600, flag: 'wx' });
  console.log('    made alert.key for the bot (it signs the bot\'s heartbeats and upgrade alerts; never share it)');
}
const botPub = createPublicKey(botPriv).export({ format: 'der', type: 'spki' }).subarray(-32).toString('base64');
const bk = wrangler(['secret', 'put', 'BOT_PUBKEY'], botPub);
if (!bk.ok) fail('wrangler secret put BOT_PUBKEY failed:\n' + bk.out.slice(-1500));

// a brand-new worker can take a few seconds to answer
async function call(p, opts) {
  let last = '';
  for (let i = 0; i < 6; i++) {
    try { const r = await fetch(origin + p, opts); const t = await r.text(); if (r.status !== 503 && r.status !== 522) return { status: r.status, text: t }; last = `HTTP ${r.status}`; } catch (e) { last = e.message; }
    await new Promise(res => setTimeout(res, 10000));
  }
  return { status: 0, text: last };
}
const now = await call('/pause', { method: 'GET' });
if (now.status === 404) {
  const seq = Date.now(), paused = false;
  const sig = sign(null, Buffer.from(`afp-pause:${seq}:0`), priv).toString('base64');
  const r = await call('/pause', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ seq, paused, sig }) });
  if (r.status !== 200) fail(`the worker did not take the first "running" decision (HTTP ${r.status} ${r.text.slice(0, 200)}). Run this again in a minute.`);
  console.log('    stored the first decision: running');
} else if (now.status === 200) {
  // say what the BOT will see: a decision signed with another (older) pause key counts as paused
  let d = null; try { d = JSON.parse(now.text); } catch (e) {}
  const good = d && Number.isSafeInteger(d.seq) && typeof d.paused === 'boolean' && typeof d.sig === 'string'
    && verify(null, Buffer.from(`afp-pause:${d.seq}:${d.paused ? 1 : 0}`), createPublicKey(priv), Buffer.from(d.sig, 'base64'));
  console.log(good ? `    a pause decision is already stored; left as it is (${d.paused ? 'PAUSED' : 'running'})`
    : '    the stored decision was signed with an older pause key, so the bot will stay PAUSED until you run remote-pause-off.bat in the bot folder');
}
else fail(`could not read the pause decision from the worker (HTTP ${now.status} ${now.text.slice(0, 200)})`);

console.log('5/6 Writing "alerts", "pause" and "remotePause" into the bot config.json (backup kept) ...');
const backup = cfgFile + '.before-alerts-' + new Date().toISOString().replace(/[:.]/g, '-');
fs.copyFileSync(cfgFile, backup);
cfg.alerts = { url, secret };
cfg.pause = { publicKey };
cfg.remotePause = true;
try {
  fs.writeFileSync(cfgFile + '.tmp', JSON.stringify(cfg, null, 2) + '\n');
  fs.renameSync(cfgFile + '.tmp', cfgFile);
} catch (e) {
  try { fs.rmSync(cfgFile + '.tmp', { force: true }); } catch (e2) {}
  fail('config.json could not be written (is it open in an editor?): ' + e.message + '. Close it and run this again.');
}
console.log('    backup: ' + backup);
console.log('    the remote pause is now ON in config.json: the bot stays paused until it reads a signed decision, and pauses again if it cannot reach the worker for an hour');

console.log('6/6 Sending a test email ...');
const r = await call('/send', { method: 'POST', headers: { authorization: 'Bearer ' + secret, 'content-type': 'application/json' },
  body: JSON.stringify({ kind: 'setup', title: 'Alert emails are working', body: 'This is the test email from setup-alerts.mjs. The bot sends its alerts this way from now on.' }) });
if (r.status === 200) {
  console.log('DONE. Check your inbox (and spam) for "[A Few Pools bot] Alert emails are working".\nIf the bot is running, restart it now (stop-bot.bat, close its window, start-bot.bat): it reads config.json only at start.\nTo pause or resume the bot from now on: remote-pause-on.bat / remote-pause-off.bat in the bot folder.');
  process.exit(0);
}
console.log(`The worker and config.json are set up, but the test email did not go out: HTTP ${r.status} ${r.text.slice(0, 200)}` +
  '\nMost likely the inbox is not a verified destination address in Cloudflare Email Routing yet. Verify it, then run this again.' +
  '\nIf the bot is running, restart it after that (stop-bot.bat, close its window, start-bot.bat): the secret changed.');
process.exit(1);
