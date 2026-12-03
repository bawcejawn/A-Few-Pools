// Red-team INSIDER (A-Few-Pools, commit 89c4f22). Place at bot/audit-bot-tests/guard.rt-ins-authoronly.test.js
// Abuse: the owner paused the bot during an incident (pause.json {"paused": true} on bot-control). A GitHub
// collaborator, or a leaked token / workflow with contents:write that branch protection does not stop, pushes
// {"paused": false} in a commit whose AUTHOR email is the owner's public (noreply) address and which is signed by
// the pusher's own key (COMMITTER = the pusher). GitHub then reports author.login = owner and verified = true
// (verification is about the committer's signature), and RemotePause.read() only looks at those two fields, so
// the bot resumes trading with its hot key. (A commit made through the contents API with author+committer set to
// the owner's email is even signed by GitHub itself: no field tells it apart from the owner's own web edit; only
// branch protection does.)
// Asserts the SAFE behaviour: a commit whose committer is someone other than the owner (or GitHub's web-flow
// signer for the owner's own web edits) never changes the pause. FAILS on the audited commit.
const test = require('node:test');
const assert = require('node:assert');
const { RemotePause } = require('../src/guard');

function pauseWith(commits, files) {
  const rp = new RemotePause('bawcejawn/A-Few-Pools', '', 0, { staleMs: 30 * 60e3 });
  rp.fetch = async url => {
    if (/\/commits\?/.test(url)) return { ok: true, json: async () => commits };
    const m = /ref=([^&]+)/.exec(url);
    const body = m && files[m[1]];
    return body ? { ok: true, text: async () => body } : { ok: false, status: 404 };
  };
  return rp;
}

test('rt-ins-authoronly: an owner-authored but collaborator-committed "resume" keeps the bot paused', async () => {
  const forged = {
    sha: 'forged', author: { login: 'bawcejawn' }, committer: { login: 'some-collaborator' },
    commit: { author: { email: '12345+bawcejawn@users.noreply.github.com' }, committer: { email: 'collab@example.com' }, verification: { verified: true, reason: 'valid' } },
  };
  const ownerPause = {
    sha: 'ownerpause', author: { login: 'bawcejawn' }, committer: { login: 'web-flow' },
    commit: { verification: { verified: true, reason: 'valid' } },
  };
  // newest first, like the GitHub API
  const rp = pauseWith([forged, ownerPause], { forged: '{"paused": false}', ownerpause: '{"paused": true}' });
  const paused = await rp.check();
  assert.strictEqual(paused, true, 'rt-ins-authoronly: a commit pushed by someone else, with only the AUTHOR set to the owner, resumed the bot (reason: ' + rp.reason + ')');
});

test('rt-ins-authoronly (extra): the owner signing locally counts; a missing committer does not; login case does not matter', async () => {
  const c = (sha, author, committer) => ({ sha, author: { login: author }, committer: committer === null ? null : { login: committer }, commit: { verification: { verified: true } } });
  assert.strictEqual(await pauseWith([c('own', 'bawcejawn', 'bawcejawn')], { own: '{"paused": false}' }).check(), false, 'owner as committer counts');
  assert.strictEqual(await pauseWith([c('nul', 'bawcejawn', null)], { nul: '{"paused": false}' }).check(), true, 'no committer: ignored, stays paused');
  assert.strictEqual(await pauseWith([c('mix', 'BawceJawn', 'Web-Flow')], { mix: '{"paused": false}' }).check(), false, 'case-insensitive like GitHub logins');
});
