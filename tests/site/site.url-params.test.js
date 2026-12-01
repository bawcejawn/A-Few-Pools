// AB-002 siblings: no URL parameter may decide where funds go. The pool contract and nodes are never read from
// the address bar, and swap links may pre-select only official tokens.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const ROOT = path.join(__dirname, '..', '..');
const src = f => fs.readFileSync(path.join(ROOT, f), 'utf8');

test('pools.js never reads the contract or node from the address bar', () => {
  const s = src('js/pools.js');
  assert.ok(!/(qs|q|params|search)\.get\(\s*['"](contract|rpc|node|pool)['"]\s*\)/.test(s), 'pools.js reads a contract/node URL parameter');
  assert.ok(!/location\.search/.test(s), 'pools.js reads location.search');
});

test('swap links pre-select only official tokens', () => {
  const s = src('js/swap.js');
  assert.ok(/if \(qf && official\(qf\) && TOK\.has\(qf\)\) FROM = qf;/.test(s), '?from= must require an official token');
  assert.ok(/if \(qt && official\(qt\) && TOK\.has\(qt\) && qt !== FROM\) TO = qt;/.test(s), '?to= must require an official token');
});
