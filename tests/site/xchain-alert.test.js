// Alert #30 regression: the cross-chain alert must use prices you could really trade at.
// On 2026-12-01 it opened "Cross-chain KOIN gap 17.28%" from the Ethereum Uniswap v4 vKOIN/USDT pool, whose $0.018
// mid price can't be sold into (the pool is one-sided: selling vKOIN fails with NotEnoughLiquidity).
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const ROOT = path.join(__dirname, '..', '..');
const load = () => import(path.join(ROOT, 'scripts', 'xchain-gap.mjs'));

// GeckoTerminal-shaped pool (data[i] of /pools/multi)
const gt = (address, name, vPrice, otherPrice, liq, buys = 10, sells = 10) => {
  const vFirst = /^vKOIN/.test(name);
  return { attributes: { address, name, reserve_in_usd: String(liq),
    base_token_price_usd: String(vFirst ? vPrice : otherPrice), quote_token_price_usd: String(vFirst ? otherPrice : vPrice),
    transactions: { h24: { buys, sells } } } };
};
const USDT4 = '0xd833a3afa936ca389966a9ed3a3d9abf7ec45c11b0d575aaaf6ca4d354687da6';
const WETH3 = '0xe447e81e2d7e7ca63a25ac0ee9de835dc6aae79a';
const USDC4 = '0xf3fb8ddbfb8845eb5caf0c7951a7bfc31826f6569ed4408a4d249b4de01b4fb4';
const NATIVE = 0.01535; // native KOIN in issue #30

// The numbers from issue #30 and NOTES (2026-11-30): USDT v4 mid $0.01819, WETH v3 ~$0.01496, USDC v4 ~$0.01509.
async function issue30Pools(XG) {
  return [
    { ...XG.readPool('eth', gt(USDT4, 'vKOIN / USDT 1%', 0.01819, 1, 24000)), chain: 'Ethereum' },
    { ...XG.readPool('eth', gt(WETH3, 'vKOIN / WETH 1%', 0.01496, 3000, 19000)), chain: 'Ethereum' },
    { ...XG.readPool('eth', gt(USDC4, 'USDC / vKOIN 1%', 0.01509, 1, 1500)), chain: 'Ethereum' },
  ];
}

test('alert #30 replay: the one-sided vKOIN/USDT pool does not open an alert', async () => {
  const XG = await load();
  const pools = await issue30Pools(XG);
  // the old way (mid price, any pool over $1k) saw ~17.28% after fees
  const old = Math.max(...pools.map(p => Math.abs((p.mid / NATIVE - 1) * 100) - 1 - 0.25));
  assert.ok(old > 17 && old < 17.5, `old logic gave ${old}`);
  // Uniswap's quoter: selling vKOIN into the USDT pool fails; WETH/USDC pools trade at about their mid less 1%
  const quotes = new Map([
    [USDT4, { sell: null, buy: 0.0186 }],
    [WETH3, { sell: 0.01480, buy: 0.01512 }],
    [USDC4, { sell: 0.01490, buy: 0.01530 }],
  ]);
  const { best } = XG.bestGap(NATIVE, pools, quotes);
  assert.ok(best.netGap < 5, `still alerts: ${JSON.stringify(best)}`);
  assert.ok(best.netGap < 2, 'about 1% once fees are counted, far under the 5% alert level');
  // and with no quote at all for the USDT pool it is skipped, never priced from its mid
  const r = XG.bestGap(NATIVE, pools, new Map([...quotes, [USDT4, { sell: null, buy: null }]]));
  assert.ok(r.skipped.some(x => /USDT/.test(x.name) && /can't sell or buy/.test(x.why)), JSON.stringify(r.skipped));
  assert.ok(r.best.netGap < 2);
});

test('a real, quote-checked gap still opens an alert', async () => {
  const XG = await load();
  const pools = await issue30Pools(XG);
  const quotes = new Map([[USDT4, { sell: 0.0175, buy: 0.0186 }], [WETH3, { sell: 0.0148, buy: 0.0151 }], [USDC4, { sell: 0.0149, buy: 0.0153 }]]);
  const { best } = XG.bestGap(NATIVE, pools, quotes);
  assert.equal(best.name, 'vKOIN / USDT 1%');
  assert.ok(best.checked);
  // 0.0175 / 0.01535 = +14.0%, minus only the 0.25% KoinDX fee (the 1% pool fee is inside the quote)
  assert.ok(Math.abs(best.netGap - ((0.0175 / NATIVE - 1) * 100 - 0.25)) < 1e-9);
  assert.ok(best.netGap >= 5);
});

test('a cheaper-abroad gap is checked on the BUY side, and a quote that flips sign gives no gap', async () => {
  const XG = await load();
  const p = { ...XG.readPool('eth', gt(WETH3, 'vKOIN / WETH 1%', 0.0130, 3000, 19000)), chain: 'Ethereum' };
  // mid says 15% cheaper, but buying $100 really costs $0.0152 per vKOIN: no gap worth anything
  let r = XG.bestGap(NATIVE, [p], new Map([[WETH3, { sell: 0.0128, buy: 0.0152 }]]));
  assert.ok(r.best.netGap < 2, JSON.stringify(r.best));
  r = XG.bestGap(NATIVE, [p], new Map([[WETH3, { sell: 0.0128, buy: 0.0140 }]]));
  assert.ok(Math.abs(r.best.netGap - ((1 - 0.0140 / NATIVE) * 100 - 0.25)) < 1e-9);
  r = XG.bestGap(NATIVE, [p], new Map([[WETH3, { sell: 0.0128, buy: null }]]));
  assert.ok(r.best.netGap < 0, 'selling at 0.0128 is a loss, not a gap');
  r = XG.bestGap(NATIVE, [p], new Map([[WETH3, { sell: null, buy: null }]]));
  assert.equal(r.best, null);
});

test('the mid price does not pick the side: a real buy-side gap counts even when the mid looks dearer', async () => {
  const XG = await load();
  // stale mid says vKOIN is 18% dearer, but $100 really buys it at $0.0130 (15% cheaper)
  const p = { ...XG.readPool('eth', gt(USDT4, 'vKOIN / USDT 1%', 0.01819, 1, 24000)), chain: 'Ethereum' };
  const { best } = XG.bestGap(NATIVE, [p], new Map([[USDT4, { sell: null, buy: 0.0130 }]]));
  assert.ok(Math.abs(best.netGap - ((1 - 0.0130 / NATIVE) * 100 - 0.25)) < 1e-9);
  assert.ok(best.gap < 0, 'reported as cheaper abroad');
  assert.ok(best.netGap >= 5);
});

test('pools without a quote check need real trades in that direction in the last 24 h', async () => {
  const XG = await load();
  // vKOIN quoted second: GeckoTerminal "buys" of the base (USDC) are vKOIN SOLD
  const noSells = { ...XG.readPool('base', gt('0xb', 'USDC / vKOIN 1%', 0.0180, 1, 5000, 0, 7)), chain: 'Base' };
  assert.equal(noSells.vkoinSold24h, 0);
  assert.equal(noSells.vkoinBought24h, 7);
  let r = XG.bestGap(NATIVE, [noSells]);
  assert.equal(r.best, null);
  assert.match(r.skipped[0].why, /no vKOIN sold/);
  const sells = { ...XG.readPool('base', gt('0xb', 'USDC / vKOIN 1%', 0.0180, 1, 5000, 3, 0)), chain: 'Base' };
  r = XG.bestGap(NATIVE, [sells]);
  assert.equal(r.best.checked, false);
  assert.ok(Math.abs(r.best.netGap - ((0.0180 / NATIVE - 1) * 100 - 1 - 0.25)) < 1e-9);
});

test('small or priceless pools are skipped', async () => {
  const XG = await load();
  const tiny = { ...XG.readPool('solana', gt('S', 'vKOIN / SOL', 0.03, 150, 999)), chain: 'Solana' };
  const none = { ...XG.readPool('solana', gt('T', 'vKOIN / SOL', 0, 150, 5000)), chain: 'Solana' };
  const r = XG.bestGap(NATIVE, [tiny, none]);
  assert.equal(r.best, null);
  assert.equal(r.skipped.length, 2);
  assert.equal(XG.bestGap(0, [tiny]).best, null);
});

test('ethLegs picks the right Uniswap leg for each pool', async () => {
  const XG = await load();
  assert.deepEqual(XG.ethLegs({ addr: USDT4, name: 'vKOIN / USDT 1%' }).sell, { v: 4, other: 'USDT', toV: false });
  assert.deepEqual(XG.ethLegs({ addr: USDC4, name: 'USDC / vKOIN 1%' }).buy, { v: 4, other: 'USDC', toV: true });
  assert.deepEqual(XG.ethLegs({ addr: WETH3, name: 'vKOIN / WETH 1%' }).sell, { v: 3, path: ['vKOIN', 'ETH'] });
  assert.deepEqual(XG.ethLegs({ addr: WETH3, name: 'vKOIN / WETH 1%' }).buy, { v: 3, path: ['ETH', 'vKOIN'] });
  assert.equal(XG.ethLegs({ addr: WETH3, name: 'vKOIN / USDT' }), null); // no v3 vKOIN/USDT pool in use
  assert.equal(XG.ethLegs({ addr: USDT4, name: 'vKOIN / DAI' }), null);
});

test('quoteEthPool: amounts in, prices out, and a failed quote means "can\'t trade that way"', async () => {
  const XG = await load();
  const calls = [];
  const quoteLeg = async (leg, raw) => {
    calls.push({ leg, raw });
    if (!leg.toV) throw Object.assign(new Error('execution reverted'), { data: '0x486aa307' }); // NotEnoughLiquidity
    return 6500n * 10n ** 8n; // $100 of USDT buys 6,500 vKOIN
  };
  const p = { addr: USDT4, name: 'vKOIN / USDT 1%' };
  const q = await XG.quoteEthPool(p, { native: NATIVE, testUsd: 100, quoteLeg, ethUsd: 3000 });
  assert.equal(q.sell, null);
  assert.ok(Math.abs(q.buy - 100 / 6500) < 1e-12);
  assert.equal(calls[0].raw, BigInt(Math.floor(100 / NATIVE * 1e8))); // vKOIN, 8 decimals
  assert.equal(calls[1].raw, 100n * 10n ** 6n);                        // USDT, 6 decimals
  // ETH legs are valued with the ETH price; ETH has 18 decimals
  const ethCalls = [];
  const q2 = await XG.quoteEthPool({ addr: WETH3, name: 'vKOIN / WETH 1%' }, { native: NATIVE, testUsd: 100, ethUsd: 4000,
    quoteLeg: async (leg, raw) => { ethCalls.push(raw); return leg.path[0] === 'vKOIN' ? 24n * 10n ** 15n : 6600n * 10n ** 8n; } });
  assert.equal(ethCalls[1], 25n * 10n ** 15n); // $100 / $4,000 = 0.025 ETH
  assert.ok(Math.abs(q2.sell - 0.024 * 4000 / (100 / NATIVE)) < 1e-12);
  assert.ok(Math.abs(q2.buy - 100 / 6600) < 1e-12);
  // no ETH price: ETH pools can't be valued, so nothing is claimed
  const q3 = await XG.quoteEthPool({ addr: WETH3, name: 'vKOIN / WETH 1%' }, { native: NATIVE, testUsd: 100, ethUsd: 0, quoteLeg: async () => 1n });
  assert.deepEqual(q3, { sell: null, buy: null });
});

test('the real quoteLeg from js/eth-swap.js loads outside the page and calls Uniswap\'s pinned quoters', async () => {
  const XG = await load();
  const seen = [];
  const fakeFetch = async (url, opts) => {
    const body = JSON.parse(opts.body);
    seen.push({ url, to: body.params[0].to, data: body.params[0].data });
    const res = body.params[0].to.toLowerCase() === '0x61ffe014ba17989e743c5f6cb21bf9697530b21e'
      ? { result: '0x' + (123456n).toString(16).padStart(64, '0') }
      : { error: { message: 'execution reverted', data: '0x' } };
    return { json: async () => ({ jsonrpc: '2.0', id: body.id, ...res }) };
  };
  const quoteLeg = XG.loadEthQuoteLeg(fakeFetch);
  assert.equal(await quoteLeg({ v: 3, path: ['vKOIN', 'ETH'] }, 10n ** 8n), 123456n);
  assert.equal(seen[0].url, 'https://ethereum-rpc.publicnode.com');
  assert.match(seen[0].data, /^0xcdca1753/); // QuoterV2 quoteExactInput
  await assert.rejects(quoteLeg({ v: 4, other: 'USDT', toV: false }, 10n ** 8n)); // v4 revert -> throws -> "can't sell"
  assert.ok(seen.slice(1).every(s => /^0xaa9d21cb/.test(s.data))); // v4 Quoter quoteExactInputSingle
});

test('check-alerts.mjs uses the sellable-price module for the cross-chain alert', () => {
  const s = fs.readFileSync(path.join(ROOT, 'scripts', 'check-alerts.mjs'), 'utf8');
  const x = s.slice(s.indexOf('async function checkXchain'), s.indexOf('// ---------- GitHub issues'));
  assert.match(s, /import \* as XG from '\.\/xchain-gap\.mjs'/);
  for (const k of ['XG.readPool', 'XG.loadEthQuoteLeg', 'XG.quoteEthPool', 'XG.bestGap']) assert.ok(x.includes(k), k);
  assert.ok(!/Math\.abs\(gap\) - 1 - 0\.25/.test(x), 'old mid-price gap math is back');
});

test('a network problem is never read as "can\'t trade": it is retried, then the check fails (an open alert stays open)', async () => {
  const XG = await load();
  const p = { addr: USDT4, name: 'vKOIN / USDT 1%' };
  let n = 0;
  const flaky = async (leg) => { n++; if (n === 1) throw new TypeError('fetch failed'); return leg.toV ? 6500n * 10n ** 8n : 98n * 10n ** 6n; };
  const q = await XG.quoteEthPool(p, { native: NATIVE, testUsd: 100, quoteLeg: flaky, ethUsd: 3000, waitMs: 0 });
  assert.ok(q.sell > 0 && q.buy > 0, 'one blip, then the retry answers');
  const down = async () => { throw new TypeError('fetch failed'); };
  await assert.rejects(XG.quoteEthPool(p, { native: NATIVE, testUsd: 100, quoteLeg: down, ethUsd: 3000, tries: 2, waitMs: 0 }), /network/);
  const rateLimited = async () => { throw new Error('Too many requests'); }; // JSON-RPC error without revert data
  await assert.rejects(XG.quoteEthPool(p, { native: NATIVE, testUsd: 100, quoteLeg: rateLimited, ethUsd: 3000, tries: 2, waitMs: 0 }), /network/);
  assert.equal(XG.isRevert(Object.assign(new Error('call failed'), { data: '0x' })), true);
  assert.equal(XG.isRevert(new Error('execution reverted')), true);
  assert.equal(XG.isRevert(new Error('The operation was aborted due to timeout')), false);
  assert.equal(XG.isRevert(Object.assign(new Error('Too many requests'), { data: null })), false);
  assert.equal(XG.isRevert(Object.assign(new Error('rate limited'), { data: 'try later' })), false);
});

test('the page code only gets a fetch that can reach the one Ethereum node, with a timeout', async () => {
  const XG = await load();
  const seen = [];
  const f = XG.rpcOnlyFetch(async (url, opts) => { seen.push({ url, opts }); return { json: async () => ({}) }; }, 1000);
  await assert.rejects(f('https://api.github.com/repos/x/issues', { method: 'POST' }), /blocked/);
  await assert.rejects(f(XG.ETH_RPC, { method: 'GET' }), /blocked/);
  await f(XG.ETH_RPC, { method: 'POST', body: '{}' });
  assert.equal(seen.length, 1);
  assert.ok(seen[0].opts.signal, 'has a timeout signal');
});
