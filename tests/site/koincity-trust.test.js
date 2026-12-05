'use strict';
// KoinCity view token trust on the real page code (audit round 3, AB-042): known-code tokens are re-read after
// Confirm, blocked tokens get no button, and the lock creator's words are escaped and labelled as theirs.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const ROOT = path.join(__dirname, '..', '..');
const src = f => fs.readFileSync(path.join(ROOT, f), 'utf8');
const ME = '1AWBxG97KSXZmeYKRTX8LnCRY9g3R8wjSU';
const MAKER = '1Q9o3uTa6L9XMFeUM5yfZyYuyGxn1ai2gx';
const TPL = '1NHcY1gpZAA7JL4mUsk8tVAhwCHAFQaiKB'; // an unlisted token on the known KoinCity code
const KNOWN = 'ad3776a10baeca82b244292daef4217fc09071e1faa920838f1d979c9ea223dc';
const flush = async (n = 40) => { for (let i = 0; i < n; i++) await new Promise(r => setImmediate(r)); };

async function page({ locks, hashes = [], blocked = {} }) {
  const els = {};
  const el = id => els[id] || (els[id] = { id, textContent: '', innerHTML: '', listeners: {}, addEventListener(t, f) { this.listeners[t] = f; } });
  const doc = {}, reviews = [], sends = [], errors = [], pending = [];
  let reads = 0;
  class Contract {
    constructor(o) {
      this.id = o.id;
      const ok = v => Promise.resolve({ result: v });
      this.functions = {
        getTotalStakes: () => ok({ value: '0' }),
        getStakes: () => ok({ stake_info_entry: [] }),
        getMyTokenLocksCount: () => ok({ value: String(locks.length) }),
        getMyTokenLocks: ({ start, limit }) => ok({ value: locks.slice(start - 1, start - 1 + limit) }),
        unlockTokenLock: args => Promise.resolve({ operation: { call_contract: { contract_id: this.id, method: 'unlockTokenLock', args } } }),
      };
    }
  }
  const ctx = {
    console: { log() {}, warn() {}, error() {} }, setTimeout, clearTimeout, Contract,
    document: { getElementById: el, addEventListener: (t, f) => { doc[t] = f; } },
    addEventListener() {}, AFP_VIEW: 'koincity',
    KOINCITY_ABI: { staking: { methods: {} }, lock: { methods: {} } },
    AFPSwapEngine: { allowListed: () => false },
  };
  ctx.window = ctx;
  ctx.AFP = {
    wallet: ME, short: a => String(a).slice(0, 6) + '…',
    provider: { invokeGetContractMetadata: async () => ({ value: { hash: hashes[Math.min(reads++, hashes.length - 1)] } }) },
    review: async o => { reviews.push(o); return true; },
    send: async ops => { sends.push(ops); return {}; },
    guarded: fn => () => { const p = Promise.resolve().then(fn).catch(e => errors.push(e)); pending.push(p); return p; },
  };
  vm.createContext(ctx);
  vm.runInContext(src('js/official-tokens.js'), ctx);
  vm.runInContext(src('js/token-safety.js'), ctx);
  ctx.AFPSafety = Object.assign({}, ctx.AFPSafety, { BLOCKED: blocked });
  vm.runInContext(src('js/koincity.js'), ctx);
  doc.DOMContentLoaded();
  await flush();
  const claim = async () => {
    el('koincity').listeners.click({ target: { closest: () => ({ disabled: false, dataset: { kc: 'release', i: '0' } }) } });
    await flush(); await Promise.all(pending); await flush();
  };
  return { html: () => el('kcList').innerHTML, claim, reviews, sends, errors };
}
const lock = (token, desc = 'Team') => ({
  lock_id: 7,
  lock_params: { locks_item: { token, owner: MAKER, receiver: ME, startDate: '1', endDate: '1000', amount: '500000000', description: desc, claimed: false }, blocktime: '2000' },
  token_info: { symbol: 'TPL', decimals: 8 },
});

test('a token on the known KoinCity code is shown as such and claims with no warning', async () => {
  const p = await page({ locks: [lock(TPL)], hashes: [KNOWN] });
  assert.match(p.html(), /known KoinCity token code/);
  await p.claim();
  assert.strictEqual(p.sends.length, 1);
  assert.ok(!p.reviews[0].warn, 'no warning for known code');
});

test('known code is read again after Confirm: a code change during the review sends nothing', async () => {
  const p = await page({ locks: [lock(TPL)], hashes: [KNOWN, 'f'.repeat(64)] });
  await p.claim();
  assert.strictEqual(p.sends.length, 0, 'nothing reaches the wallet');
  assert.match(String(p.errors[0] && p.errors[0].message), /code of token .* changed/);
});

test('a blocked token gets no Claim button', async () => {
  const p = await page({ locks: [lock(TPL)], hashes: [KNOWN], blocked: { [TPL]: 'scam' } });
  assert.match(p.html(), /BLOCKED/);
  assert.doesNotMatch(p.html(), /data-kc="release"/);
});

test('the creator\'s note is escaped and labelled as theirs, never the page\'s own text', async () => {
  const p = await page({ locks: [lock(TPL, '<img src=x onerror=alert(1)>A Few Pools airdrop')], hashes: [KNOWN] });
  assert.doesNotMatch(p.html(), /<img/);
  assert.match(p.html(), /Note from its creator \(not from A Few Pools\): “&lt;img/);
  assert.match(p.html(), new RegExp('Made by: ' + MAKER));
});
