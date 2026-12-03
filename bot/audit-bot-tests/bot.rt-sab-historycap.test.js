// Audit Bot red-team (SABOTEUR), A-Few-Pools commit 89c4f2255829bcb9b173b3536152fc255d1a5689 (fix-check).
// Place at: bot/audit-bot-tests/bot.rt-sab-historycap.test.js   Run: node --test bot/audit-bot-tests/bot.rt-sab-historycap.test.js
//
// Attack (hide the owner's NEW pools from the bot and the website by padding the owner wallet's history):
//   Both the bot (chain.discoverOwnPairs, bot/src/chain.js:144-163) and the site (discoverPools, js/pools.js:226-237)
//   find pools by reading the OWNER wallet's account history ASCENDING from seq 0, 500 entries per page, at most 20
//   pages: only the first 10,000 history entries are ever read. Any transaction that names the owner in an event's
//   impacted list (e.g. a 1-satoshi KOIN transfer to the owner, paid by the attacker) adds an entry. An attacker who sends
//   ~10,000 such transactions (mana only, it regenerates; a few hundred KOIN over a few days) pushes every LATER
//   pool_created_event past entry 10,000: new pools never show on afewpools.com (no swaps, no deposits there) and the bot
//   never claims their owner fees or uses them (feeCheck / compound / aggRoute use ownPairs()). Every page load and every
//   10-minute bot check also pays for 20 full history pages. (The owner's own normal activity grows the history too.)
//
// Mocks koilib's Provider.prototype.call (no network). Asserts the SAFE behaviour (fails if the attack works): a pool
// created after 10,500 unrelated history entries is still discovered.
const test = require('node:test');
const assert = require('node:assert');
const koilib = require('koilib');
const { utils } = koilib;

const POOL = '17JXKTCKbhAemkUnU7414frEXBj2X6DebR';
const OWNER = '1AWBxG97KSXZmeYKRTX8LnCRY9g3R8wjSU';
// [adopted with the AB-032 fix] token addresses shaped like real Koinos addresses (version byte 0, so they start
// with '1'): the fixed finder ignores anything that is not an address
const TA = utils.encodeBase58(new Uint8Array([0, ...new Array(24).fill(71)])), TB = utils.encodeBase58(new Uint8Array([0, ...new Array(24).fill(72)]));
const SPAM = 10500; // unrelated entries (e.g. 1-satoshi transfers to the owner) before the new pool

function createdEvent() {
  const a = utils.decodeBase58(TA), b = utils.decodeBase58(TB);
  return { source: POOL, name: 'pool.pool_created_event', data: Buffer.from([0x0a, a.length, ...a, 0x12, b.length, ...b, 0x18, 30, 0x20, 0xe8, 0x07]).toString('base64') };
}
function entry(seq) {
  return { seq_num: String(seq), trx: { transaction: { id: '0x' + seq }, receipt: { events: seq === SPAM ? [createdEvent()] : [] } } };
}

test('rt-sab-historycap: a pool created after 10,500 owner-history entries is still found', async () => {
  const orig = koilib.Provider.prototype.call;
  let pages = 0;
  koilib.Provider.prototype.call = async function (method, params) {
    if (method === 'chain.read_contract') {
      // get_owner -> pool.address { value = OWNER }
      const o = utils.decodeBase58(OWNER);
      return { result: Buffer.from([0x0a, o.length, ...o]).toString('base64url') };
    }
    if (method === 'account_history.get_account_history') {
      pages++;
      // [adopted with the AB-032 fix] the node's real paging: ascending from seq_num, or (ascending: false) newest
      // first, from seq_num or from the latest entry when seq_num is left out
      const lim = Number(params.limit || 500), out = [];
      if (params.ascending === false) {
        const top = params.seq_num != null ? Math.min(Number(params.seq_num), SPAM) : SPAM;
        for (let s = top; s >= 0 && out.length < lim; s--) out.push(entry(s));
        return { values: out };
      }
      const from = Number(params.seq_num || 0);
      for (let s = from; s < Math.min(from + lim, SPAM + 1); s++) out.push(entry(s));
      return { values: out };
    }
    throw new Error('unexpected call ' + method);
  };
  try {
    const { makeChain } = require('../src/chain');
    const chain = makeChain(['http://127.0.0.1:1']);
    const pairs = await chain.discoverOwnPairs(POOL, ['http://127.0.0.1:2']);
    const found = pairs.some(([a, b]) => (a === TA && b === TB) || (a === TB && b === TA));
    assert.strictEqual(found, true,
      `RT-SAB-historycap: discoverOwnPairs read ${pages} pages (${Math.min(pages * 500, SPAM + 1)} entries) and stopped; the pool created at history entry ${SPAM} is invisible to the bot (and the site's discoverPools uses the same 20-page cap)`);
  } finally { koilib.Provider.prototype.call = orig; }
});
