// RUN 5 AB-123 (deploy side): from pool v5 the upgrade announcement names the new code's sha256. deploy.js must refuse,
// before it builds or signs anything, an upload whose build differs from the announced code (the chain would refuse it
// too, after the owner has paid). The script itself is never run (it loads the contract key); its check is lifted out
// of gatedPrepare and run against fake announcements.
const test = require('node:test');
const assert = require('node:assert');
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');

const DEPLOY = fs.readFileSync(path.join(__dirname, '..', '..', 'contracts', 'pool', 'deploy.js'), 'utf8');
const gp = DEPLOY.slice(DEPLOY.indexOf('async function gatedPrepare('), DEPLOY.indexOf('\n}\n', DEPLOY.indexOf('async function gatedPrepare(')));
const start = gp.indexOf('if (u.code_sha256) {');
const block = (() => { let d = 0; for (let i = gp.indexOf('{', start); i < gp.length; i++) { if (gp[i] === '{') d++; else if (gp[i] === '}' && --d === 0) return gp.slice(start, i + 1); } return ''; })();
const sha256 = b => crypto.createHash('sha256').update(b).digest('hex');
const run = (u, bytecode) => new Function('u', 'bytecode', 'sha256', 'Buffer', block)(u, bytecode, sha256, Buffer);
const b64url = hex => Buffer.from(hex, 'hex').toString('base64url');

test('setup: gatedPrepare checks the announced code before it builds or signs the upload', () => {
  assert.ok(start > 0 && block.length > 0, 'found the announced-code check');
  assert.ok(start < gp.indexOf('c.deploy('), 'the check comes before the upload operation is built');
  assert.ok(start < gp.indexOf('prepareFile('), 'and before anything is signed');
});

test('the announced build passes; another build is refused and nothing is sent', () => {
  const code = Buffer.from('pool build A'), other = Buffer.from('pool build B');
  assert.doesNotThrow(() => run({ code_sha256: b64url(sha256(code)) }, code));
  assert.throws(() => run({ code_sha256: b64url(sha256(other)) }, code), /names code .* not this build .*Nothing was sent/);
});

test('a v4 announcement (no code named) is left to the v4 checks', () => {
  assert.doesNotThrow(() => run({}, Buffer.from('x')));
});
