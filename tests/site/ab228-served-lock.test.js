// AB-228: a lock that ended keeps a pool open, but not when it held far more shares than the pool has now: that one belonged
// to an earlier pool that was emptied, and says nothing about today's liquidity.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const ctx = {}; ctx.window = ctx;
vm.runInNewContext(fs.readFileSync(path.join(__dirname, '..', '..', 'js', 'launch-rules.js'), 'utf8'), ctx);
const L = ctx.AFPLaunch, DAY = 86400000, NOW = Date.UTC(2028, 0, 1);
const ended = (shares, o = {}) => ({ token_a: 'koin', token_b: 'new', shares: String(shares), start_ms: String(NOW - 400 * DAY), unlock_ms: String(NOW - 34 * DAY), lifetime: false, withdrawn: true, ...o });
const DATED = { ...L.SETTINGS, minKoin: 5000, lockBps: 8000, lockDays: 365 }; // a rule with an end date; with today's (forever) no ended lock counts at all
const cov = (worth, total, locks, s = DATED) => L.lockCoverage({ worth, total: String(total), locks, now: NOW }, s);
test('an ended lock of an emptied pool never opens the next one', () => {
  for (const withdrawn of [true, false]) assert.equal(cov(2600, 1000000, [ended('100000000000', { withdrawn })]).covered, false);
});
test('an honest launch whose 12 months are over stays open', () => {
  for (const withdrawn of [true, false]) assert.equal(cov(5000, 1000000, [ended(800000, { withdrawn })]).covered, true);
  assert.equal(cov(50000, 1000000, [ended(800000)], L.SETTINGS).covered, false, 'the forever rule: a lock that ended never counts');
  assert.equal(cov(3500, 700000, [ended(800000)]).covered, true, 'also after the launcher took part of it out');
});
