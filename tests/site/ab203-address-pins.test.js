// Audit AB-203 (RUN 6): the addresses every deposit, vote and fee goes to, pinned in a guard test. Changing one needs
// this file changed too, which the merge gate stops until Carl allows it, and the gate prints the changed line.
'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

test('js/pools-config.js names the live pool contract and Carl\'s owner wallet', () => {
  const g = { window: {}, location: { hostname: 'afewpools.com', search: '' } };
  g.window.location = g.location;
  vm.runInNewContext(fs.readFileSync(path.join(__dirname, '..', '..', 'js', 'pools-config.js'), 'utf8'), g);
  const c = g.window.POOLS_CONFIG;
  assert.deepStrictEqual({ contract: c.contract, owner: c.owner },
    { contract: '17JXKTCKbhAemkUnU7414frEXBj2X6DebR', owner: '1AWBxG97KSXZmeYKRTX8LnCRY9g3R8wjSU' });
});
