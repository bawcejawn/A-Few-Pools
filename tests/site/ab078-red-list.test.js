// AB-078 (what was left after RUN 6): the RED list missed files that decide where money goes without signing anything
// themselves: the official token addresses, the launch lock rules, the look-alike check, the contract descriptions a
// transaction is built from, the node reader every check trusts, and the Pocket Signer bridge.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const ROOT = path.join(__dirname, '..', '..');
const read = f => fs.readFileSync(path.join(ROOT, f), 'utf8');
const RED = (/\*\*RED[^\n]*/.exec(read('CLAUDE.md')) || [''])[0];
const named = [...RED.matchAll(/`([^`]+)`/g)].map(m => m[1]);
const js = fs.readdirSync(path.join(ROOT, 'js')).filter(f => f.endsWith('.js')).map(f => 'js/' + f);
// found by what they hold, so a new one is caught too: a contract description (window.X_ABI = ...)
const abis = js.filter(f => /^\s*window\.[A-Z]+_ABI\s*=/m.test(read(f)));
const MUST = [...abis, 'js/official-tokens.js', 'js/launch-rules.js', 'js/token-safety.js', 'js/rpc-failover.js', 'js/koinprice.js', 'js/pocket.js', 'sw.js'];

test('AB-078: every file that decides where money goes is RED in CLAUDE.md', () => {
  assert.ok(abis.length >= 5, 'setup: found the contract descriptions: ' + abis);
  assert.deepStrictEqual(MUST.filter(f => !fs.existsSync(path.join(ROOT, f))), [], 'setup: the files exist');
  assert.deepStrictEqual(MUST.filter(f => !named.includes(f)), [], 'not RED in CLAUDE.md');
});
test('AB-078: scripts/check.mjs names a change to each of them as high-risk', () => {
  const re = new RegExp(/filter\(f => \/(.*)\/\.test\(f\)\)/.exec(read('scripts/check.mjs'))[1]);
  assert.deepStrictEqual(MUST.filter(f => !re.test(f)), []);
  assert.ok(!re.test('js/welcome.js') && !re.test('css/base.css'), 'a harmless file is still not flagged');
});
