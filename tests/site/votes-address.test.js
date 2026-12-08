// Roadmap votes contract (set up and confirmed on mainnet 2026-12-06): the site knows its address, so the Roadmap
// thumbs and the Owner page's votes tools turn on. Static read only.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..', '..');
const read = f => fs.readFileSync(path.join(ROOT, f), 'utf8');
const V = '13MaPxYJYkmbjthL9X9JCmXfjS5Gi1yr24';

test('POOLS_CONFIG.votes is the confirmed Roadmap votes contract', () => {
  assert.match(read('js/pools-config.js'), new RegExp(`votes: '${V}'`));
});
// (the stats job's "This week" names moved to Koinos Tools with that page on 2026-12-07)
test('the press page names it as ours', () => {
  assert.ok(read('press.html').includes(V));
});
