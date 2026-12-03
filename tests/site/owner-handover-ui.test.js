// v3 owner handover on the pools page: the owner proposes (or cancels), only the proposed wallet sees and presses
// "Accept owner role", and both steps are reviewed before the wallet opens.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const root = path.join(__dirname, '..', '..');
const js = fs.readFileSync(path.join(root, 'js', 'pools.js'), 'utf8');
const html = fs.readFileSync(path.join(root, 'index.html'), 'utf8');
const fnOf = name => js.slice(js.indexOf(`async function ${name}(`), js.indexOf('\n  }\n', js.indexOf(`async function ${name}(`)));

test('the contract ABI has the handover functions', () => {
  const abi = JSON.parse(fs.readFileSync(path.join(root, 'contracts', 'pool', 'build', 'pool-abi.json'), 'utf8'));
  for (const m of ['propose_owner', 'accept_owner', 'get_pending_owner']) assert.ok(abi.methods[m], m);
  assert.strictEqual(abi.methods.get_pending_owner.read_only, true);
});
test('propose: checks the address, refuses the contract and the current owner, reviewed before sending', () => {
  const f = fnOf('doPropose');
  assert.match(f, /if \(!isAddr\(to\)\) throw/);
  assert.match(f, /if \(to === CONTRACT\) throw/);
  assert.match(f, /if \(to === W\.address\) throw/);
  assert.match(f, /op\(pool, 'propose_owner', \{ owner: to \}\)/);
  assert.match(f, /const to = cancel \? '' :/, 'cancel proposes the empty address');
  assert.ok(f.indexOf('await review(') < f.indexOf("'propose_owner'"));
});
test('accept: re-reads the proposal from the chain, only for this wallet, reviewed before sending', () => {
  const f = fnOf('doAcceptOwner');
  assert.match(f, /get_pending_owner\(\)/);
  assert.match(f, /if \(v !== W\.address\) throw/);
  assert.ok(f.indexOf('get_pending_owner') < f.indexOf('await review('));
  assert.ok(f.indexOf('await review(') < f.indexOf("'accept_owner'"));
});
test('only the proposed wallet sees the accept box; the owner sees the propose controls', () => {
  assert.match(js, /\$\('hoAcceptBox'\)\.hidden = !\(on && PENDING && PENDING\.addr && PENDING\.addr === W\.address && OWNER !== W\.address\)/);
  assert.match(js, /\$\('hoBox'\)\.hidden = !\(PENDING && PENDING\.v3\)/);
  for (const id of ['hoBox', 'hoAddr', 'hoPropose', 'hoCancel', 'hoNow', 'hoAcceptBox', 'hoAccept']) assert.match(html, new RegExp(`id="${id}"`));
  // the propose controls live inside the owner-only area
  const box = html.slice(html.indexOf('id="ownerBox"'), html.indexOf('id="hoAcceptBox"'));
  assert.ok(box.includes('id="hoPropose"'));
});
test('the proposed address is shown as text, never as HTML, and any pending value counts (Cancel stays usable)', () => {
  assert.match(js, /\$\('hoNow'\)\.textContent = /);
  assert.match(js, /PENDING = \{ v3: true, addr: v \}/);
  assert.match(js, /\$\('hoCancel'\)\.disabled = !PENDING\.addr/);
});
