// AB-206 (audit 2026-12-20): a bot that starts while the PC clock is behind must not forget the newest pause decision it
// saved: once the clock is right again, an older signed "running" decision never lifts the owner's newer pause, and the
// saved number never goes down. AB-130 still holds: a saved number dated far in the future can't lock the owner out.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { generateKeyPairSync, sign } = require('crypto');
const { WorkerPause, pauseMessage } = require('../src/guard');

const { privateKey, publicKey } = generateKeyPairSync('ed25519');
const pub = publicKey.export({ format: 'der', type: 'spki' }).subarray(-32).toString('base64');
const decide = (seq, paused) => ({ seq, paused, sig: sign(null, Buffer.from(pauseMessage(seq, paused)), privateKey).toString('base64') });
const DAY = 864e5;
const realNow = Date.now;
const at = (offset, fn) => { Date.now = () => realNow() + offset; try { return fn(); } finally { Date.now = realNow; } };
function mk(savedSeq, clockOffset = 0) {
  const stateFile = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'ab206-')), 'remote-pause-seen.json');
  if (savedSeq) fs.writeFileSync(stateFile, JSON.stringify({ seq: savedSeq }));
  const w = at(clockOffset, () => new WorkerPause('https://w.example/pause', pub, 0, { runningMaxMs: 7 * DAY, stateFile }));
  w.serve = d => { w.fetch = async () => ({ status: 200, ok: true, json: async () => d }); };
  return { w, saved: () => { try { return JSON.parse(fs.readFileSync(stateFile, 'utf8')).seq; } catch (e) { return 0; } } };
}
const readAt = async (w, offset) => { Date.now = () => realNow() + offset; try { return await w.check(); } finally { Date.now = realNow; } };

test('AB-206: started 3 days behind, then the clock is corrected: an older "running" never lifts the newer pause', async () => {
  const T = realNow();
  const { w, saved } = mk(T, -3 * DAY);
  w.serve(decide(T - DAY, false));
  assert.strictEqual(await w.check(), true, 'the older decision is refused');
  assert.match(w.reason, /older pause decision/);
  assert.strictEqual(saved(), T, 'the saved number did not go down');
  // the owner's own newer decision still works at once
  const fresh = decide(realNow(), false);
  w.serve(fresh);
  assert.strictEqual(await w.check(), false);
  assert.strictEqual(saved(), fresh.seq);
});

test('AB-206: while the clock is still behind, an older "running" is refused too', async () => {
  const T = realNow();
  const { w, saved } = mk(T, -3 * DAY);
  w.serve(decide(T - 3 * DAY - 3600e3, false)); // an hour old by the slow clock
  assert.strictEqual(await readAt(w, -3 * DAY), true);
  assert.strictEqual(saved(), T);
});

test('AB-206: hours of running with the clock behind change nothing: an older "running" signed after the bot started (by its slow clock) is refused', async () => {
  const T = realNow();
  const { w, saved } = mk(T - 2 * DAY, -3 * DAY); // the pause was saved two days ago, the clock says three days ago
  w.startedMono -= 5 * 3600e3;
  w.serve(decide(T - 3 * DAY + 5 * 3600e3 - 3 * 3600e3, false));
  assert.strictEqual(await readAt(w, -3 * DAY + 5 * 3600e3), true);
  assert.match(w.reason, /Set the PC clock right/);
  assert.strictEqual(saved(), T - 2 * DAY);
});

test('AB-206: a clock 40 days (or a year) behind is seen by the time the number was saved, so nothing older counts, however long the bot runs', async () => {
  for (const days of [40, 400]) {
    const T = realNow() - 3600e3;
    const { w, saved } = mk(T, -days * DAY);
    w.startedMono -= 48 * 3600e3;
    w.serve(decide(realNow() - days * DAY - 3600e3, false));
    assert.strictEqual(await readAt(w, -days * DAY), true, days + ' days');
    assert.strictEqual(saved(), T);
    assert.strictEqual(w.savedReal, 0);
    w.serve(decide(T, false));
    assert.strictEqual(await w.check(), false, 'clock right again: the newest decision counts');
  }
});

test('AB-130 still holds: a saved number a year ahead does not lock the owner out, and is never written lower', async () => {
  const ahead = realNow() + 365 * DAY;
  const { w, saved } = mk(ahead);
  // refused for the first 10 minutes after the start, as before ...
  w.serve(decide(realNow(), false));
  assert.strictEqual(await w.check(), true);
  // ... then a decision signed after that counts, and keeps counting an hour later (the limit does not move with the clock)
  w.startedMono -= 11 * 60e3; // the bot has run for 11 minutes
  const d = decide(realNow(), false);
  w.serve(d);
  assert.strictEqual(await w.check(), false);
  w.startedMono -= 3600e3;
  assert.strictEqual(await w.check(), false);
  assert.strictEqual(saved(), ahead);
  // a restart two hours later keeps that decision (no new signature needed), and still refuses an older one
  const again = new WorkerPause('https://w.example/pause', pub, 0, { runningMaxMs: 7 * DAY, stateFile: w.stateFile });
  again.fetch = w.fetch;
  assert.strictEqual(await again.check(), false);
  again.fetch = async () => ({ status: 200, ok: true, json: async () => decide(d.seq - 5000, false) });
  assert.strictEqual(await again.check(), true);
  assert.strictEqual(saved(), ahead);
});

test('a normal restart: the same "running" decision still counts, an older one does not', async () => {
  const T = realNow() - DAY;
  const { w } = mk(T);
  w.serve(decide(T, false));
  assert.strictEqual(await w.check(), false);
  w.serve(decide(T - 1000, false));
  assert.strictEqual(await w.check(), true);
});
