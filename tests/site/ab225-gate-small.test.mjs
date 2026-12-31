// AB-223 / AB-225: the merge gate: a file that reports no test at all, trust files on the PASS line, login files.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import * as gate from '../../scripts/pr-check.mjs';
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'gate-small-'));
const put = (root, rel, text) => { fs.mkdirSync(path.dirname(path.join(root, rel)), { recursive: true }); fs.writeFileSync(path.join(root, rel), text); };

test('a test file that reports zero tests is no pass, however its tests are written', () => {
  const [main, pr] = [tmp(), tmp()];
  for (const r of [main, pr]) put(r, 'tests/site/a.test.js', "import test from 'node:test'; test('x', () => {});\n");
  const run = tests => gate.steps(pr, main, { box: (t, c, a, cwd, { each }) => each.map(() => ({ ok: true, out: `TAP version 13\n${tests ? 'ok 1 - x\n' : ''}1..${tests}\n# tests ${tests}\n# pass ${tests}\n# fail 0\n# cancelled 0\n` })) }).find(([n]) => n.startsWith('Site tests'))[1]();
  assert.equal(run(0).ok, false); assert.equal(run(1).ok, true, run(1).note);
});
test('a change of any file the site, the bot or the alerts trust is named', () => {
  for (const f of ['js/official-tokens.js', 'js/prepared-upload.js', 'bot/src/code-check.js', 'workers/alerts/chain-watch.mjs', 'js/code-pin.js']) {
    assert.ok(fs.existsSync(new URL('../../' + f, import.meta.url)), f);
    const [main, pr] = [tmp(), tmp()]; put(main, f, 'a\n'); put(pr, f, 'b\n');
    assert.deepEqual(gate.trustChanges(pr, main).map(t => [t.name, t.lines]), [[f, ['- a', '+ b']]]);
  }
});
test('login files stop the gate; the same files without a login do not', () => {
  for (const [rel, text] of [['.aws/credentials', 'x'], ['.claude/.credentials.json', '{}'], ['.config/gcloud/credentials.db', 'x'], ['.config/gcloud/application_default_credentials.json', '{}'],
    ['.npmrc', 'registry=https://r/\n//r/:_authToken=abc\n'], ['.docker/config.json', '{"auths":{"x":{"auth":"eA=="}}}']]) { const h = tmp(); put(h, rel, text); assert.deepEqual(gate.keyFiles(h), [rel]); }
  for (const [rel, text] of [['.aws/config', '[default]\nregion=x\n'], ['.npmrc', 'registry=https://r/\n//r/:_authToken=${NPM_TOKEN}\n'], ['.docker/config.json', '{"auths":{},"credsStore":"desktop"}'], ['.config/gcloud/properties', 'x']]) { const h = tmp(); put(h, rel, text); assert.deepEqual(gate.keyFiles(h), [], rel); }
});
