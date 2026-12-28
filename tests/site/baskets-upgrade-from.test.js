// AB-091: contracts/baskets/deploy.js prepares and sends a Baskets upgrade only over the live Baskets v2 code
// (sha 8931872a..., built at f41c843). The local-chain rehearsal (integration/baskets.js) upgrades from the same bytes.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const root = path.join(__dirname, '..', '..');
// read from the source, not require(): the site tests run without contracts/baskets/node_modules (koilib)
const SRC = fs.readFileSync(path.join(root, 'contracts', 'baskets', 'deploy.js'), 'utf8');
const d = (() => {
  const m = SRC.match(/const UPGRADE_FROM_SHA256 = '([0-9a-f]{64})';\n(const fromCheck = [\s\S]*?\);)\n/);
  assert.ok(m, 'deploy.js defines UPGRADE_FROM_SHA256 and fromCheck');
  return new Function(`const UPGRADE_FROM_SHA256 = '${m[1]}'; ${m[2]} return { UPGRADE_FROM_SHA256, fromCheck };`)();
})();

test('the rehearsal fixture is exactly the live v2 code deploy.js expects', () => {
  const sha = crypto.createHash('sha256').update(fs.readFileSync(path.join(root, 'integration', 'fixtures', 'baskets-v2.wasm'))).digest('hex');
  assert.strictEqual(sha, '8931872a83f63bb9f8cef0e4562adbce85bc35357a1d733b861b5b6945edeb6a');
  assert.strictEqual(d.UPGRADE_FROM_SHA256, sha);
});

test('only the live v2 code passes the from-check; other code and an unknown fingerprint are refused', () => {
  assert.strictEqual(d.fromCheck(d.UPGRADE_FROM_SHA256), null);
  assert.match(d.fromCheck('5121b684db73062a' + '0'.repeat(48)), /is not Baskets v2/);
  assert.match(d.fromCheck(''), /does not show the live code fingerprint/);
});

test('deploy.js runs the from-check in upgrade (prepare) and in send of an upgrade file', () => {
  const src = SRC;
  const up = src.slice(src.indexOf('async function upgrade('), src.indexOf('// READ-ONLY: what runs at the address'));
  assert.match(up, /fromCheck\(v\.live\)/);
  assert.ok(up.indexOf('fromCheck(v.live)') < up.indexOf('new Transaction('), 'checked before anything is prepared');
  const snd = src.slice(src.indexOf('async function sendSigned('), src.indexOf('// the one operation of an upgrade'));
  assert.match(snd, /if \(isUp\) \{[\s\S]*fromCheck\(hashHex\(m\.hash\)\)[\s\S]*\}/);
  assert.ok(snd.indexOf('fromCheck(') < snd.indexOf('provider.sendTransaction('), 'checked before sending');
});

test('the Owner page refuses to send a Baskets upgrade unless the live code is Baskets v2 (checked before Kondor)', async () => {
  const js = fs.readFileSync(path.join(root, 'js', 'pools.js'), 'utf8');
  assert.match(js, /const BASKETS_UPGRADE_FROM = '8931872a83f63bb9f8cef0e4562adbce85bc35357a1d733b861b5b6945edeb6a';/);
  const f = js.slice(js.indexOf('async function doSendPrepared('), js.indexOf('kondor.getSigner(W.address).signTransaction', js.indexOf('async function doSendPrepared(')));
  assert.match(f, /if \(tgt\.from\) \{ const bad = await tgt\.from\(r\.file\.what\); if \(bad\) throw new Error\('Not sent\. ' \+ bad\); \}/);
  assert.ok(f.indexOf('tgt.from') < f.indexOf('await review('), 'before the review and the Kondor popup');
  // the fingerprint reader: the node's multihash ('0x1220' + sha256 hex, koilib invokeGetContractMetadata) becomes the plain hex
  const src = js.match(/const liveCodeSha = (async id => \{[\s\S]*?\n  \});/)[1];
  const hex = '8931872a83f63bb9f8cef0e4562adbce85bc35357a1d733b861b5b6945edeb6a';
  const provider = { invokeGetContractMetadata: async () => ({ value: { hash: '0x1220' + hex, authorizes_upload_contract: true } }) };
  const liveCodeSha = new Function('provider', `return ${src};`)(provider);
  assert.strictEqual(await liveCodeSha('x'), hex);
  const none = new Function('provider', `return ${src};`)({ invokeGetContractMetadata: async () => ({}) });
  assert.strictEqual(await none('x'), '', 'no answer: empty, which the page refuses');
});
