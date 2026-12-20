// AB-131 (audit 2026-12-18): the VHP buy is a signing path like a loop: the KoinDX router and the VHP pair must still
// run their pinned code, read right before signing. Changed or unreadable code: nothing is signed.
const test = require('node:test');
const assert = require('node:assert');
const { Bot } = require('../src/bot');
const { ADDR } = require('../src/chain');

function mk(pinsOk) {
  const b = Object.create(Bot.prototype);
  const did = [], asked = [];
  Object.assign(b, {
    live: true, cfg: { producerAddress: '1Producerxxxxxxxxxxxxxxxxxxxxxxxx' },
    stats: { buys: 0, koinSpent: 0n, vhpGot: 0n }, paper: { koin: 0n, vhp: 0n },
    verified: async () => true,
    codePinsOk: async (ids, contracts) => { asked.push([ids, contracts]); return pinsOk; },
    spendOp: async () => { did.push('spend'); return {}; },
    chain: { swapOp: async () => { did.push('swap'); return {}; }, transferOp: async () => { did.push('transfer'); return {}; } },
    sign: async () => { did.push('sign'); return { id: '0x1', receipt: {} }; },
    log() {}, logEvery() {}, record() {}, sweepVhp: async () => {},
  });
  return { b, did, asked };
}
const plan = { c: { slippagePct: 1 }, r: { a: 10n ** 12n, b: 10n ** 12n }, real: {}, w: { vhp: 0n }, edgePct: 2, amountIn: 10n ** 8n, out: 102n * 10n ** 6n };

test('AB-131: the VHP buy checks the router and the VHP pair pins before signing', async () => {
  const { b, did, asked } = mk(true);
  await b.vhpBuy(plan);
  assert.deepStrictEqual(asked, [[[], [ADDR.PERIPHERY, ADDR.VHP_PAIR]]]);
  assert.ok(did.includes('sign'));
});

test('AB-131: changed (or unread) router or pair code: nothing is signed', async () => {
  const { b, did } = mk(false);
  await b.vhpBuy(plan);
  assert.deepStrictEqual(did, []);
});
