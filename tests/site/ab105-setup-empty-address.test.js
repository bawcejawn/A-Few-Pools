// AB-105: the one-time set-up of the liquidity lock (and the other frozen set-ups) is sent only onto a brand-new address:
// the page reads the address's code first, refuses if anything is there, and refuses when the read fails.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');

const src = fs.readFileSync(path.join(__dirname, '..', '..', 'js', 'pools.js'), 'utf8');

test('doSendFrozen reads the target address code before the review and refuses any code or a failed read', () => {
  const body = src.slice(src.indexOf('async function doSendFrozen('), src.indexOf('W.busy = true', src.indexOf('async function doSendFrozen(')));
  assert.ok(body.length > 200, 'found doSendFrozen');
  const read = body.indexOf('await liveCodeSha(r.file.contract)');
  const review = body.indexOf('await review(');
  assert.ok(read > 0 && review > read, 'the code read comes before the review and the signature');
  assert.match(body, /catch \(e\) \{ throw new Error\('Could not read that contract address/, 'a failed read stops the send (fail closed)');
  assert.match(body, /if \(liveCode\) throw new Error\(`There is already code at/, 'any code at the address stops the send');
});
