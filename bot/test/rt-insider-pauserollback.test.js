// Red-team INSIDER (A-Few-Pools 77b1bd6). Persona: a collaborator with write access to the repo, or any token that
// can push to bot-control where force-push is not blocked.
// Attack: the owner pauses the bot during an incident: a verified web edit puts pause.json = {"paused": true} on
// bot-control. The insider force-pushes bot-control back to the commit before it, so the owner's real, verified,
// owner-committed {"paused": false} commit becomes the newest one again. They forge nothing. RemotePause.read()
// (bot/src/guard.js:44-62) picks the newest owner commit in the CURRENT branch history and does not remember that it
// already saw a newer owner decision. The bot resumes trading with its hot key while the owner thinks it is stopped.
// AB-024 (forged author) and the redteam fork-commit and author-only tests do not cover this: every commit here is genuine.
// Asserts the SAFE behaviour: once an owner pause has been seen, a history that loses that commit never unpauses.
// Fixed by AB-077 (RemotePause keeps the newest owner change seen).
const test = require('node:test');
const assert = require('node:assert');
const { RemotePause } = require('../src/guard');

const OWNER = 'bawcejawn';
const ownerWebEdit = (sha, date) => ({
  sha,
  author: { login: OWNER }, committer: { login: 'web-flow' },
  commit: { author: { date }, committer: { date }, verification: { verified: true, reason: 'valid' } },
});
const RESUME = ownerWebEdit('a'.repeat(40), '2026-12-01T10:00:00Z'); // owner's older {"paused": false}
const PAUSE = ownerWebEdit('b'.repeat(40), '2026-12-09T09:00:00Z');  // owner's incident pause {"paused": true}
const BODY = { [RESUME.sha]: '{"paused": false}', [PAUSE.sha]: '{"paused": true}' };

function pauseOver(history) {
  const rp = new RemotePause(`${OWNER}/A-Few-Pools`, '', 0, { staleMs: 30 * 60e3 });
  rp.fetch = async url => {
    if (/\/commits\?/.test(url)) return { ok: true, json: async () => history.current };
    const m = /ref=([0-9a-f]{40})/.exec(url);
    const body = m && BODY[m[1]];
    return body ? { ok: true, text: async () => body } : { ok: false, status: 404 };
  };
  return rp;
}

test('rt-insider-pauserollback: a force-push that drops the owner\'s pause commit keeps the bot paused', async () => {
  const history = { current: [RESUME] };
  const rp = pauseOver(history);
  assert.strictEqual(await rp.check(), false, 'setup: the bot runs while the owner\'s newest pause.json says false');
  history.current = [PAUSE, RESUME]; // the owner pauses on github.com
  assert.strictEqual(await rp.check(), true, 'setup: the owner\'s pause is obeyed');
  history.current = [RESUME]; // insider: git push --force origin <RESUME sha>:bot-control
  assert.strictEqual(await rp.check(), true,
    'RT-INSIDER pause rollback: after bot-control is force-pushed back to an older owner commit, the bot un-pauses. guard.js:54-62 trusts whichever owner commit is newest in the branch NOW and does not remember the newer pause it already saw (keep the newest owner commit seen, by sha and date, and never go back to an older one; treat a missing seen commit as paused and alert)');
});

test('rt-insider-pauserollback: deleting and re-creating bot-control from an old owner commit keeps the bot paused', async () => {
  const history = { current: [PAUSE, RESUME] };
  const rp = pauseOver(history);
  assert.strictEqual(await rp.check(), true, 'setup: paused');
  history.current = null; // branch deleted: commits API answers with a non-array
  await rp.check();
  history.current = [RESUME]; // re-created from the old commit
  assert.strictEqual(await rp.check(), true,
    'RT-INSIDER pause rollback: re-creating bot-control from an older owner commit lifts the owner\'s pause');
});
