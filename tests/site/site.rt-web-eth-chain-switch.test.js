'use strict';
// Audit Bot red-team (WEB ATTACKER) test, A Few Pools commit 89c4f22.
// Attack: the Ethereum swap checks the network only once. eth-swap.js swap() calls mainnet() at the start
// (eth-swap.js:306), then may spend minutes on the USDT reset, the token approval and the Permit2 approval
// (each waits for a receipt from the PUBLIC mainnet node, eth-swap.js:207-215), simulates on the public mainnet node,
// and finally sends the Universal Router call through MetaMask (eth-swap.js:345) without checking eth_chainId again
// and without any chainChanged handler. If the wallet's network changes in between (the user switches, or a wallet
// / malicious extension or a phishing "switch network" prompt on another tab does it), the swap transaction,
// built and simulated for Ethereum mainnet addresses (0x66a9... router, Permit2, the fee address), is sent to
// whatever chain the wallet is on. Those addresses are different contracts (or unowned) on other chains, and the
// receipt polling still asks the mainnet node, so the page can't tell what happened.
// Asserts the SAFE behaviour: no swap transaction is requested while the wallet is not on chain 0x1.
// Fails if the attack works.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const ROOT = path.join(__dirname, '..', '..');
const src = f => fs.readFileSync(path.join(ROOT, 'js', f), 'utf8');
const WORD = '0x' + (10n ** 18n).toString(16).padStart(64, '0');
const UR = '0x66a9893cc07d91d95644aedd05d03f95e1dba8af';

test('attack: the final Uniswap swap must not be sent after the wallet moved off Ethereum mainnet', async () => {
  const els = {};
  const el = id => els[id] || (els[id] = {
    id, value: '', innerHTML: '', textContent: '', hidden: false, disabled: false, readOnly: true, onclick: null, onchange: null,
    setAttribute() {}, addEventListener() {}, scrollIntoView() {}, classList: { toggle() {} }, closest() { return null; },
  });
  const ready = [], handlers = {}, sent = [];
  let chain = '0x1';
  const ethereum = {
    request: async ({ method, params }) => {
      if (method === 'eth_chainId') return chain;
      if (method === 'wallet_switchEthereumChain') { chain = params[0].chainId; return null; }
      if (method === 'eth_requestAccounts') return ['0x1111111111111111111111111111111111111111'];
      if (method === 'eth_getBalance') return '0x' + (10n ** 20n).toString(16);
      if (method === 'eth_call') return WORD;
      if (method === 'eth_sendTransaction') {
        sent.push({ to: String(params[0].to).toLowerCase(), chain });
        // while the user confirms the Permit2 approval, the wallet ends up on another network (Polygon)
        if (sent.length === 1) { chain = '0x89'; if (handlers.chainChanged) handlers.chainChanged('0x89'); }
        return '0x' + String(sent.length).padStart(64, '0');
      }
      throw new Error('unexpected ' + method);
    },
    on: (ev, fn) => { handlers[ev] = fn; },
  };
  const ctx = {
    console, URLSearchParams, setTimeout, clearTimeout,
    CustomEvent: class { constructor(t, o) { this.type = t; this.detail = o && o.detail; } },
    location: { search: '?eth=1&efrom=USDC&eto=vKOIN&eamt=1', hostname: 'afewpools.com' },
    document: { activeElement: null, getElementById: el, querySelectorAll: () => [], addEventListener: (t, f) => { if (t === 'DOMContentLoaded') ready.push(f); } },
    addEventListener() {}, dispatchEvent() {},
    // the public Ethereum node (quotes, allowances, simulation, receipts): always mainnet, always fine
    fetch: async (url, opt) => {
      const { method } = JSON.parse(opt.body);
      const result = method === 'eth_getTransactionReceipt' ? { status: '0x1' } : WORD;
      return { json: async () => ({ jsonrpc: '2.0', id: 1, result }) };
    },
    ethereum,
    TermsGate: { connect: async () => true, beforeSend: async () => true },
  };
  ctx.window = ctx;
  vm.createContext(ctx);
  vm.runInContext(src('pools-config.js'), ctx, { filename: 'pools-config.js' });
  vm.runInContext(src('eth-abi.js'), ctx, { filename: 'eth-abi.js' });
  vm.runInContext(src('eth-swap.js'), ctx, { filename: 'eth-swap.js' });
  el('swapE'); el('slip').value = '0.5';
  for (const f of ready) f();
  el('eIn').value = '1';
  await el('eGo').onclick(); // first press: connect (Terms agreed in the mock)
  await el('eGo').onclick(); // second press: approvals + swap
  const swaps = sent.filter(s => s.to === UR);
  assert.ok(sent.length >= 1, `harness: no transaction was requested at all (eSteps: ${el('eSteps').innerHTML.slice(0, 200)})`);
  const offChain = swaps.filter(s => s.chain !== '0x1');
  assert.strictEqual(offChain.length, 0,
    `ATTACK SUCCEEDED (wrong network): the Universal Router swap was sent while the wallet was on chain ${offChain.map(s => s.chain).join(',')}; requests: ${JSON.stringify(sent)}`);
});
