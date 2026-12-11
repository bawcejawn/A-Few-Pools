// One-time set-up of the bot's alert emails (run on Carl's PC, from this folder):
//   node setup-alerts.mjs --to <your inbox> [--bot C:\koin-chart\bot]
// Before it: in Cloudflare, Email Routing is ON for afewpools.com and your inbox is a VERIFIED destination address.
// It: 1. uploads the afp-alerts worker (npx wrangler@4 deploy, your existing wrangler login),
//     2. makes a new random secret and gives it to the worker with the inbox (wrangler secrets; never printed),
//     3. writes "alerts": { url, secret } into the bot's config.json (a dated backup is kept next to it),
//     4. sends one test email.
// Run it again any time to make a new secret (the old one stops working).
import { spawnSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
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
try { cfg = JSON.parse(fs.readFileSync(cfgFile, 'utf8')); } catch (e) { fail('config.json could not be read: ' + e.message); }

// wrangler through cmd.exe on Windows (npx is a .cmd file); the command text is fixed, secrets go in on stdin only
const win = process.platform === 'win32';
function wrangler(args, input) {
  const line = 'npx --yes wrangler@4 ' + args;
  const r = win
    ? spawnSync(path.win32.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'cmd.exe'), ['/d', '/s', '/c', line], { cwd: here, input, encoding: 'utf8' })
    : spawnSync('npx', line.split(' ').slice(1), { cwd: here, input, encoding: 'utf8' });
  return { ok: r.status === 0, out: (r.stdout || '') + (r.stderr || '') };
}

console.log('1/4 Uploading the afp-alerts worker ...');
const dep = wrangler('deploy');
if (!dep.ok) fail('wrangler deploy failed:\n' + dep.out.slice(-1500));
const m = dep.out.match(/https:\/\/afp-alerts\.[a-z0-9-]+\.workers\.dev/);
if (!m) fail('could not find the worker address in the wrangler output:\n' + dep.out.slice(-1500));
const url = m[0] + '/send';
console.log('    worker: ' + m[0]);

console.log('2/4 Giving the worker your inbox and a new secret (not shown) ...');
const secret = randomBytes(32).toString('base64url');
for (const [name, value] of [['ALERT_TO', to], ['ALERT_SECRET', secret]]) {
  const r = wrangler('secret put ' + name, value);
  if (!r.ok) fail(`wrangler secret put ${name} failed:\n` + r.out.replaceAll(secret, '<secret>').slice(-1500));
}

console.log('3/4 Writing "alerts" into the bot config.json (backup kept) ...');
const backup = cfgFile + '.before-alerts-' + new Date().toISOString().replace(/[:.]/g, '-');
fs.copyFileSync(cfgFile, backup);
cfg.alerts = { url, secret };
try {
  fs.writeFileSync(cfgFile + '.tmp', JSON.stringify(cfg, null, 2) + '\n');
  fs.renameSync(cfgFile + '.tmp', cfgFile);
} catch (e) {
  try { fs.rmSync(cfgFile + '.tmp', { force: true }); } catch (e2) {}
  fail('config.json could not be written (is it open in an editor?): ' + e.message + '. Close it and run this again.');
}
console.log('    backup: ' + backup);

console.log('4/4 Sending a test email ...');
let last = '';
for (let i = 0; i < 6; i++) {
  try {
    const r = await fetch(url, { method: 'POST', headers: { authorization: 'Bearer ' + secret, 'content-type': 'application/json' },
      body: JSON.stringify({ kind: 'setup', title: 'Alert emails are working', body: 'This is the test email from setup-alerts.mjs. The bot sends its alerts this way from now on.' }) });
    last = `HTTP ${r.status} ${(await r.text()).slice(0, 200)}`;
    if (r.ok) { console.log('DONE. Check your inbox (and spam) for "[A Few Pools bot] Alert emails are working".\nIf the bot is running, restart it now (stop-bot.bat, close its window, start-bot.bat): it reads the new secret only at start.'); process.exit(0); }
  } catch (e) { last = e.message; }
  await new Promise(res => setTimeout(res, 10000)); // a brand-new worker can take a few seconds to answer
}
console.log('The worker and config.json are set up, but the test email did not go out: ' + last +
  '\nMost likely the inbox is not a verified destination address in Cloudflare Email Routing yet. Verify it, then run this again.' +
  '\nIf the bot is running, restart it after that (stop-bot.bat, close its window, start-bot.bat): the secret changed.');
process.exit(1);
