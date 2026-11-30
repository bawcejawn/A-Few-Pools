// Audit regression test for AB-009 (adapted from the audit's rt-imp-pausespoof to the pause-file design):
// look-alike accounts, unverified commits and broken replies never change the pause, and GitHub errors fail closed.
const test = require('node:test');
const assert = require('node:assert');
const { RemotePause } = require('../src/guard');

const files = { own: '{"paused": true}', spoof: '{"paused": false}' };
const reply = commits => async url => (/\/commits\?/.test(url) ? { ok: true, json: async () => commits }
  : { ok: true, text: async () => files[(url.match(/ref=([^&]+)/) || [])[1]] });
const owner = { sha: 'own', author: { login: 'bawcejawn' }, commit: { verification: { verified: true } } };

test('rt-imp-pausespoof: look-alike or non-owner edits never resume a paused bot', async () => {
  const rp = new RemotePause('bawcejawn/A-Few-Pools', '', 0);
  const fakes = [
    { sha: 'spoof', author: { login: 'bawcejawn-' }, commit: { verification: { verified: true } } },
    { sha: 'spoof', author: { login: 'bawcejawn_' }, commit: { verification: { verified: true } } },
    { sha: 'spoof', author: { login: 'xbawcejawn' }, commit: { verification: { verified: true } } },
    { sha: 'spoof', author: { login: 'bawcejavvn' }, commit: { verification: { verified: true } } },
    { sha: 'spoof', author: { login: 'bawcejawn[bot]' }, commit: { verification: { verified: true } } },
    { sha: 'spoof', author: { login: 'bawcejawn' }, commit: { verification: { verified: false } } },
    { sha: 'spoof', author: null, commit: { verification: { verified: true } } },
    null,
  ];
  for (const f of fakes) {
    rp.fetch = reply([f, owner]);
    assert.strictEqual(await rp.check(), true, `spoofed edit ${JSON.stringify(f)} must not resume the bot`);
  }
});

test('rt-imp-pausespoof-errors: an API error at start or a non-list reply keeps the bot paused', async () => {
  const rp = new RemotePause('bawcejawn/A-Few-Pools', '', 0);
  rp.fetch = async () => ({ ok: false, status: 403, json: async () => ({}) });
  assert.strictEqual(await rp.check(), true, 'rate limit at start: paused');
  rp.fetch = async () => ({ ok: true, json: async () => ({ message: 'weird' }) });
  assert.strictEqual(await rp.check(), true, 'unexpected reply: paused');
});
