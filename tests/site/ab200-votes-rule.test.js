// AB-200: the page votes only on the rule the review screen showed. It reads the item's rule from the contract before the
// review and again right before signing; a changed rule, a token that is not official, or a node that does not answer
// sends nothing. (The contract itself fixes the rule when the item opens: Votes.ab200-ruleswap.spec.ts.)
const test = require('node:test');
const assert = require('node:assert');
const vm = require('node:vm');
const fs = require('fs');
const path = require('path');
const code = fs.readFileSync(path.join(__dirname, '../../js/roadmap-votes.js'), 'utf8');
const KOIN = '19GYjDBVXU7keLbYvMLazsGQn3GTWHjHkK', OTHER = '1NsQbH5AhQXgtSNg1ejpFqTi2hmCWz1eQS', WALLET = '1AnnWalletXXXXXXXXXXXXXXXXXXXXXXX';

// answer(phase) -> the item's tally, or null for a node that fails; phase is 'before' until the review screen was shown
function page(answer, mine = 0) {
  let phase = 'before';
  const sent = [], reviews = [];
  const li = { dataset: { item: 'poll' }, children: [], querySelector: s => (s === 'b' ? { textContent: 'Poll' } : null), appendChild() {} };
  const nodes = { roadmap: { addEventListener() {} } };
  class Contract { constructor() { this.functions = {
    get_tallies: async () => { const a = answer(phase); if (!a) throw new Error('node down'); return { result: { tallies: [{ item: 'poll', up: '0', down: '0', ...a }] } }; },
    get_vote: async () => ({ result: { value: mine } }),
  }; } }
  const ctx = { console: { warn() {} }, setTimeout: () => 0, setInterval: () => 0, Contract,
    document: { readyState: 'complete', getElementById: id => nodes[id] || null, querySelectorAll: () => [li], createElement: () => ({}) },
    AFP_VIEW: 'roadmap', AFP_TEST: true, POOLS_CONFIG: { votes: '1Votes' }, VOTES_ABI: {}, OFFICIAL_TOKENS: { koinos: [{ sym: 'KOIN', id: KOIN, dec: 8 }] },
    AFP: { provider: {}, esc: String, wallet: WALLET, W: {}, onRefresh: [], ensureConnected: async () => true, guarded: f => f, op: async (c, fn, args) => ({ fn, args }),
      review: async r => { reviews.push(r); phase = 'after'; return true; }, send: async ops => { sent.push(ops); } } };
  ctx.window = ctx;
  vm.createContext(ctx); vm.runInContext(code, ctx);
  return { sent, reviews, vote: c => ctx.AFPVotesTest.vote(li, c) };
}
const one = { mode: 0, open: true }, koin = { mode: 1, token: KOIN, open: true }, other = { mode: 1, token: OTHER, open: true };

test('an unchanged rule: the vote is sent', async () => {
  for (const r of [one, koin]) {
    const p = page(() => r); await p.vote(1);
    assert.strictEqual(p.sent.length, 1); assert.strictEqual(p.sent[0][0].args.choice, 1);
  }
});
test('a rule changed while the review screen was open: nothing is sent', async () => {
  for (const [a, b] of [[one, other], [koin, other], [one, koin], [koin, one], [one, { mode: 0, open: false }]]) {
    const p = page(ph => (ph === 'before' ? a : b));
    await assert.rejects(p.vote(1), /changed since you opened this screen\. Nothing was sent/, JSON.stringify([a, b]));
    assert.strictEqual(p.reviews.length, 1); assert.strictEqual(p.sent.length, 0);
  }
});
test('a rule token that is not official: no review, nothing sent', async () => {
  const p = page(() => other); await p.vote(1);
  assert.strictEqual(p.reviews.length, 0); assert.strictEqual(p.sent.length, 0);
});
test('a node that stops answering: nothing is sent on an old copy of the rule', async () => {
  const p = page(ph => (ph === 'before' ? one : null));
  await assert.rejects(p.vote(1), /could not be read from the chain\. Nothing was sent/);
  assert.strictEqual(p.sent.length, 0);
});
test('the page list could not be refreshed: the rule read for this vote decides, not the old list', async () => {
  let n = 0;
  const p = page(() => { n++; return n === 1 ? one : n === 2 ? null : other; }); // loaded once, then the refresh fails, then the rule reads other
  await new Promise(r => setImmediate(r)); await p.vote(1);
  assert.strictEqual(p.reviews.length, 0); assert.strictEqual(p.sent.length, 0);
});
test('taking a vote back still works (it calls no token), also after the item closed', async () => {
  const p = page(() => ({ mode: 0, open: false }), 1); await p.vote(1);
  assert.strictEqual(p.sent.length, 1); assert.strictEqual(p.sent[0][0].args.choice, 0);
});
