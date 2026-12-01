'use strict';
// Audit regression test for AB-012 (from the audit's red-team web tests).
// Attack: skipping the Terms of Use gate on the Ethereum tab. js/terms-gate.js promises the gate runs on every
// wallet connect and before the first transaction of a visit. The Koinos send() calls TermsGate.beforeSend
// (pools.js:554, wallet.js:143), but the Ethereum swap() never does (eth-swap.js:288-331), and the account can be set
// without connect(): MetaMask's accountsChanged event (eth-swap.js:354) sets ACC for a site that has MetaMask
// permission from an earlier visit. A link like afewpools.com/?eth=1&efrom=ETH&eto=vKOIN&eamt=1 then goes straight
// to eth_sendTransaction for a swap (with the 0.1% fee) without the gate in this visit.
// Asserts the SAFE behaviour: when the gate says no, no Ethereum transaction is requested. FAILS on current code.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const ROOT = path.join(__dirname, '..', '..');
const src = f => fs.readFileSync(path.join(ROOT, 'js', f), 'utf8');
const WORD = '0x' + (10n ** 18n).toString(16).padStart(64, '0');

test('attack: Ethereum swap must not be sent without passing the Terms gate in this visit', async () => {
  const els = {};
  const el = id => els[id] || (els[id] = {
    id, value: '', innerHTML: '', textContent: '', hidden: false, disabled: false, readOnly: true, onclick: null, onchange: null,
    setAttribute() {}, addEventListener() {}, scrollIntoView() {}, classList: { toggle() {} }, closest() { return null; },
  });
  const ready = [], sent = [], handlers = {};
  let asked = 0;
  const ethereum = {
    request: async ({ method }) => {
      if (method === 'eth_chainId') return '0x1';
      if (method === 'eth_getBalance') return '0x' + (10n ** 20n).toString(16);
      if (method === 'eth_call') return WORD;
      if (method === 'eth_sendTransaction') { sent.push(method); return '0x' + 'ab'.repeat(32); }
      if (method === 'eth_requestAccounts') return ['0x1111111111111111111111111111111111111111'];
      throw new Error('unexpected ' + method);
    },
    on: (ev, fn) => { handlers[ev] = fn; },
  };
  const ctx = {
    console, URLSearchParams, setTimeout, clearTimeout,
    CustomEvent: class { constructor(t, o) { this.type = t; this.detail = o && o.detail; } },
    location: { search: '?eth=1&efrom=ETH&eto=vKOIN&eamt=1', hostname: 'afewpools.com' },
    document: { activeElement: null, getElementById: el, querySelectorAll: () => [], addEventListener: (t, f) => { if (t === 'DOMContentLoaded') ready.push(f); } },
    addEventListener() {}, dispatchEvent() {},
    fetch: async (url, opt) => {
      const { method } = JSON.parse(opt.body);
      const result = method === 'eth_getTransactionReceipt' ? { status: '0x1' } : WORD;
      return { json: async () => ({ jsonrpc: '2.0', id: 1, result }) };
    },
    ethereum,
    TermsGate: { connect: async () => { asked++; return false; }, beforeSend: async () => { asked++; return false; } },
  };
  ctx.window = ctx;
  vm.createContext(ctx);
  vm.runInContext(src('pools-config.js'), ctx, { filename: 'pools-config.js' });
  vm.runInContext(src('eth-abi.js'), ctx, { filename: 'eth-abi.js' });
  vm.runInContext(src('eth-swap.js'), ctx, { filename: 'eth-swap.js' });
  el('swapE'); el('slip');
  for (const f of ready) f();
  assert.ok(handlers.accountsChanged, 'harness: eth-swap did not wire accountsChanged');
  // MetaMask (permission from an earlier visit) reports an account: no connect(), no gate
  handlers.accountsChanged(['0x1111111111111111111111111111111111111111']);
  el('eIn').value = '0.01';
  await el('eGo').onclick();
  assert.strictEqual(sent.length, 0,
    `ATTACK SUCCEEDED (Terms gate skipped): eth_sendTransaction was requested ${sent.length}x while TermsGate was asked ${asked}x and refused. eSteps: ${el('eSteps').innerHTML.slice(0, 200)}`);
});
