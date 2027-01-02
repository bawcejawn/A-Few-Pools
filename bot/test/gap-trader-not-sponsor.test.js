// 2026-12-31 (block 42391186): a wallet sold 25,000 KOIN into KoinDX, and its swap's mana was paid by 162GhJ…, the
// address the gap book watched as "the other loop bot". That address is a mana sponsor that pays for other people's
// swaps too, so ordinary trades were booked as the other bot's. Now a trade counts as a watched bot's only when a
// watched address gained in it. Each test of the new behaviour fails on the code before the change.
const test = require('node:test');
const assert = require('node:assert');
const { GapBook } = require('../src/gaps');

const SPONSOR = '162GhJwsciDiKsgwzj2t6VoFHt3RMzGKdG', SWAPPER = '1N55NkbDiovpuZobzVa7ww6CtaWSjfdM8T';
const SELF = '17sSArs9dkLDbDjt9Vj3vjKz3Uw3o7pvQJ', SELLER = '12V94VnBUuWDopkScvf5iHJwY8uRsPfg3D';
const VUSDC = '1N8iYrYEJdCVK1rhbqv3qZUzHcpoeKmFnj', KOIN = '19GYjDBVXU7keLbYvMLazsGQn3GTWHjHkK';
const book = () => new GapBook({ self: SELF, watch: [SPONSOR, SWAPPER], now: () => 1000 });

test('a sponsored sale is not the other bot; the other bot sponsored by the same payer still is', () => {
  const b = book();
  const gains = new Map([
    ['0xsale', null], // the seller only lost KOIN: nobody "only gained"
    ['0xloop', { [SWAPPER]: { [VUSDC]: 479350272n } }],
  ].filter(([, g]) => g));
  b.noteMovers([
    { pool: 'P1', payer: SPONSOR, height: 186, tx: '0xsale' },
    { pool: 'P2', payer: SPONSOR, height: 189, tx: '0xloop' },
  ], 1000, gains);
  assert.strictEqual(b.lastMover.get('P1').payer, 'via:' + SPONSOR, 'the sale is someone the sponsor paid for');
  assert.ok(!b.watch.has(b.lastMover.get('P1').payer));
  assert.strictEqual(b.lastMover.get('P2').payer, SWAPPER, 'the other bot is named by the address that gained');
});

test('the other bot still counts as seen on any trade its payer paid for (no false quiet note)', () => {
  const b = book();
  b.noteMovers([{ pool: 'P1', payer: SPONSOR, height: 186, tx: '0xsale' }], 1000, new Map());
  assert.strictEqual(b.otherSeenAt, 1000);
});

test('without the gains (older callers) the payer is kept', () => {
  const b = book();
  b.noteMovers([{ pool: 'P1', payer: SPONSOR, height: 186, tx: '0xsale' }], 1000);
  assert.strictEqual(b.lastMover.get('P1').payer, SPONSOR);
});

test('our own trades and other payers are named as before', () => {
  const b = book();
  b.noteMovers([{ pool: 'P1', payer: SELF, height: 1, tx: '0xours' }, { pool: 'P2', payer: SELLER, height: 1, tx: '0xu' }], 1000, new Map());
  assert.strictEqual(b.lastMover.get('P1').payer, SELF);
  assert.strictEqual(b.lastMover.get('P2').payer, SELLER);
});

test('the bot hands each block read gains to the mover check', () => {
  const src = require('fs').readFileSync(require.resolve('../src/bot'), 'utf8');
  assert.ok(/noteMovers\(moves\.movers, undefined, moves\.gains\)/.test(src));
  assert.ok(/noteMovers\(m && m\.movers, undefined, m && m\.gains\)/.test(src));
  assert.ok(/p\.startsWith\('via:'\)/.test(src), 'the GAP LOST line names a sponsored trader in plain words');
});
