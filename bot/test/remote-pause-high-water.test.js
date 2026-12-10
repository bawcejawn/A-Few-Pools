// AB-077: the remote pause remembers the newest owner change it has seen (on disk, across restarts). A newer owner
// change still pauses and resumes as before; a history that goes back to an older one keeps the bot paused.
const test = require('node:test');
const assert = require('node:assert');
const os = require('os');
const fs = require('fs');
const path = require('path');
const { RemotePause } = require('../src/guard');

const OWNER = 'bawcejawn';
const c = (ch, date) => ({ sha: ch.repeat(40), author: { login: OWNER }, committer: { login: 'web-flow' },
  commit: { author: { date }, committer: { date }, verification: { verified: true, reason: 'valid' } } });
const R1 = c('a', '2026-12-01T10:00:00Z'), P = c('b', '2026-12-09T09:00:00Z'), R2 = c('d', '2026-12-09T12:00:00Z');
const BODY = { [R1.sha]: '{"paused": false}', [P.sha]: '{"paused": true}', [R2.sha]: '{"paused": false}' };
function rp(history, stateFile) {
  const r = new RemotePause(`${OWNER}/A-Few-Pools`, '', 0, { stateFile });
  r.fetch = async url => {
    if (/\/commits\?/.test(url)) return { ok: true, json: async () => history.current };
    const m = /ref=([0-9a-f]{40})/.exec(url);
    return m && BODY[m[1]] ? { ok: true, text: async () => BODY[m[1]] } : { ok: false, status: 404 };
  };
  return r;
}

test('a NEWER owner resume after a pause resumes, as before', async () => {
  const h = { current: [P, R1] };
  const r = rp(h);
  assert.strictEqual(await r.check(), true);
  h.current = [R2, P, R1];
  assert.strictEqual(await r.check(), false);
});

test('the newest change seen survives a restart: a rolled-back branch keeps a NEW bot process paused', async () => {
  const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'rp-')), 'remote-pause-seen.json');
  const h = { current: [P, R1] };
  assert.strictEqual(await rp(h, file).check(), true);
  assert.strictEqual(JSON.parse(fs.readFileSync(file, 'utf8')).sha, P.sha);
  h.current = [R1]; // force-pushed back while the bot was stopped
  const again = rp(h, file);
  assert.strictEqual(await again.check(), true);
  assert.match(again.reason, /older change/);
  h.current = [R2, R1]; // the owner resumes with a new commit
  assert.strictEqual(await again.check(), false);
});

test('a broken state file is ignored (the bot still reads the branch normally)', async () => {
  const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'rp-')), 'remote-pause-seen.json');
  fs.writeFileSync(file, 'not json');
  assert.strictEqual(await rp({ current: [R2, P] }, file).check(), false);
});

test('an owner commit with no date is never remembered (it can\'t lock the pause until a restart)', async () => {
  const nodate = { ...c('e', ''), commit: { verification: { verified: true } } };
  BODY[nodate.sha] = '{"paused": true}';
  const h = { current: [nodate, R1] };
  const r = rp(h);
  assert.strictEqual(await r.check(), true);
  assert.strictEqual(r.seen, null);
  h.current = [R2, nodate, R1];
  assert.strictEqual(await r.check(), false, 'the owner can still resume');
});

test('a broken owner edit is remembered too: rolling back to an older "paused": false keeps it paused', async () => {
  const broken = c('f', '2026-12-10T08:00:00Z'); BODY[broken.sha] = 'not json';
  const h = { current: [broken, R2] };
  const r = rp(h);
  assert.strictEqual(await r.check(), true);
  h.current = [R2];
  assert.strictEqual(await r.check(), true);
});
