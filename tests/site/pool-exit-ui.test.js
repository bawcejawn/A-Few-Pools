// AB-031 on the pools page: the emergency exit and the claim of recorded tokens use the v3 contract functions, for this
// wallet only, and the page's ABI is the contract's.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const root = path.join(__dirname, '..', '..');
const js = fs.readFileSync(path.join(root, 'js', 'pools.js'), 'utf8');
const fnOf = name => js.slice(js.indexOf(`async function ${name}(`), js.indexOf('\n  }\n', js.indexOf(`async function ${name}(`)));

test('js/poolabi.js is generated from the contract build ABI', () => {
  const abi = fs.readFileSync(path.join(root, 'contracts', 'pool', 'build', 'pool-abi.json'), 'utf8');
  const want = '// Generated from contracts/pool/build/pool-abi.json - do not edit by hand\nwindow.POOL_ABI = ' + JSON.stringify(JSON.parse(abi)) + ';\n';
  assert.strictEqual(fs.readFileSync(path.join(root, 'js', 'poolabi.js'), 'utf8'), want);
  for (const m of ['exit_liquidity', 'claim_balance', 'get_claimable']) assert.ok(JSON.parse(abi).methods[m], m);
});
test('emergency exit: this wallet, this pool, the held token is one of the pair, minimums kept, reviewed first', () => {
  const f = fnOf('doExit');
  assert.match(f, /if \(hold !== s\.p\.A && hold !== s\.p\.B\) throw/);
  assert.match(f, /await review\(/);
  assert.match(f, /op\(pool, 'exit_liquidity', \{ from: W\.address, token_a: T\[s\.p\.A\]\.id, token_b: T\[s\.p\.B\]\.id, shares: s\.shares\.toString\(\), min_a: s\.minA\.toString\(\), min_b: s\.minB\.toString\(\), hold_token: T\[hold\]\.id \}\)/);
  assert.ok(f.indexOf('await review(') < f.indexOf("'exit_liquidity'"));
});
test('emergency exit: no token preselected; the button stays off until one of the pair is chosen', () => {
  assert.match(js, /'<option value="">Choose…<\/option>' \+ want\.map/);
  assert.match(js, /\$\('rExit'\)\.disabled = !s\.shares \|\| W\.busy \|\| !want\.includes\(hold\.value\)/);
});
test('claim: only to the connected wallet, reviewed first', () => {
  const f = fnOf('doClaimBalance');
  assert.match(f, /op\(pool, 'claim_balance', \{ token: T\[x\]\.id, account: W\.address, to: W\.address \}\)/);
  assert.ok(f.indexOf('await review(') < f.indexOf("'claim_balance'"));
});
test('recorded amounts are escaped and refreshed with the page', () => {
  assert.match(js, /\$\('rClaimBody'\)\.innerHTML = c\.map\(\(\[x, v\]\) => `<tr><td>\$\{esc\(/);
  assert.match(js, /function renderAll\(\) \{[^\n]*renderClaim\(\)/);
  assert.match(js, /Promise\.allSettled\(\[[^\]]*loadClaimables\(\)(, loadUpgrades\(\))?\]\)/);
  assert.match(js, /W\.claimFor === W\.address \? Object\.entries/);
  const html = fs.readFileSync(path.join(root, 'index.html'), 'utf8');
  for (const id of ['rExit', 'rHold', 'rClaimBody', 'rClaimBox']) assert.match(html, new RegExp(`id="${id}"`));
});
