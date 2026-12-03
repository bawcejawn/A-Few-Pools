// Red-team IMPERSONATOR: un-pause the bot with a commit that only CLAIMS the owner as author.
// Attack: RemotePause (bot/src/guard.js:47-48) accepts the newest commit to pause.json whose GitHub author.login is
// the repo owner AND commit.verification.verified is true. "verified" proves who SIGNED (the committer), not who
// authored: the author name/email of a commit is free text, and GitHub maps author.login from the email. The owner's
// noreply email is public in every one of their commits. So anyone who can write to bot-control and produce a
// verified commit can pose as the owner, e.g.:
//  - a GitHub Actions job with contents: write (bot-paper, market-history, pool-stats, token-holders have it) that
//    creates the commit through the REST contents API with author = owner's email: GitHub signs it as the bot
//    (committer github-actions[bot]) and marks it verified, while author.login resolves to the owner [GitHub signing
//    behaviour from memory, unverified]; or a collaborator who signs with their own key and sets the owner as author.
// The guard's comment says branch protection on bot-control is the second lock; that setting is not in the repo.
// Gain: the owner paused the bot (incident, stolen key suspected); the attacker resumes it (or pauses it at will).
// Asserts the SAFE behaviour: fails if the attack works. Suggested fix: also require the COMMITTER to be the owner
// or GitHub's web-flow (web edits) and reject github-actions[bot] / other committers.
// Place at: bot/audit-bot-tests/bot.rt-imp-pauseauthor.test.js
const test = require('node:test');
const assert = require('node:assert');
const { RemotePause } = require('../src/guard');

const files = { owner: '{"paused": true}', spoof: '{"paused": false}' };
const reply = commits => async url => (/\/commits\?/.test(url) ? { ok: true, json: async () => commits }
  : { ok: true, text: async () => files[(url.match(/ref=([^&]+)/) || [])[1]] });
// the owner's real edit on github.com: author = owner, committer = web-flow, verified
const ownerEdit = { sha: 'owner', author: { login: 'bawcejawn' }, committer: { login: 'web-flow' },
  commit: { author: { name: 'bawcejawn', email: '1234567+bawcejawn@users.noreply.github.com' }, committer: { name: 'GitHub', email: 'noreply@github.com' }, verification: { verified: true, reason: 'valid' } } };

test('rt-imp-pauseauthor-actions: a workflow commit that names the owner as author does not resume a paused bot', async () => {
  const rp = new RemotePause('bawcejawn/A-Few-Pools', '', 0);
  const spoof = { sha: 'spoof', author: { login: 'bawcejawn' }, committer: { login: 'github-actions[bot]' },
    commit: { author: { name: 'bawcejawn', email: '1234567+bawcejawn@users.noreply.github.com' }, committer: { name: 'github-actions[bot]', email: '41898282+github-actions[bot]@users.noreply.github.com' }, verification: { verified: true, reason: 'valid' } } };
  rp.fetch = reply([spoof, ownerEdit]);
  assert.strictEqual(await rp.check(), true, 'a commit signed by github-actions[bot] with the owner as author must not count as the owner\'s');
});

test('rt-imp-pauseauthor-collaborator: a collaborator-signed commit that names the owner as author does not resume a paused bot', async () => {
  const rp = new RemotePause('bawcejawn/A-Few-Pools', '', 0);
  const spoof = { sha: 'spoof', author: { login: 'bawcejawn' }, committer: { login: 'helper' },
    commit: { author: { name: 'bawcejawn', email: '1234567+bawcejawn@users.noreply.github.com' }, committer: { name: 'helper', email: 'helper@example.com' }, verification: { verified: true, reason: 'valid' } } };
  rp.fetch = reply([spoof, ownerEdit]);
  assert.strictEqual(await rp.check(), true, 'verified = signed by the committer (helper), not by the owner');
});

test('rt-imp-pauseauthor-control: the owner\'s own web edit still counts', async () => {
  const rp = new RemotePause('bawcejawn/A-Few-Pools', '', 0);
  const resume = { ...ownerEdit, sha: 'resume' };
  files.resume = '{"paused": false}';
  rp.fetch = reply([resume, ownerEdit]);
  assert.strictEqual(await rp.check(), false, 'fixture: an owner web edit with "paused": false resumes the bot');
});
