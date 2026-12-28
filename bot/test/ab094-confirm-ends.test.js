// AB-094: withdraw and rescue asked only for the last 6 characters of the address, which a look-alike address (address
// poisoning) can copy. Both ends are typed now, from the wallet.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const { confirmEnds } = require('../src/rescue');

const DEST = '1NsQbH5AhQXgtSNg1ejpFqTi2hmCWz1eQS';
const typed = (...answers) => { const asked = []; return { asked, ask: async q => { asked.push(q); return answers[asked.length - 1]; } }; };

test('AB-094: both ends right (spaces around are fine) = confirmed', async () => {
  const t = typed(' 1NsQbH', 'Wz1eQS ');
  assert.strictEqual(await confirmEnds(DEST, t.ask), true);
  assert.match(t.asked[0], /FIRST 6/);
  assert.match(t.asked[1], /LAST 6/);
});

test('AB-094: an address that copies only the end (or only the start) of the real one is refused', async () => {
  // the person types their real wallet's ends; the address pasted into the command is a stranger's look-alike
  assert.strictEqual(await confirmEnds('1Fake7AhQXgtSNg1ejpFqTi2hmCWz1eQS', typed('1NsQbH', 'Wz1eQS').ask), false);
  assert.strictEqual(await confirmEnds('1NsQbH5AhQXgtSNg1ejpFqTi2hmCFake12', typed('1NsQbH', 'Wz1eQS').ask), false);
  for (const a of [['', ''], ['1NsQbH', ''], ['', 'Wz1eQS'], ['1nsqbh', 'wz1eqs'], [undefined, undefined]]) assert.strictEqual(await confirmEnds(DEST, typed(...a).ask), false);
});

test('AB-094: withdraw and rescue both confirm with confirmEnds and nothing checks the last 6 alone', () => {
  for (const f of ['withdraw.js', 'rescue.js']) {
    const src = fs.readFileSync(path.join(__dirname, '../src', f), 'utf8');
    assert.match(src, /const ok = await confirmEnds\(dest, /, f);
    assert.doesNotMatch(src, /return a(\.trim\(\))? === dest\.slice\(-6\)/, f);
  }
});
