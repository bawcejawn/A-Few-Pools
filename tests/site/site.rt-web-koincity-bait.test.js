'use strict';
// Audit Bot red-team (WEB ATTACKER) test, A Few Pools commit b8b3564 (fix check). Added with the AB-042 fix
// (audit round 3); ROOT adjusted for tests/site/, nothing else changed.
// Attack: "claim your airdrop" through the KoinCity stakes view (./?view=koincity, js/koincity.js).
// Anyone can create a KoinCity token lock for ANY receiver (locks_item.owner != receiver is the normal case, and the
// lock contract has lock_setReceiver), with ANY token contract, any description and an end date in the past.
// pickLocks (koincity.js:49-63) keeps every lock whose receiver is the connected wallet; it never looks at
// locks_item.token. The page then shows "<description>  Locked: 50,000 <symbol>  Ready to claim" with a Claim
// button, where description and symbol come from the attacker (token_info is read from the attacker's own token
// contract), and the review box (koincity.js:181) shows only "Lock / You get 50,000 VHP / To <you>": no token address,
// no warning. Claim calls unlockTokenLock, which makes the lock contract call the attacker token's transfer inside a
// transaction the victim signed. On Koinos an account without an authorize override that signed the transaction
// passes check_authority for ANY contract in it (the premise of AB-002 / KX-33), so the attacker token can call
// KOIN.transfer(victim -> attacker) (and VHP, vUSDT...) and empty the wallet. Kondor only shows the outer call
// "unlockTokenLock { value: 7 }". The same holds for Claim on a stake pool whose rewardsToken (create_arguments,
// chosen by the pool creator) is attacker code (koincity.js:28-41 drop the token addresses).
// Asserts the SAFE behaviour: a lock / reward in a token that is not official (or otherwise vetted) is either not
// offered, refused before signing, or the review box names the token's full address with an explicit warning.
// Fails if the attack works (one click on "Claim" + "Confirm" reaches the wallet with no such warning).
// Non-regression: a lock of an official token (UP) still reaches the wallet.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const ROOT = path.join(__dirname, '..', '..');
const src = f => fs.readFileSync(path.join(ROOT, f), 'utf8');

const ME = '1AWBxG97KSXZmeYKRTX8LnCRY9g3R8wjSU';
const ATTACKER = '1EvAttackerXXXXXXXXXXXXXXXXXXXXXXX';
const EVIL_TOKEN = '1EviLTokenCodeXXXXXXXXXXXXXXXXXXXX'; // a token contract the attacker wrote
const UP = '17t977jJZ7DYKPQsjqtStbpvmde1DditXW';    // official (js/official-tokens.js)
const WARN = /unvetted|not (on )?(the |our )?official|not on (any|a|the) (token )?list|unknown token|unchecked|not checked|its own code|own code runs|can move/i;

async function flush(n = 30) { for (let i = 0; i < n; i++) await new Promise(r => setImmediate(r)); }

// Runs the real page code of js/koincity.js (browser branch) with the wallet code stubbed; the "victim" confirms
// every review box. Returns what the review box showed and what reached the wallet.
async function claimFlow({ locks = [], stakes = [], kind }) {
  const els = {};
  const el = id => els[id] || (els[id] = { id, textContent: '', innerHTML: '', hidden: false, listeners: {}, addEventListener(t, f) { this.listeners[t] = f; } });
  const docListeners = {}, winListeners = {};
  const reviews = [], sends = [], errors = [], pending = [];
  class Contract {
    constructor(o) {
      this.id = o.id;
      const ok = v => Promise.resolve({ result: v });
      this.functions = {
        getTotalStakes: () => ok({ value: String(stakes.length) }),
        getStakes: ({ start, limit }) => ok({ stake_info_entry: stakes.filter(e => e.contract <= start && e.contract > start - limit) }),
        getMyTokenLocksCount: () => ok({ value: String(locks.length) }),
        getMyTokenLocks: ({ start, limit }) => ok({ value: locks.slice(start - 1, start - 1 + limit) }),
        unlockTokenLock: (args) => Promise.resolve({ operation: { call_contract: { contract_id: this.id, method: 'unlockTokenLock', args } } }),
        claim: (args) => Promise.resolve({ operation: { call_contract: { contract_id: this.id, method: 'claim', args } } }),
        unstake: (args) => Promise.resolve({ operation: { call_contract: { contract_id: this.id, method: 'unstake', args } } }),
      };
    }
  }
  const ctx = {
    console: { log() {}, warn() {}, error() {} }, setTimeout, clearTimeout, setInterval: () => 0,
    Contract,
    document: {
      getElementById: el,
      addEventListener: (t, f) => { docListeners[t] = f; },
      querySelector: () => null, querySelectorAll: () => [], readyState: 'loading',
    },
    addEventListener: (t, f) => { winListeners[t] = f; },
    AFP_VIEW: 'koincity',
    KOINCITY_ABI: { staking: { methods: {} }, lock: { methods: {} } },
    AFPSwapEngine: { allowListed: id => [UP, '19GYjDBVXU7keLbYvMLazsGQn3GTWHjHkK', '12Y5vW6gk8GceH53YfRkRre2Rrcsgw7Naq'].includes(id), tokens: () => [], tok: () => null },
  };
  ctx.window = ctx; ctx.self = ctx;
  ctx.AFP = {
    provider: {}, wallet: ME, W: { busy: false },
    addAbi() {}, short: a => String(a).slice(0, 6) + '…', esc: s => String(s),
    review: async opts => { reviews.push(opts); return true; },           // the victim presses Confirm
    send: async (ops, label) => { sends.push({ ops, label }); return {}; },
    guarded: fn => (...a) => { const p = Promise.resolve().then(() => fn(...a)).catch(e => errors.push(e)); pending.push(p); return p; },
    ensureConnected: async () => true,
  };
  vm.createContext(ctx);
  vm.runInContext(src('js/official-tokens.js'), ctx, { filename: 'official-tokens.js' });
  vm.runInContext(src('js/koincity.js'), ctx, { filename: 'koincity.js' });
  assert.strictEqual(typeof docListeners.DOMContentLoaded, 'function', 'harness: koincity.js no longer waits for DOMContentLoaded (re-check this test)');
  docListeners.DOMContentLoaded();
  await flush();
  assert.doesNotMatch(el('kcNote').textContent, /Could not read KoinCity/, 'harness: the stubbed contract reads failed (re-check this test)');
  const click = el('koincity').listeners.click;
  assert.strictEqual(typeof click, 'function', 'harness: no click handler on #koincity (re-check this test)');
  click({ target: { closest: () => ({ disabled: false, dataset: { kc: kind, i: '0' } }) } });
  await flush();
  await Promise.all(pending);
  await flush();
  return { reviews, sends, errors, html: el('kcList').innerHTML };
}

const lock = (token, sym, desc) => ({
  lock_id: 7,
  lock_params: { locks_item: { token, owner: ATTACKER, receiver: ME, startDate: '1', endDate: '1000', amount: '5000000000000', description: desc, claimed: false }, blocktime: '2000' },
  token_info: { name: sym, symbol: sym, decimals: 8 },
});

function assertSafe(r, what) {
  if (!r.sends.length) return; // not offered or refused before the wallet: safe
  const shown = JSON.stringify(r.reviews);
  assert.ok(shown.includes(EVIL_TOKEN) && WARN.test(shown),
    `ATTACK WORKS (${what}): one click on Claim reached the wallet for a token the site never vetted (${EVIL_TOKEN}), and the review box showed only ${JSON.stringify(r.reviews.map(x => x.rows))} with no token address or warning. The attacker token's code runs inside the victim's signed transaction.`);
}

test('attack: a token lock an attacker made for the victim, in the attacker\'s own token, is not a one-click Claim', async () => {
  const r = await claimFlow({ kind: 'release', locks: [lock(EVIL_TOKEN, 'VHP', 'A Few Pools VHP airdrop: claim now')] });
  assertSafe(r, 'token lock bait');
});

test('attack: Claim on a stake pool whose rewards token is attacker code is not sent without naming that token', async () => {
  const entry = {
    contract: 1, ended: true,
    stake_contract_info_result: {
      create_arguments: { user: ATTACKER, title: 'Official KOIN staking rewards', stakingToken: UP, rewardsToken: EVIL_TOKEN },
      staking_token: { symbol: 'UP', decimals: '8' }, rewards_token: { symbol: 'KOIN', decimals: '8' },
    },
    user_info_result: { staked: '0', current_user_rewards: '100000000000' },
  };
  const r = await claimFlow({ kind: 'claim', stakes: [entry] });
  assertSafe(r, 'stake rewards bait');
});

test('non-regression: a ready lock of an official token still reaches the wallet (harness check)', async () => {
  const r = await claimFlow({ kind: 'release', locks: [lock(UP, 'UP', 'Team')] });
  assert.deepStrictEqual(r.errors.map(e => String(e && e.message || e)), [], 'no error for an official-token lock');
  assert.strictEqual(r.sends.length, 1, 'an official-token lock must stay claimable (the fix must not block legitimate use)');
  assert.strictEqual(r.sends[0].ops[0].call_contract.method, 'unlockTokenLock');
});
