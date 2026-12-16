// Audit Bot red-team (afp-rt-saboteur), A-Few-Pools 1f8ec10. Project: bot. Runs as bot/audit-bot-tests/bot.rt-sab-revert-in-block.test.js.
// Lead SAB-2: a loop that passes the node's test apply at submission but REVERTS in the block is booked as a success.
// chain.js:557 only looks at the submission receipt; waitIncluded (chain.js:517-537) asks for blocks with
// return_receipt: false and only checks the transaction id is in a block. bot.js:1381-1389 then books the loop's
// profit (loopBook -> addEarned, bot.js:1424), counts it as a clean trade (pinClean) and never parks the loop. Any
// trade landing first in the same block (a competing arbitrage bot, or a saboteur's 1-unit swap on one of the loop's
// pools; loop minimums are exact with your own node, segmentSlippageFastPct 0) makes this happen: the bot pays the
// mana, books phantom KOIN in data/earned.json, and its compounding (bot.js:2487: as much as is "earned") then moves
// the bot's working KOIN into pools; the monthly "loss-free proof" lists the reverted loops as profits.
// Asserts the SAFE behaviour: chain.send reports a transaction whose BLOCK receipt says reverted as reverted
// (throws /revert/ or returns reverted: true), never as a plain success.
// Fixed by AB-098 (chain.js waitIncluded reads the block receipts): passes.
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const koilib = require('koilib');
const { makeChain } = require('../src/chain.js');

const BOT = '17sSArs9dkLDbDjt9Vj3vjKz3Uw3o7pvQJ';

test('SAB-2: a loop transaction that reverted in its block is not reported as a success', async () => {
  const P = koilib.Provider.prototype;
  const saved = { call: P.call, getAccountRc: P.getAccountRc, sendTransaction: P.sendTransaction, prep: koilib.Transaction.prepareTransaction };
  const blockItem = (h) => ({
    block_id: '0xb' + h, block_height: String(h),
    block: { transactions: h === 11 ? [{ id: '0xmine' }] : [] },
    receipt: { transaction_receipts: h === 11 ? [{ id: '0xmine', reverted: true, rc_used: '400000000' }] : [] },
  });
  P.call = async function (m, p) {
    if (m === 'chain.get_head_info') return { head_topology: { height: '11', id: '0x11' }, head_block_time: String(Date.now()), last_irreversible_block: '11' };
    if (m === 'block_store.get_blocks_by_height') {
      const from = Number(p.ancestor_start_height), n = Number(p.num_blocks || 1);
      return { block_items: Array.from({ length: n }, (_, i) => blockItem(from + i)) };
    }
    if (m === 'block_store.get_blocks_by_id') return { block_items: [blockItem(11)] };
    if (m === 'transaction_store.get_transactions_by_id') return { transactions: [{ transaction: { id: '0xmine' }, containing_blocks: ['0xb11'] }] };
    if (m === 'chain.get_account_rc') return { rc: '100000000000' };
    throw new Error('unexpected rpc ' + m);
  };
  P.getAccountRc = async () => '100000000000';
  // the node's test apply at submission passes (the competing trade was not in its pending state yet)
  P.sendTransaction = async (tx) => ({ receipt: { id: '0xmine', reverted: false, rc_used: '400000000' }, transaction: tx });
  koilib.Transaction.prepareTransaction = async (tx) => ({ ...tx, id: '0xmine' });
  const signer = { getAddress: () => BOT, signTransaction: async (tx) => ({ ...tx, id: '0xmine', signatures: ['c2ln'] }) };
  try {
    const ch = makeChain(['http://127.0.0.1:1']);
    ch.waitPollMs = 10;
    let res = null, err = null;
    try { res = await ch.send(signer, [{ call_contract: { contract_id: BOT, entry_point: 1, args: '' } }]); } catch (e) { err = e; }
    const safe = err ? /revert/i.test(String(err.message)) : !!(res && (res.reverted === true || (res.receipt && res.receipt.reverted === true)));
    assert.ok(safe, `SAB-2: a transaction that reverted in its block came back as ${err ? 'error ' + err.message : JSON.stringify(res)}`);
  } finally {
    P.call = saved.call; P.getAccountRc = saved.getAccountRc; P.sendTransaction = saved.sendTransaction; koilib.Transaction.prepareTransaction = saved.prep;
  }
});
