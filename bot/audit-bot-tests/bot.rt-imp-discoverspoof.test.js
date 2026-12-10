// Audit Bot red-team IMPERSONATOR (fix check, A-Few-Pools b8b3564): forged pool-creation events.
// Attack: anyone can put a transaction in the owner wallet's account history (send it 1 unit of any token, list it as
// impacted in an event) and emit an event NAMED "pool.pool_created_event" from their own contract, naming a scam token.
// If the bot (or the site, same module) trusted the name alone it would add a scam pair to the pools it trades through
// with its hot key. bot/src/pool-discovery.js:25 only accepts events whose source is our pool contract.
// Asserts the SAFE behaviour (regression guard; should PASS on HEAD).
// Place at: bot/audit-bot-tests/bot.rt-imp-discoverspoof.test.js
const test = require('node:test');
const assert = require('node:assert');
const { discover } = require('../src/pool-discovery');

const OWNER = '1DAHmrQJMAbn4FmMMrew78wPUizjVdbBrd';
const POOL = '17JXKTCKbhAemkUnU7414frEXBj2X6DebR';
const EVIL = '19dG7aZ6oTVCmTPrLWAd3tbKeyG4jk1bAC';
const SCAM = '1NsQbH5AhQXgtSNg1ejpFqTi2hmCWz1eQS';
const KOIN = '15DJN4a8SgrbGhhGksSBASiSYjGnMU8dGL';
const VUSDT = '12VoHz41a4HtfiyhTWbg9RXqGMRbYk6pXh';

function history(events) {
  return [{ seq_num: '0', trx: { receipt: { events } } }];
}

test('rt-imp-discoverspoof: a pool_created_event emitted by another contract is never taken as a pool', async () => {
  const decoded = [];
  const vals = history([
    { source: EVIL, name: 'pool.pool_created_event', data: 'forged', impacted: [OWNER] },
    { source: POOL, name: 'pool.pool_created_event', data: 'real', impacted: [KOIN, VUSDT] },
    { source: POOL, name: 'pool.swap_event', data: 'other', impacted: [OWNER] },
  ]);
  const call = async () => ({ values: vals });
  const decode = async e => { decoded.push(e.data); return e.data === 'real' ? { args: { token_a: KOIN, token_b: VUSDT } } : { args: { token_a: SCAM, token_b: KOIN } }; };
  const pairs = await discover({ call, decode, owner: OWNER, contract: POOL, state: {} });
  // (the same page may be read twice: newest-first, then forward; only the source matters here)
  assert.ok(decoded.length > 0 && decoded.every(d => d === 'real'), 'RT-IMP: only events whose source is our pool contract are even decoded');
  assert.ok(!pairs.some(p => p.includes(SCAM)), 'RT-IMP: a forged pool_created_event added a scam pair');
  assert.deepStrictEqual(pairs, [[KOIN, VUSDT]]);
});

test('rt-imp-discoverspoof: a saved state for another owner (planted file) is thrown away', async () => {
  const call = async () => ({ values: [] });
  const pairs = await discover({ call, decode: async () => ({}), owner: OWNER, contract: POOL, state: { owner: EVIL, seq: 5, pairs: [[SCAM, KOIN]] } });
  assert.ok(!pairs.some(p => p.includes(SCAM)), 'RT-IMP: pairs saved for another owner were reused');
});
