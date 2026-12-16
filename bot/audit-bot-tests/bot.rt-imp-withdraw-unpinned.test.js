// Audit Bot red-team IMPERSONATOR (A-Few-Pools 1f8ec10, 2026-12-15), RT-IMP-05 / AB-107, plus THIEF lead AFP-RT-THIEF-3.
// withdraw-bot.bat took DRUGS, KOINDX and MK by name and signed their transfer with the bot's key without reading their
// code first. With the Bot Guard off, new code uploaded by a token's admin could move the bot's KOIN inside that
// transaction. Safe behaviour: with the Guard off and a code hash that is not the pinned/known one, nothing is signed.
// Fixed by AB-107 (bot/src/code-check.js, used by withdraw.js and rescue.js).
const test = require('node:test');
const assert = require('node:assert/strict');
const { runWithdraw } = require('../src/withdraw.js');

const BOT = '17sSArs9dkLDbDjt9Vj3vjKz3Uw3o7pvQJ';
const OWNER_WALLET = '1AWBxG97KSXZmeYKRTX8LnCRY9g3R8wjSU'; // a real checksummed wallet address (the pool owner)

function stubChain(sent, guard, hash = 'ee'.repeat(32)) {
  return {
    isContract: async () => false,
    balance: async () => 1000n * 10n ** 8n,
    mana: async () => 50n * 10n ** 8n,
    transferOp: async (id, from, to, v) => ({ call_contract: { contract_id: id, from, to, v: String(v) } }),
    send: async (signer, ops) => { sent.push(ops); return { id: '0x1220aa' }; },
    codeHash: async () => hash,
    guardActive: async () => guard,
  };
}
const signer = { getAddress: () => BOT };
const go = (chain, tokenArg) => runWithdraw({ chain, signer, tokenArg, amountArg: 'all', to: OWNER_WALLET, confirm: async () => true, decimals: async () => 8, log: () => {} });

test('control: with the Bot Guard on the stubbed withdraw reaches the send (the stub path works)', async () => {
  const sent = [];
  await go(stubChain(sent, true), 'MK');
  assert.equal(sent.length, 1);
});

test('RT-IMP-05: withdraw-bot.bat MK does not sign with the hot key while MK runs unchecked code and the Guard is off', async () => {
  const sent = [];
  let err = null;
  try { await go(stubChain(sent, false), 'MK'); } catch (e) { err = e; }
  assert.equal(sent.length, 0, 'nothing may be signed for a third-party token whose code was not checked (Guard off)');
  assert.ok(err, 'the withdraw must stop with a reason');
});

test('AFP-RT-THIEF-3: withdrawing DRUGS by name is refused while the Bot Guard is off and the token code is unpinned/changed', async () => {
  const sent = [];
  let err = null;
  try { await go(stubChain(sent, false, 'de'.repeat(32) /* a real hash, not the pinned one */), 'DRUGS'); } catch (e) { err = e; }
  assert.equal(sent.length, 0, 'the hot key signed a DRUGS transfer with the Guard off and the code not checked');
  assert.ok(err, 'a refusal message is shown');
});
