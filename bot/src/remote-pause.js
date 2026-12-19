// Pause or resume the bot from anywhere the bot's folder is (AB-085): remote-pause-on.bat / remote-pause-off.bat.
// Signs "afp-pause:<seq>:<1|0>" with pause.key (made by workers/alerts/setup-alerts.mjs; never printed) and stores it on
// the afp-alerts worker. The bot reads it within a few minutes and checks the signature itself. seq is the time now, so
// each decision is newer than the last and an old one can never be replayed.
//   node src/remote-pause.js on|off|status
const fs = require('fs');
const { readConfig } = require('./config-file');
const path = require('path');
const crypto = require('crypto');
const { pauseMessage, pauseKey, verifyPause, pauseUrlFrom } = require('./guard');
const MAX_SKEW_OFF_MS = 5 * 60e3; // AB-130: the most the worker's clock may differ when signing "running"

async function main(argv = process.argv.slice(2), botDir = path.join(__dirname, '..'), fetchFn = globalThis.fetch) {
  const what = argv[0];
  if (!['on', 'off', 'status'].includes(what)) { console.log('Usage: node src/remote-pause.js on|off|status'); return 2; }
  let cfg;
  try { cfg = readConfig(path.join(botDir, 'config.json')); } catch (e) { console.log('config.json could not be read: ' + e.message); return 1; }
  const url = pauseUrlFrom((cfg.alerts || {}).url), pub = pauseKey((cfg.pause || {}).publicKey);
  if (!url || !pub) { console.log('The remote pause is not set up yet: run workers/alerts/setup-alerts.mjs first.'); return 1; }
  if (what === 'status') {
    const r = await fetchFn(url, { signal: AbortSignal.timeout(30e3) });
    if (!r.ok) { console.log(`The worker says HTTP ${r.status}: no decision stored yet.`); return 1; }
    const d = await r.json();
    console.log(!verifyPause(pub, d) ? 'The decision on the worker is NOT signed with your key (the bot ignores it and stays paused).'
      : `Remote pause: ${d.paused ? 'PAUSED' : 'running'} (decided ${new Date(d.seq).toISOString()}).`);
    return 0;
  }
  let priv;
  try { priv = crypto.createPrivateKey(fs.readFileSync(path.join(botDir, 'pause.key'), 'utf8')); } catch (e) { console.log('pause.key could not be read (it is made by setup-alerts.mjs): ' + e.message); return 1; }
  // the key must be the one config.json pins, or the bot would ignore the decision
  if (!crypto.createPublicKey(priv).export({ format: 'der', type: 'spki' }).subarray(-32).equals(pub.export({ format: 'der', type: 'spki' }).subarray(-32))) {
    console.log('pause.key does not match "pause.publicKey" in config.json: run setup-alerts.mjs again. Nothing was sent.'); return 1;
  }
  // AB-102: the worker takes a decision only when its time (seq) is within a minute of the worker's clock. When this
  // PC's clock is off, sign with the worker's time instead (from its Date header), so an emergency pause never fails
  // on a wrong clock; the bot only needs each decision to be newer than the last.
  let seq = Date.now();
  try {
    const t0 = Date.now(), g = await fetchFn(url, { method: 'GET', signal: AbortSignal.timeout(30e3) });
    const wd = g && g.headers && typeof g.headers.get === 'function' ? Date.parse(g.headers.get('date') || '') : NaN;
    // AB-130: a "running" decision is never signed with a worker time far from this PC's (a wrong worker answer
    // could get one dated a year ahead). A pause still is: the bot treats a future-dated decision as paused anyway.
    if (Number.isFinite(wd) && Math.abs(wd - t0) > MAX_SKEW_OFF_MS && what !== 'on') {
      console.log(`Your PC clock is ${Math.round((t0 - wd) / 1000)} seconds off the worker's clock. Fix the PC clock first (Windows: Settings > Time > Sync now), then run this again. Nothing was sent.`);
      return 1;
    }
    if (Number.isFinite(wd) && Math.abs(wd - t0) > 30e3) {
      console.log(`Your PC clock is ${Math.round((t0 - wd) / 1000)} seconds off the worker's clock: using the worker's time for this decision. Fix the PC clock later (Windows: Settings > Time > Sync now).`);
      seq = wd + (Date.now() - t0);
    }
  } catch (e) {}
  const paused = what === 'on';
  const sig = crypto.sign(null, Buffer.from(pauseMessage(seq, paused)), priv).toString('base64');
  const r = await fetchFn(url, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ seq, paused, sig }), signal: AbortSignal.timeout(30e3) });
  if (!r.ok) { console.log(`The worker refused it: HTTP ${r.status} ${(await r.text()).slice(0, 200)}. Nothing changed.`); return 1; }
  console.log(paused ? 'Remote pause is ON: the bot stops trading within about 3 minutes.' : 'Remote pause is OFF: the bot trades again within about 3 minutes (unless stop-bot.bat was used: then also run resume-bot.bat).');
  return 0;
}

if (require.main === module) main().then(c => { process.exitCode = c; }, e => { console.log('Failed: ' + e.message); process.exitCode = 1; });
module.exports = { main };
