// The chain reports a contract's code hash as "0x1220<sha256>" (system call) or base64 (RPC services).
// Both the upgrade script and the testnet script must read both forms, or a fingerprint check gives a wrong answer.
// The 0x value below is exactly what mainnet returned for the live pool (17JXKTCK...) on 2026-12-01.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const V1 = '2fc2ddae91e43b85f00300cb49f1a429052d6b281d4c5d4bbaa4c393df739e11';
const LIVE = '0x1220' + V1;
const B64 = Buffer.from('1220' + V1, 'hex').toString('base64');
const pool = f => fs.readFileSync(path.join(__dirname, '..', '..', 'contracts', 'pool', f), 'utf8');

test('deploy.js reads both hash forms', () => {
  const src = pool('deploy.js').match(/const hashHex = (h => [^\n]+);/)[1];
  const hashHex = eval(src);
  assert.equal(hashHex(LIVE), V1);
  assert.equal(hashHex(B64), V1);
});
test('testnet.js reads both hash forms', () => {
  const src = pool('testnet.js').match(/const hex = (h => [^\n]+);/)[1];
  const hex = eval(src);
  assert.equal(hex(LIVE), V1);
  assert.equal(hex(B64), V1);
});
test('the v1 fixture is the code live on mainnet', () => {
  const sha = require('crypto').createHash('sha256').update(fs.readFileSync(path.join(__dirname, '..', '..', 'integration', 'fixtures', 'pool-v1.wasm'))).digest('hex');
  assert.equal(sha, V1);
});
