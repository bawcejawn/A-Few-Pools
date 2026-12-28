// A Koinos block can hold a claim and still have reverted it, or nobody can say. Then the page never says "Done", and
// because the secret may be public, "press Claim again right away" stays whatever fails next. The page's own claim step
// runs here with the real send code from kt/ and a pretend node; keys are made at run time.
'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const ROOT = path.join(__dirname, '..', '..');
globalThis.window = globalThis; globalThis.self = globalThis;
require('../../vendor/koilib-9.4.1.min.js');
const { Signer } = globalThis;
const app = fs.readFileSync(path.join(ROOT, 'js/xchain-page.js'), 'utf8');
const cut = (from, to) => { const a = app.indexOf(from), b = app.indexOf(to, a); assert.ok(a > 0 && b > a, from); return app.slice(a, b); };
const imp = (p) => import(pathToFileURL(path.join(ROOT, p)).href);

const CHAIN = Buffer.from([0x12, 0x20, ...new Array(32).fill(7)]).toString('base64url');
const newSigner = () => new Signer({ privateKey: require('node:crypto').randomBytes(32).toString('hex') });
const HTLC = newSigner().getAddress();
const AGAIN = /secret may be public now: press Claim again right away/;

/** answer: good | reverted | unreadable */
function node(answer) {
  const sent = [];
  return {
    sent, getChainId: async () => CHAIN, getNextNonce: async () => 'KAE=', getNonce: async () => 0, getAccountRc: async () => '1000000000',
    getHeadInfo: async () => ({ head_topology: { id: '0xhead', height: '9' } }),
    call: async (method) => {
      if (!method.startsWith('block_store.')) return {};
      if (answer === 'unreadable') throw new Error('Failed to fetch');
      const reverted = answer === 'reverted';
      return { block_items: [{ receipt: { transaction_receipts: sent.map((id) => ({ id, reverted, logs: reverted ? ['transaction reverted: insufficient rc'] : [] })) } }] };
    },
    sendTransaction: async (t, broadcast = true) => {
      if (broadcast) sent.push(t.id);
      return { transaction: { ...t, wait: async () => ({ blockId: '0xb', blockNumber: 9 }) }, receipt: { id: t.id, rc_used: '1', events: [], logs: [] } };
    },
  };
}
const viaKt = (answer) => async (marking) => {
  const { signAndSend } = await imp('kt/tools/escrow/src/escrow.js');
  const { buildKoinosClaimOperations } = await imp('kt/tools/cross-chain-swap/src/koinos.js');
  const signer = newSigner(), provider = node(answer);
  await signAndSend({ provider, signer, chainId: CHAIN, network: 'test', payer: signer.getAddress(), operations: await buildKoinosClaimOperations(HTLC, 7n, '0x' + 'ab'.repeat(32)), rcLimit: 1000n, waitMs: 1000, onStep: marking, retryNote: 'Claiming again is safe.' });
  assert.strictEqual(provider.sent.length, 1);
  return { payout: 'paid' };
};
const fails = (m) => async () => { throw new Error(m); };

async function press({ tried = false, claim, lock = {}, nodeDown = false, risk = '', now = 1000, makerLockClaimed = false } = {}) {
  const offer = { hashlock: 'ab', makerReceive: '1Me', want: { contract: HTLC } };
  const s = { offer, want: { kind: 'koinos' }, takerLock: { id: 1, state: 1, deadline: 9_000_000 }, claimTried: tried, secret: 'x' };
  const box = { checked: tried }, down = () => { throw new Error('Failed to fetch'); };
  const env = {
    s, offer, state: { claimsSent: new Set() }, step() {}, $: () => box, riskAccepted() { if (risk) throw new Error(risk); },
    readLock: async () => (nodeDown ? down() : { ...s.takerLock, ...lock }), nowOn: async () => (nodeDown ? down() : now),
    planActions: () => ({ actions: [{ id: 'claim-want' }], warnings: [] }), withFeeChecks: (p) => p, secretMayBePublic: (x) => x.claimTried || makerLockClaimed, backupOffer: () => null,
    claim: (c, k, i, x, r, marking) => claim(marking), timeLeft: () => '2 h',
  };
  const run = new Function(...Object.keys(env), `${cut('function walletError(e)', '// ---------- chains')}\nreturn ({ ${cut("    'claim-want': async () => {", "    'claim-give': async")} })['claim-want'];`)(...Object.values(env));
  try { return { said: await run(), error: '', s, box }; } catch (e) { return { said: '', error: e.message, s, box }; }
}

test('a claim its block reverted, and one whose receipt can not be read: never "Done", always "press Claim again"', async () => {
  assert.match((await press({ claim: viaKt('good') })).said, /^Done: you got the coins at 1Me/);
  const [bad, unread] = await Promise.all([press({ claim: viaKt('reverted') }), press({ claim: viaKt('unreadable') })]);
  assert.match(bad.error, /^It failed on chain, so nothing changed .*insufficient rc/);
  assert.match(unread.error, /^It was sent \(transaction 0x[0-9a-f]+\), but the result is not confirmed\. Claiming again is safe\./);
  for (const r of [bad, unread]) {
    assert.match(r.error, AGAIN); assert.doesNotMatch(r.error, /Nothing was sent/);
    assert.deepStrictEqual([r.said, r.s.claimTried, r.box.checked], ['', true, true], 'the next press is a retry');
  }
});

test('after a sent claim every later failure keeps the warning; before one, a "no" is just a "no"', async () => {
  const first = await press({ claim: fails('user rejected') });
  assert.deepStrictEqual([first.error, first.s.claimTried], ['user rejected', false], 'nothing left the wallet');
  for (const o of [{ claim: fails('user rejected') }, { nodeDown: true }, { risk: 'Tick the box first. Nothing was sent.' }, { lock: { state: 0, deadline: 0 }, claim: fails('no such lock') }]) {
    assert.match((await press({ tried: true, ...o })).error, AGAIN);
  }
});

test('a claim that landed after all says Done; a closed lock never says "press Claim again"', async () => {
  assert.match((await press({ tried: true, lock: { state: 2 } })).said, /^Done: /);
  assert.match((await press({ tried: true, lock: { state: 2, payout: 2 } })).said, /^Claimed: .*refused to pay you right now/);
  for (const o of [{ lock: { state: 3 } }, { now: 9_000_000 }]) {
    const { error } = await press({ tried: true, claim: fails('closed'), ...o });
    assert.match(error, /no longer open to claim/); assert.doesNotMatch(error, /press Claim again/);
  }
});

test('the taker\'s "lock already sent" note: kept when nobody answered, dropped when the block refused the lock', async () => {
  // the page's own lock step and note, run with a send that fails each way
  const step = cut('      let lock;\n      try {\n        lock = await lockOn(', '      const reply = linkFor(offer, lock.id);');
  const lockOn = cut('async function lockOn(', "  assertCanLock(chain, { contract });") + '}\n';
  for (const [flag, at, kept] of [['revertedInBlock', ['sign', 'send', 'wait'], false], ['unconfirmed', ['sign', 'send'], true], ['none', ['sign'], false]]) {
    const store = new Map();
    const env = {
      localStorage: { setItem: (k, v) => store.set(k, v), removeItem: (k) => store.delete(k) }, termsAgreed: async () => {}, kProvider: () => ({}), koinosLockFees: () => null,
      window: { kondor: { getSigner: () => ({}) } }, step() {}, sender: 'a', deadline: 1, s: { want: { kind: 'koinos', rpc: '' } },
      offer: { hashlock: 'ab', makerReceive: '1Me', want: { contract: HTLC, token: 't', amount: '1' } },
      sendKoinosAction: async ({ onStep }) => { at.forEach(onStep); throw Object.assign(new Error('x'), { [flag]: true }); },
    };
    const note = cut('const SENT_PREFIX = ', 'async function lockSentNote(').replace(/\/\*\*[\s\S]*$|\/\/[^\n]*\n(?=\s*$)/, '');
    const run = new Function(...Object.keys(env), `${note}\n${lockOn}\nreturn (async () => { ${step} })();`);
    await assert.rejects(run(...Object.values(env)), /x/);
    assert.strictEqual(store.size === 1, kept, flag);
  }
});

test('the maker\'s own lock landed but could not be read back: "it was sent", never "nothing was sent, try again"', async () => {
  const { describeError } = await imp('kt/tools/escrow/src/escrow.js');
  const make = cut("  let at = 'sign';", '// The swap backup: shown as text');
  assert.match(make, /deadline \}, \(x\) => \{ at = x; show\(x\); \}\);/); assert.match(make, /describeError\(e, at\)/);
  const e = Object.assign(new Error('The node did not answer in time.'), { name: 'NodeError', kind: 'timeout' });
  assert.match(describeError(e, 'confirm'), /^It was sent/);
});

test('the maker\'s own lock was already claimed: the secret is public, so a failed press says to hurry too', async () => {
  const r = await press({ makerLockClaimed: true, nodeDown: true });
  assert.match(r.error, /Your own lock was already claimed, so your secret may be public now: press Claim again right away/);
  assert.match(app, /what === 'claim-want' && state\.swap && secretMayBePublic\(state\.swap\) \? ' Do it right away/);
});
