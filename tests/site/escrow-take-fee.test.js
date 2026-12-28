// Audit AB-261: the contract rounds its fee UP to a whole unit and then applies the token's cap. The escrow page must
// accept exactly that quote (it used to round down and refuse honest takes) and nothing above it. The page's own function
// runs here with the library in kt/ that it really imports.
'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const ROOT = path.join(__dirname, '..', '..');
globalThis.window = globalThis; globalThis.self = globalThis;
require('../../vendor/koilib-9.4.1.min.js');
const app = fs.readFileSync(path.join(ROOT, 'js/escrow-page.js'), 'utf8');
const FEE_TO = '17sSArs9dkLDbDjt9Vj3vjKz3Uw3o7pvQJ', GIVE = '12VoHz41a4HtfiyhTWbg9RXqGMRbYk6pXh', KOIN = '19GYjDBVXU7keLbYvMLazsGQn3GTWHjHkK';
const deal = (giveAmount, getAmount) => ({ id: 1n, giveToken: GIVE, getToken: KOIN, giveAmount, getAmount });
const SETTINGS = { bps: 15n, feeTo: FEE_TO, caps: { [GIVE]: 3000000000n } };

async function quote(d, fees, settings = SETTINGS) {
  const { takeFeeProblem } = await import(pathToFileURL(path.join(ROOT, 'kt/tools/escrow/src/escrow.js')).href);
  const from = app.indexOf('async function quoteTakeFee('), to = app.indexOf('async function dealCard(');
  assert.ok(from > 0 && to > from);
  const answer = (v) => async () => { if (v instanceof Error) throw v; return v; };
  // eslint-disable-next-line no-new-func
  const f = new Function('provider', 'readTakeFees', 'readFeeSettings', 'takeFeeProblem', `${app.slice(from, to)}; return quoteTakeFee;`)(() => ({}), answer(fees), answer(settings), takeFeeProblem);
  return f(d, { net: {}, escrow: '1Esc', feeTo: FEE_TO }, '1Taker');
}
test('an uneven amount: the fee the contract really asks (rounded up) is offered, one unit more is not', async () => {
  const ok = await quote(deal(666n, 2000n), { feeGive: 1n, feeGet: 3n, feeTo: FEE_TO });
  assert.deepStrictEqual([ok.bad, ok.fees.feeGive], ['', 1n]);
  assert.match((await quote(deal(666n, 2000n), { feeGive: 2n, feeGet: 3n, feeTo: FEE_TO })).bad, /above 0\.15%/);
});
test('a capped token: the cap is the limit', async () => {
  const big = deal(100000000000000n, 2000n);
  assert.strictEqual((await quote(big, { feeGive: 3000000000n, feeGet: 3n, feeTo: FEE_TO })).bad, '');
  assert.match((await quote(big, { feeGive: 3000000001n, feeGet: 3n, feeTo: FEE_TO })).bad, /own rate or cap/);
});
test('a quote to another wallet, or fees or settings that can\'t be read, are never offered', async () => {
  const good = { feeGive: 1n, feeGet: 3n, feeTo: FEE_TO };
  assert.match((await quote(deal(666n, 2000n), { ...good, feeTo: GIVE })).bad, /different wallet/);
  for (const r of [await quote(deal(666n, 2000n), new Error('x')), await quote(deal(666n, 2000n), good, new Error('x'))]) {
    assert.deepStrictEqual([r.fees, /Could not read this take's fee/.test(r.bad)], [null, true]);
  }
});
test('the deal card uses it, and shows Take only when nothing is wrong with the fee', () => {
  assert.match(app, /\(\{ fees, bad: feeBad \} = await quoteTakeFee\(deal, ctx, viewer\)\);/);
  assert.match(app, /if \(feeBad\) card\.append\([^\n]*\n\s*else row\.append\(actionButton\('Take'/);
});
