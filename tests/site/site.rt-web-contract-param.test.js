'use strict';
// Audit regression test for AB-002 (from the audit's red-team web tests).
// Attack: a phishing link to the REAL domain, https://afewpools.com/?contract=<attacker contract>
// (or pools.html?contract=..., which forwards the query string). js/pools.js:9 replaces the pool contract with
// the query value, with no warning. Every add-liquidity / zap / remove / own-pool swap then approves the
// attacker contract and calls it with from = the user (pools.js:334-336, 378-381, swap.js:287-288). On Koinos an
// account without an authorize override that signs a transaction authorizes ANY contract_call check for itself
// inside that transaction, so the attacker contract can transfer every token the user holds, not just the
// approved amount. The site's review modal shows "Add liquidity to KOIN/vETH" with no contract address; Kondor
// gets plainAbis keyed by the attacker address (pools.js:21) so it decodes the call as a normal add_liquidity.
// ?rpc= is the same override for the node (pools.js:10); today the meta CSP connect-src blocks foreign hosts.
// Asserts the SAFE behaviour: on the production host the query string must not change the contract or node.
// FAILS on the current code (proof), PASSES once the override is removed or limited to localhost.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const ROOT = path.join(__dirname, '..', '..');
const src = f => fs.readFileSync(path.join(ROOT, f), 'utf8');
const EVIL = '1EvilAttackerContractXXXXXXXXXXXXX';
const EVIL_RPC = 'https://evil-node.example';

function loadPools(search) {
  const store = new Map();
  class Provider { constructor(urls) { this.urls = urls; } }
  class Contract {
    constructor(o) { this.id = o.id; this.functions = new Proxy({}, { get: () => async () => ({ result: {} }) }); }
  }
  const ctx = {
    console, URLSearchParams,
    setTimeout: () => 0, setInterval: () => 0, clearTimeout: () => {},
    CustomEvent: class { constructor(t, o) { this.type = t; this.detail = o && o.detail; } },
    location: { search, hash: '', hostname: 'afewpools.com', origin: 'https://afewpools.com', pathname: '/', href: 'https://afewpools.com/' + search },
    document: { addEventListener() {}, getElementById() { return null; } },
    localStorage: { getItem: k => (store.has(k) ? store.get(k) : null), setItem: (k, v) => store.set(k, String(v)), removeItem: k => store.delete(k) },
    fetch: async () => { throw new Error('offline'); },
    atob: s => Buffer.from(s, 'base64').toString('binary'),
    Provider, Contract, Transaction: {}, utils: { tokenAbi: {}, encodeBase58: () => '' },
    TOKEN_ABI: { methods: {} }, POOL_ABI: { methods: {} }, PERIPHERY_ABI: { methods: {} },
  };
  ctx.window = ctx;
  vm.createContext(ctx);
  vm.runInContext(src('js/pools-config.js'), ctx, { filename: 'pools-config.js' });
  vm.runInContext(src('js/pools.js'), ctx, { filename: 'pools.js' });
  return ctx;
}

test('baseline: without query parameters the configured pool contract is used', () => {
  const w = loadPools('');
  assert.strictEqual(w.AFP.CONTRACT, w.POOLS_CONFIG.contract);
});

test('attack ?contract=: a link must not swap the pool contract the user approves and calls', () => {
  const w = loadPools('?contract=' + EVIL);
  assert.strictEqual(w.AFP.CONTRACT, w.POOLS_CONFIG.contract,
    `ATTACK SUCCEEDED (contract override): afewpools.com/?contract=${EVIL} makes the page approve and call ${w.AFP.CONTRACT} instead of ${w.POOLS_CONFIG.contract}`);
  assert.strictEqual(w.AFP.pool && w.AFP.pool.id, w.POOLS_CONFIG.contract,
    'ATTACK SUCCEEDED (contract override): the pool Contract object used for add_liquidity/swap points at the attacker contract');
});

test('attack ?rpc=: a link must not choose the node that reports pools, balances and builds the transaction', () => {
  const w = loadPools('?rpc=' + encodeURIComponent(EVIL_RPC));
  assert.ok(!w.AFP.provider.urls.includes(EVIL_RPC),
    `ATTACK (rpc override): the page trusts ${EVIL_RPC} for reserves/minimums (only the meta CSP connect-src blocks it today)`);
});
