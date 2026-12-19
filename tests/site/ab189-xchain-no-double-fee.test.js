// AB-189: once the sealed A Few Pools swap lock (afp-htlc/1, which keeps its own fee inside claim) is the Koinos side,
// the cross-chain page must not add its own fee claim on top: the receiver would pay twice.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const js = fs.readFileSync(path.join(__dirname, '..', '..', 'js', 'xchain-page.js'), 'utf8');

test('AB-189: the page fee is skipped for a lock contract that keeps the fee itself', async () => {
  const src = js.match(/export const FEE_IN_CONTRACT = [^\n]+\nexport const pageFeeFor = [^\n]+/)[0].replace(/export /g, '');
  const pageFeeFor = new Function(src + '\nreturn pageFeeFor;')();
  assert.strictEqual(pageFeeFor('afp-htlc/1'), false);
  assert.strictEqual(pageFeeFor('koinos-tools-htlc/3'), true);
  assert.strictEqual(pageFeeFor(undefined), true, 'an unread template keeps today\'s rule');
});

test('AB-189: the Koinos claim reads the lock\'s template and adds the page fee only when pageFeeFor says so', () => {
  const fn = js.slice(js.indexOf('async function claim('), js.indexOf('// The maker\'s offer for a first claim'));
  assert.match(fn, /koinos\.readKoinosHtlc\(\{ nodeUrl: chain\.rpc, provider: kProvider\(chain\.rpc\), address: contract, requireListed: false \}\)/);
  assert.match(fn, /const fee = isMainnet\(chain\) && pageFeeFor\(own && own\.template\) \? claimFees\(/);
});
