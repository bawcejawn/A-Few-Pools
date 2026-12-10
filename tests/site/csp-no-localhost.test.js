// Audit AB-081: the live pages must not let a script talk to a server on the visitor's own computer.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');

const root = path.join(__dirname, '..', '..');
const pages = fs.readdirSync(root).filter((f) => f.endsWith('.html'));

test('no page allows localhost or 127.0.0.1 in its CSP', () => {
  assert.ok(pages.includes('escrow.html') && pages.includes('cross-chain.html'));
  for (const p of pages) {
    const csp = (fs.readFileSync(path.join(root, p), 'utf8').match(/http-equiv="Content-Security-Policy" content="([^"]*)"/) || [])[1] || '';
    assert.ok(!/127\.0\.0\.1|localhost/.test(csp), `${p} CSP reaches this computer: ${csp}`);
  }
});

test('the escrow page offers mainnet only and ignores ?network=local / ?rpc=', () => {
  const html = fs.readFileSync(path.join(root, 'escrow.html'), 'utf8');
  const select = html.match(/<select id="network">([\s\S]*?)<\/select>/)[1];
  assert.deepStrictEqual([...select.matchAll(/value="([^"]+)"/g)].map((m) => m[1]), ['mainnet']);
  const js = fs.readFileSync(path.join(root, 'js', 'escrow-page.js'), 'utf8');
  assert.match(js, /params\.get\('network'\) === 'local' && offersNetwork\('local'\)/);
  assert.match(js, /params\.get\('rpc'\) && offersNetwork\('custom'\)/);
});

test('the cross-chain and EVM escrow pages do not offer chains whose node is on this computer', () => {
  const x = fs.readFileSync(path.join(root, 'js', 'xchain-page.js'), 'utf8');
  assert.match(x, /const list = pickable\(state\.network\)/);
  assert.match(x, /if \(onThisComputer\(c\)\) throw/);
  const e = fs.readFileSync(path.join(root, 'js', 'escrow-evm.js'), 'utf8');
  assert.match(e, /const TEST_CHAINS = \['evm-84532', 'evm-11155111'\];/);
});
