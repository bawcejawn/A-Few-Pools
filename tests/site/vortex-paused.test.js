// The Vortex bridge was hacked on 2026-12-10 and is paused since 2026-12-12; koinos.io says not to use it and not to buy
// vKOIN. No page may link to it, plan a route over it, or offer to buy vKOIN. Selling vKOIN stays possible.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const ROOT = path.join(__dirname, '..', '..');
const src = f => fs.readFileSync(path.join(ROOT, f), 'utf8');
const files = [...fs.readdirSync(ROOT).filter(f => f.endsWith('.html')), ...fs.readdirSync(path.join(ROOT, 'js')).map(f => 'js/' + f)];
const wait = ms => new Promise(r => setTimeout(r, ms));

function elements() {
  const els = {};
  return id => els[id] || (els[id] = {
    id, value: '', innerHTML: '', textContent: '', hidden: false, disabled: false, checked: false, style: {}, dataset: {},
    setAttribute() {}, addEventListener() {}, scrollIntoView() {}, classList: { toggle() {} }, closest: () => null, querySelectorAll: () => [],
  });
}

test('no page or script links to the bridge or tells people to bridge or buy vKOIN', () => {
  for (const f of files) {
    const s = src(f).replace(/^\s*\/\/.*$/gm, '');
    assert.ok(!/https?:\/\/(www\.|app\.)?vortexbridge\.io/i.test(s), f + ' links to the Vortex bridge');
    assert.ok(!/bridge (it|them)[^.]{0,30} with Vortex|keep the extra KOIN|gap you can capture|Bridges 1:1 to/i.test(s), f);
  }
  for (const f of ['route.html', 'learn.html', 'index.html', 'vhp.html', 'js/xchain.js', 'js/official-tokens.js']) assert.match(src(f), /paused/, f + ' does not say the bridge is paused');
  assert.match(src('js/i18n-es.js'), /No uses el puente Vortex ni compres vKOIN/);
});

// ---------- Best route page ----------
const K = { KOIN: '19GYjDBVXU7keLbYvMLazsGQn3GTWHjHkK', vUSDT: '12VoHz41a4HtfiyhTWbg9RXqGMRbYk6pXh', vUSDC: '1N8iYrYEJdCVK1rhbqv3qZUzHcpoeKmFnj', vETH: '1Tf1QKv3gVYLjq34yURSHw5ErTYbFjqTG' };
const VK = '0xa50ad3a559a10f384a5bb2e27516f63e0b937b1a', WETH = '0xc02aaa39b223fe8d0a0e5c4f27ead9083c756cc2';
// paused: true (as the site ships), false (the switch turned back), null (js/eth-swap.js did not load)
async function bestRoute(query, paused = true, during) {
  const el = elements(), ready = [];
  const pair = (s, r0, r1) => ({ reserve0: r0, reserve1: r1, reserveUSD: 5e4, token0: { id: 'koin', symbol: 'KOIN', decimals: 8 }, token1: { id: K[s], symbol: s, decimals: 8 } });
  const json = j => ({ ok: true, json: async () => j });
  const ctx = {
    console: { warn() {}, error() {} }, URLSearchParams, setTimeout, clearTimeout, localStorage: { getItem: () => null, setItem() {} },
    location: { search: query }, Provider: class {}, Contract: class { constructor() { throw new Error('offline'); } },
    document: { getElementById: el, querySelectorAll: q => (during && during.buttons[q]) || [], addEventListener: (t, f) => ready.push(f) },
    POOLS_CONFIG: { ethPublic: true, ethFeeTo: '0x' + '1'.repeat(40), tokens: Object.entries(K).map(([sym, id]) => ({ sym, id })), pairs: [] },
    AFPKoindx: { pairs: async () => ({ pairs: [pair('vUSDT', 2e6, 3e4), pair('vUSDC', 2e6, 3e4), pair('vETH', 2e6, 10)] }) },
    fetch: async u => {
      if (u.includes('/tokens/')) return json({ data: [{ attributes: { reserve_in_usd: '50000', base_token_price_usd: '0.015', quote_token_price_usd: '3000', name: 'vKOIN / WETH 1%' }, relationships: { base_token: { data: { id: 'eth_' + VK } }, quote_token: { data: { id: 'eth_' + WETH } } } }] });
      if (u.includes('/token_price/')) return json({ data: { attributes: { token_prices: { [WETH]: '3000', '0xdac17f958d2ee523a2206206994597c13d831ec7': '1', '0xa0b86991c6218b36c1d19d4a2e9eb0ce3606eb48': '1', [VK]: '0.015' } } } });
      return json({ result: '0x3b9aca00' });
    },
  };
  ctx.window = ctx;
  const usd = { ETH: 3000, USDT: 1, USDC: 1, vKOIN: 0.015 }, dec = { ETH: 18, USDT: 6, USDC: 6, vKOIN: 8 };
  const conv = (f, t, raw) => BigInt(Math.floor(Number(raw) / 10 ** dec[f] * usd[f] / usd[t] * 0.98 * 10 ** dec[t]));
  if (paused !== null) ctx.EthSwap = { VORTEX_PAUSED: paused, routes: () => [], quoteLeg: async (l, raw) => conv(l.path[0], l.path[1], raw), bestQuote: async (f, t, raw) => ({ out: conv(f, t, raw) }) };
  vm.createContext(ctx);
  vm.runInContext(src('js/route.js'), ctx, { filename: 'route.js' });
  for (const f of ready) f();
  if (during) { during.press(); await wait(60); }
  const busy = () => /Finding|Comparing|Checking the pools|Getting exact/.test(el('rOut').innerHTML) || !el('rOut').innerHTML;
  for (let i = 0; i < 200 && busy(); i++) await wait(5);
  assert.ok(!busy(), 'the page never answered: ' + query);
  return { out: el('rOut').innerHTML + el('rRun').innerHTML, box: el('rOtherBox').style.display };
}

test('Best route: every question is answered without a bridge step and without buying vKOIN', async () => {
  for (const paused of [true, null]) for (const side of ['cash', 'buy', 'sell']) for (const on of ['koinos', 'ethereum']) for (const token of ['KOIN', 'ETH', 'USDT', 'USDC']) {
    const q = `?side=${side}&on=${on}&token=${token}`, { out, box } = await bestRoute(q, paused);
    assert.doesNotMatch(out, /Open Vortex|bridge to|Also check|(Get|for about <span class="b">)[^<]* vKOIN|swap to vKOIN|eto=vKOIN|outputCurrency=0xa50a/i, `${q} ${paused}`);
    assert.equal(box, 'none', 'the "other network" box is offered: ' + q);
  }
});

test('Best route: says why there is no way from cash to Koinos, and still answers what works', async () => {
  assert.match((await bestRoute('?side=cash&on=koinos')).out, /No route from an exchange to Koinos right now/);
  assert.match((await bestRoute('?side=buy&on=ethereum')).out, /Don't buy vKOIN right now/);
  assert.match((await bestRoute('')).out, /Pay [\d.,]+ v(USDT|USDC|ETH)/); // opens on something that works
  assert.match((await bestRoute('?side=sell&on=ethereum')).out, /Get [\d.,]+ (ETH|USDT|USDC)/); // holders can still sell vKOIN
  assert.match((await bestRoute('?side=cash&on=ethereum&token=ETH')).out, /Get [\d.,]+ ETH/);
});

test('Best route: an older question still loading prices never replaces the warning', async () => {
  for (const [q, v, want] of [['#rNet button', 'ethereum', /Don't buy vKOIN right now/], ['#rSide button', 'cash', /No route from an exchange/]]) {
    const b = { dataset: { v }, classList: { toggle() {} } };
    const { out } = await bestRoute('?side=buy&on=koinos', true, { buttons: { [q]: [b] }, press: () => b.onclick() });
    assert.match(out, want);
    assert.doesNotMatch(out, /costs you the least|gets you the most/);
  }
});

test('the check above can fail: with the switch turned back the bridge routes return', async () => {
  assert.match((await bestRoute('?side=cash&on=koinos', false)).out, /bridge to Koinos/);
});

// ---------- Ethereum tab ----------
function ethTab(search, change = s => s) {
  const el = elements(), ready = [], sent = [], word = '0x' + (10n ** 18n).toString(16).padStart(64, '0');
  const ctx = {
    console, URLSearchParams, setTimeout, clearTimeout, location: { search, hostname: 'afewpools.com' },
    CustomEvent: class {}, addEventListener() {}, dispatchEvent() {},
    document: { activeElement: null, getElementById: el, querySelectorAll: () => [], addEventListener: (t, f) => { if (t === 'DOMContentLoaded') ready.push(f); } },
    fetch: async (u, o) => {
      const { method, params } = JSON.parse(o.body), data = String((params && params[0] && params[0].data) || '');
      const none = /^0x(dd62ed3e|927da105)/.test(data); // no approvals given yet
      return { json: async () => ({ result: method === 'eth_getTransactionReceipt' ? { status: '0x1' } : none ? '0x' + '0'.repeat(192) : word }) };
    },
    ethereum: { on() {}, request: async ({ method, params }) => {
      if (method === 'eth_chainId') return '0x1';
      if (method === 'eth_requestAccounts') return ['0x' + '1'.repeat(40)];
      if (method === 'eth_getBalance') return '0x' + (10n ** 20n).toString(16);
      if (method === 'eth_sendTransaction') { sent.push(params[0]); return '0x' + 'ab'.repeat(32); }
      return word;
    } },
    TermsGate: { connect: async () => true, beforeSend: async () => true },
  };
  ctx.window = ctx; vm.createContext(ctx);
  for (const f of ['js/pools-config.js', 'js/eth-abi.js']) vm.runInContext(src(f), ctx);
  vm.runInContext(change(src('js/eth-swap.js')), ctx);
  el('slip').value = '0.5';
  for (const f of ready) f();
  return { el, sent, ctx };
}

test('Ethereum tab: only sells vKOIN, also from an old link and after pressing the swap arrow', () => {
  for (const q of ['', '?net=ethereum&efrom=ETH&eto=vKOIN&eamt=1', '?net=ethereum&efrom=USDC&eto=vKOIN&eamt=50']) {
    const { el, ctx } = ethTab(q);
    assert.equal(ctx.EthSwap.VORTEX_PAUSED, true);
    for (let i = 0; i < 2; i++) {
      assert.match(el('eFrom').innerHTML, /^<option selected>vKOIN<\/option>$/);
      assert.doesNotMatch(el('eTo').innerHTML, /vKOIN/);
      el('eFlip').onclick();
    }
    assert.equal(el('eFlip').hidden, true);
    assert.equal(el('eIn').value, '', 'the amount of an old buy link is not reused for a sale');
  }
});

test('Ethereum tab: the send itself refuses to buy vKOIN, whatever the page shows', async () => {
  // the page part is broken on purpose (it lets a buy through); the last guard must still stop it
  const { el, sent } = ethTab('?net=ethereum&efrom=ETH&eto=vKOIN&eamt=1', s => {
    const t = s.replace("if (VORTEX_PAUSED && FROM !== 'vKOIN')", 'if (false)').replace("(et === 'vKOIN' && !VORTEX_PAUSED)", "et === 'vKOIN'");
    assert.notEqual(t, s); return t;
  });
  el('eIn').value = '1';
  await el('eGo').onclick(); await el('eGo').onclick();
  assert.match(el('eSteps').innerHTML, /Buying vKOIN is turned off/);
  assert.equal(sent.length, 0);
});

test('Ethereum tab: selling vKOIN still works, approving exactly the vKOIN sold', async () => {
  for (const to of ['ETH', 'USDT', 'USDC']) {
    const { el, sent } = ethTab(`?net=ethereum&efrom=vKOIN&eto=${to}&eamt=1`);
    el('eIn').value = '1000000';
    await el('eGo').onclick(); await el('eGo').onclick();
    assert.equal(sent.length, 3, to + ': ' + el('eSteps').innerHTML);
    const amt = (1000000n * 10n ** 8n).toString(16).padStart(64, '0');
    assert.equal(sent[0].to.toLowerCase(), VK);
    assert.ok(sent[0].data.startsWith('0x095ea7b3') && sent[0].data.endsWith(amt), 'approves exactly the amount sold');
    assert.equal(sent[1].data.slice(10 + 128, 10 + 192), amt);
    assert.equal(sent[1].data.slice(34, 74), VK.slice(2));
    assert.equal(sent[2].to.toLowerCase(), '0x66a9893cc07d91d95644aedd05d03f95e1dba8af');
  }
});
