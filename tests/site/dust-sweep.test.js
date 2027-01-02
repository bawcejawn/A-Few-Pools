// Sweep dust (idea #8): many small balances sold into one token (KOIN, vUSDT, vUSDC, vETH or UP), on the Rebalance
// engine. Money rules checked here: only official or KoinDX-listed tokens are sold, KOIN keeps 5 KOIN + the sweep's
// mana, the 0.1% fee follows the swap box's rule (only without an A Few Pools pool; paid in the token sold only when
// it is KOIN, VHP, UP, vETH, vUSDT or vUSDC, otherwise out of the token swept into, after the swaps; one transfer per
// token), every sale is priced on the pools the earlier sales moved, and later transactions keep the
// minimums the user confirmed.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const ROOT = path.join(__dirname, '..', '..');
const src = f => fs.readFileSync(path.join(ROOT, f), 'utf8');
const E8 = 10n ** 8n;
// values made inside the page's sandbox are compared by content (arrays from another realm are never deepStrictEqual)
const same = (a, b, m) => assert.strictEqual(JSON.stringify(a), JSON.stringify(b), m);
const pair = (id, a, b, ra, rb) => ({ id, token0: { id: a, symbol: a, decimals: 8 }, token1: { id: b, symbol: b, decimals: 8 }, reserve0: String(ra), reserve1: String(rb), reserveUSD: '100000' });

// KOIN is the official KOIN address so OFFICIAL_TOKENS and the engine agree; AAA/BBB on KoinDX's list, ZZZ only in a pool
const KOIN = '19GYjDBVXU7keLbYvMLazsGQn3GTWHjHkK', VUSDT = '12VoHz41a4HtfiyhTWbg9RXqGMRbYk6pXh';
function load({ own = [], kdx = [], bal = {}, mana = 1000, onSend, confirmed = true, kdxList = ['AAA', 'BBB', 'CCC', 'DDD', 'EEE', 'FFF'], syms = {}, rc = null } = {}) {
  const els = {};
  const el = id => els[id] || (els[id] = { id, value: '', textContent: '', innerHTML: '', hidden: false, disabled: false, addEventListener() {} });
  const ctx = { AFP_TEST: true, console, setTimeout: () => 0, clearTimeout() {}, URLSearchParams,
    localStorage: { getItem: () => null, setItem() {} },
    document: { getElementById: el, addEventListener() {}, querySelectorAll: () => [], readyState: 'complete' },
    fetch: async u => ({ json: async () => ({ tokens: kdxList.map(s => ({ address: s, symbol: syms[s] || s, name: s, decimals: 8 })) }) }) };
  ctx.window = ctx; ctx.globalThis = ctx;
  ctx.POOLS_CONFIG = { tokens: [{ sym: 'KOIN', id: KOIN }], feeTo: 'FEEWALLET' };
  ctx.Contract = function (o) { this.id = o.id; }; ctx.TOKEN_ABI = {}; ctx.utils = { encodeBase58: x => x };
  vm.createContext(ctx);
  vm.runInContext(src('js/loopcore.js'), ctx);
  vm.runInContext(src('js/official-tokens.js'), ctx);
  const sends = [], reviews = [];
  ctx.AFP = {
    T: { KOIN: { id: KOIN, sym: 'KOIN', dec: 8 }, vUSDT: { id: VUSDT, sym: 'vUSDT', dec: 8 } }, pools: own, KDX_RAW: kdx, KDX_DONE: true, MANA_KEEP: 5,
    fmt: x => String(x), fromRaw: (r, d = 8) => Number(r) / 10 ** d, toRaw: (x, d = 8) => BigInt(Math.round(parseFloat(x) * 10 ** d)), pxOf: () => 0.1,
    slipBps: () => 50n, wallet: 'ME', CONTRACT: 'OWNPOOL', PERIPHERY: 'PERI', pool: { id: 'OWNPOOL' }, periphery: { id: 'PERI' },
    W: { address: 'ME', bal: {}, mana }, addAbi() {},
    // live KoinDX reserves: read from the (test-editable) pool list, as the chain would return them
    provider: { getAccountRc: async () => String(rc != null ? rc : BigInt(mana) * E8), call: async (m, a) => { const p = ctx.AFP.KDX_RAW.find(x => x.id === a.contract_id); if (a.entry_point === 0x7d5b5ed7) return { result: 'T' + JSON.stringify([p.token0.id, p.token1.id]) }; return { result: JSON.stringify(['0', '0', String(BigInt(Math.floor(+p.reserve0 * 1e8))), String(BigInt(Math.floor(+p.reserve1 * 1e8)))]) }; } },
    // (the pair's own tokens, AB-072: 'T' + the token ids, as the chain names them)
    pb: s => (s[0] === 'T' ? ['', ...JSON.parse(s.slice(1))] : JSON.parse(s).map(x => BigInt(x))), b64: s => s, op: async (c, name, args) => ({ c: c.id, name, args }),
    ensureConnected: async () => true, loadPools: async () => {}, toast() {}, guarded: f => f, onRefresh: [],
    review: async o => { reviews.push(o); return true; },
    send: async (ops, label, opts) => { sends.push({ ops, label, opts }); if (onSend) onSend(sends.length, ctx); return { id: 'tx' + sends.length, confirmed }; },
  };
  vm.runInContext(src('js/swap.js'), ctx);
  return (async () => {
    await new Promise(r => setImmediate(r));
    // swap.js loads its tokens from AFP.T and the token list on the first pool load; do it by hand here
    ctx.AFPSwapTest.addTok({ id: KOIN, sym: 'KOIN', dec: 8, listed: true });
    for (const o of ctx.OFFICIAL_TOKENS.koinos) ctx.AFPSwapTest.addTok({ id: o.id, sym: o.sym, dec: 8, listed: true });
    ctx.AFPSwapTest.addTok({ id: 'ZZZ', sym: 'ZZZ', dec: 8, listed: false }); // e.g. a token from a pool someone created: not on a list
    await ctx.AFPSwapTest.loadTokens();
    // the balance reader: fake chain balances by token (the real one is kept for its own test)
    ctx.realBalance = ctx.AFPSwapEngine.balance;
    ctx.AFPSwapEngine.balance = async (id) => (id in bal ? bal[id] : 0n);
    vm.runInContext(src('js/dust.js'), ctx);
    return { D: ctx.AFPDustTest, E: ctx.AFPSwapEngine, S: ctx.AFPSwapTest, ctx, sends, reviews, el };
  })();
}

test('the engine: selling other tokens into KOIN, the fee is taken in KOIN after the swaps, one transfer', async () => {
  const { E } = await load({ kdx: [pair('p1', 'AAA', KOIN, 100000, 100000), pair('p2', 'BBB', KOIN, 100000, 100000)] });
  const legs = await E.planLegs(null, [{ from: 'AAA', to: KOIN, amt: 10n * E8 }, { from: 'BBB', to: KOIN, amt: 20n * E8 }, { from: 'AAA', to: KOIN, amt: 10n * E8 }], { rough: true });
  assert.ok(legs.every(l => l.r && l.r.fee && l.r.fee.after && l.r.fee.token === KOIN), 'KoinDX only: each sale pays 0.1% of the KOIN it gets');
  for (const l of legs) { assert.strictEqual(l.r.fee.feeIn, l.r.gross / 1000n); assert.strictEqual(l.r.out, l.r.gross - l.r.fee.feeIn); }
  assert.ok(legs[2].r.out < legs[0].r.out, 'the second AAA sale is priced on the pool the first one moved');
  const { ops, fees } = await E.batchOps(legs);
  const tr = ops.filter(o => o.name === 'transfer');
  assert.strictEqual(tr.length, 1, 'one KOIN transfer for all three sales');
  same(tr.map(t => [t.c, t.args.value, t.args.to]), [[KOIN, String(legs.reduce((x, l) => x + l.r.fee.feeIn, 0n)), 'FEEWALLET']]);
  same(fees.map(f => f.token), [KOIN]);
  assert.strictEqual(ops[ops.length - 1].name, 'transfer', 'the fee goes last, after the swaps brought the KOIN');
  assert.strictEqual(ops.filter(o => o.name === 'swap_tokens_in').length, 3);
  // the whole amount is sold (nothing held back for the fee), and every swap minimum covers the "at least" plus the fee
  const sw = ops.filter(o => o.name === 'swap_tokens_in');
  same(sw.map(o => o.args.amountIn), [String(10n * E8), String(20n * E8), String(10n * E8)]);
  for (const [n, l] of legs.entries()) assert.ok(BigInt(sw[n].args.amountOutMin) >= l.r.out * 9950n / 10000n + l.r.fee.feeIn, 'minimum = at least + fee');
  // each approve is for exactly what its swap takes, right before it
  for (let i = 0; i < ops.length - 1; i += 2) { assert.strictEqual(ops[i].name, 'approve'); assert.strictEqual(ops[i].args.value, ops[i + 1].args.amountIn); }
});

test('the engine: an official token sold pays the fee in itself, first; two other tokens swapped pay none', async () => {
  const { E } = await load({ kdx: [pair('p1', VUSDT, KOIN, 100000, 100000), pair('p2', 'AAA', 'BBB', 100000, 100000)] });
  const legs = await E.planLegs(null, [{ from: VUSDT, to: KOIN, amt: 10n * E8 }, { from: 'AAA', to: 'BBB', amt: 10n * E8 }], { rough: true });
  assert.strictEqual(legs[0].r.fee.token, VUSDT); assert.ok(!legs[0].r.fee.after);
  assert.strictEqual(legs[0].r.fee.feeIn, 10n * E8 / 1000n);
  assert.strictEqual(legs[1].r.fee, null, 'AAA -> BBB: neither is one of the six, no fee');
  const { ops } = await E.batchOps(legs);
  same(ops.map(o => o.name), ['transfer', 'approve', 'swap_tokens_in', 'approve', 'swap_tokens_in']);
  assert.strictEqual(ops[0].c, VUSDT);
});

test('the engine: a sale through an A Few Pools pool pays no fee', async () => {
  const { E } = await load({ own: [{ A: 'vUSDT', B: 'KOIN', ra: 100000n * E8, rb: 100000n * E8, fee: 30 }] });
  const legs = await E.planLegs(null, [{ from: VUSDT, to: KOIN, amt: 5n * E8 }], { rough: true });
  assert.ok(legs[0].r && legs[0].r.out > 0n);
  assert.strictEqual(legs[0].r.fee, null, 'own pool: fee waived');
  const { ops } = await E.batchOps(legs);
  same(ops.map(o => o.name), ['approve', 'swap']);
});

test('allow-list: official and KoinDX-listed tokens only, never a pool-only token, a pasted one or the target', async () => {
  const { D, E } = await load();
  const c = D.candidates(KOIN);
  assert.ok(c.includes('AAA') && c.includes('12VoHz41a4HtfiyhTWbg9RXqGMRbYk6pXh'), 'KoinDX list + official vUSDT');
  assert.ok(!c.includes('ZZZ'), 'a token that is only in a pool is never sold');
  assert.ok(!c.includes(KOIN), 'the target is never a source');
  assert.strictEqual(E.allowListed('ZZZ'), false);
  assert.strictEqual(E.allowListed('1NotOnAnyList1111111111111111'), false);
  D.set(KOIN, [{ id: 'ZZZ', bal: E8, amt: E8 }], ['ZZZ']);
  assert.match(D.problems(), /Only official and KoinDX-listed/);
});

test('KOIN keeps 5 KOIN plus the sweep mana, and is never ticked for you', async () => {
  const { D } = await load({ mana: 30 });
  const all = 1000n * E8;
  const one = D.koinSellable(all, 1);
  // 30 mana - 5 kept - (one transaction's fee allowance 3.5 + 1.8 per sale, rounded up to 6) = 19
  assert.strictEqual(one, 19n * E8);
  assert.strictEqual(D.koinSellable(5n * E8, 1), 0n, 'only 5 KOIN held: all of it is kept');
  assert.strictEqual(D.koinSellable(15n * E8, 1), 4n * E8, 'never more than the balance allows: 15 - 5 - 6');
  assert.strictEqual((await load({ mana: 8 })).D.koinSellable(all, 1), 0n, 'too little mana: nothing to sell');
  // the smaller of balance and mana counts: a stale mana figure bigger than the balance can't sell the whole balance
  assert.strictEqual(D.koinSellable(10n * E8, 1, 100n * E8), 0n, '10 KOIN held: 5 kept + 6 for mana leaves nothing');
  assert.strictEqual(D.koinSellable(20n * E8, 1, 100n * E8), 9n * E8);
  assert.strictEqual(D.autoPick({ id: KOIN, amt: E8, usd: 0.1 }, 10), false);
  assert.strictEqual(D.autoPick({ id: 'AAA', amt: E8, usd: 0.5 }, 10), true);
  assert.strictEqual(D.autoPick({ id: 'AAA', amt: E8, usd: 50 }, 10), false, 'worth more than the limit: not dust');
  assert.strictEqual(D.autoPick({ id: 'AAA', amt: E8, usd: null }, 10), false, 'no price: your call, not ticked');
});

test('targets are the five Carl picked, and the problems list blocks bad sweeps', async () => {
  const { D } = await load();
  same([...D.TARGETS], ['KOIN', 'vUSDT', 'vUSDC', 'vETH', 'UP']);
  D.set(KOIN, [], []); assert.match(D.problems(), /Find your small balances/);
  const many = Array.from({ length: 21 }, (_, i) => ({ id: 'T' + i, bal: E8, amt: E8 }));
  D.set(KOIN, many, many.map(f => f.id)); assert.match(D.problems(), /Up to 20/);
});

test('send flow: 5 tokens sold into KOIN in 2 transactions; the second keeps the confirmed minimums', async () => {
  const kdx = ['AAA', 'BBB', 'CCC', 'DDD', 'EEE'].map((s, i) => pair('p' + i, s, KOIN, 100000, 100000));
  const bal = { AAA: 10n * E8, BBB: 20n * E8, CCC: 30n * E8, DDD: 40n * E8, EEE: 50n * E8 };
  const F = await load({ kdx, bal });
  F.D.set(KOIN, Object.keys(bal).map(id => ({ id, bal: bal[id], amt: bal[id] })), Object.keys(bal));
  await F.D.go();
  assert.strictEqual(F.reviews.length, 1, 'one confirm');
  assert.strictEqual(F.sends.length, 2, '4 sales + 1');
  for (const s of F.sends) assert.ok(s.opts.rcMax > 5e8 && s.opts.rcMax <= 30e8);
  const first = F.sends[0].ops;
  for (const s of F.sends) {
    const tr = s.ops.filter(o => o.name === 'transfer');
    assert.strictEqual(tr.length, 1, 'one fee transfer per transaction, in KOIN (KoinDX only)');
    assert.ok(tr[0].c === KOIN && tr[0].args.to === 'FEEWALLET' && s.ops[s.ops.length - 1] === tr[0], 'in KOIN, after the swaps');
  }
  const sold = F.sends.flatMap(s => s.ops.filter(o => o.name === 'swap_tokens_in').map(o => [o.args.path[0], o.args.amountIn]));
  // whole balances: the fee comes out of the KOIN
  same(sold.map(x => x[0]), ['AAA', 'BBB', 'CCC', 'DDD', 'EEE']);
  for (const [id, amtIn] of sold) assert.strictEqual(BigInt(amtIn), bal[id]);
  const last = F.sends[1].ops.find(o => o.name === 'swap_tokens_in');
  // the confirm box leads with the total, "at least" included, then one line per token
  const rows = F.reviews[0].rows;
  assert.strictEqual(rows[0][0], 'You get about');
  const shown = rows[0][1].match(/at least ([\d.,]+)/)[1].replace(/,/g, '');
  const mins = F.sends.flatMap(s => s.ops.filter(o => o.name === 'swap_tokens_in')).reduce((t, o) => t + Number(o.args.amountOutMin) / 1e8, 0);
  const fees = F.sends.flatMap(s => s.ops.filter(o => o.name === 'transfer')).reduce((t, o) => t + Number(o.args.value) / 1e8, 0);
  assert.ok(mins - fees >= Number(shown) - 1e-6, `the minimums sent less the KOIN fee (${mins - fees}) never add up to less than the "at least" shown (${shown})`);
  assert.ok(rows.some(r => /^Sell [\d.,]+ EEE$/.test(r[0]) && /^≈ [\d.,]+ KOIN$/.test(r[1])), 'one short line per token');
  const feeRow = rows.find(r => r[0] === 'Our 0.1% fee')[1];
  assert.match(feeRow, /taken from what you get \([\d.,]+ KOIN\)/, 'the fee is in KOIN, from what you get');
  assert.ok(Math.abs(Number(feeRow.match(/^about ([\d.,]+) KOIN/)[1].replace(/,/g, '')) - fees) < 1e-4, 'the fee shown matches the KOIN transfers');
  assert.strictEqual(last.args.path[last.args.path.length - 1], 'koin');
  assert.match(F.el('dsStatus').textContent, /Done\. Sold AAA, BBB, CCC, DDD, EEE into KOIN/);
});

test('send flow: prices moved past the slippage limit after the first transaction: the rest is not sold', async () => {
  const kdx = ['AAA', 'BBB', 'CCC', 'DDD', 'EEE'].map((s, i) => pair('p' + i, s, KOIN, 100000, 100000));
  const bal = { AAA: 10n * E8, BBB: 10n * E8, CCC: 10n * E8, DDD: 10n * E8, EEE: 1000n * E8 };
  const F = await load({ kdx, bal, onSend: (n, ctx) => { if (n === 1) { const p = ctx.AFP.KDX_RAW.find(x => x.id === 'p4'); p.reserve1 = String(50000); } } });
  F.D.set(KOIN, Object.keys(bal).map(id => ({ id, bal: bal[id], amt: bal[id] })), Object.keys(bal));
  await assert.rejects(F.D.go(), /moved more than your slippage/);
  assert.strictEqual(F.sends.length, 1);
  assert.match(F.el('dsStatus').textContent, /Stopped\. Already sold: AAA, BBB, CCC, DDD/);
});

test('send flow: an unconfirmed transaction stops the next one and is not called sold', async () => {
  const kdx = ['AAA', 'BBB', 'CCC', 'DDD', 'EEE'].map((s, i) => pair('p' + i, s, KOIN, 100000, 100000));
  const bal = { AAA: 10n * E8, BBB: 10n * E8, CCC: 10n * E8, DDD: 10n * E8, EEE: 1000n * E8 };
  const F = await load({ kdx, bal, confirmed: false });
  F.D.set(KOIN, Object.keys(bal).map(id => ({ id, bal: bal[id], amt: bal[id] })), Object.keys(bal));
  await assert.rejects(F.D.go(), /not confirmed yet/);
  assert.strictEqual(F.sends.length, 1);
  assert.doesNotMatch(F.el('dsStatus').textContent, /Already sold/);
});

test('send flow: balances are read again at send time, and an emptied token is left out', async () => {
  const kdx = ['AAA', 'BBB'].map((s, i) => pair('p' + i, s, KOIN, 100000, 100000));
  const bal = { AAA: 10n * E8, BBB: 0n };
  const F = await load({ kdx, bal });
  F.D.set(KOIN, [{ id: 'AAA', bal: 99n * E8, amt: 99n * E8 }, { id: 'BBB', bal: 5n * E8, amt: 5n * E8 }], ['AAA', 'BBB']);
  await F.D.go();
  const swaps = F.sends[0].ops.filter(o => o.name === 'swap_tokens_in');
  assert.strictEqual(swaps.length, 1, 'BBB is empty now: not sold');
  assert.strictEqual(BigInt(swaps[0].args.amountIn), 10n * E8, 'AAA: the balance read now, not the old 99');
});

test('dust is wired on the Rebalance view only, and the hooks stay test-only', () => {
  const html = src('index.html'), views = src('js/views.js'), d = src('js/dust.js');
  assert.match(html, /<section class="sec" id="dust"( data-i18n-skip)?>/);
  assert.match(html, /<script src="js\/dust\.js\?v=\d+"><\/script>/);
  assert.ok(html.indexOf('js/dust.js') > html.indexOf('js/swap.js'), 'dust.js loads after the engine');
  assert.match(views, /html\[data-view=pools\] #dust\{display:none!important\}/);
  assert.match(d, /if \(window\.AFP_TEST === true\) window\.AFPDustTest/);
  assert.match(d, /tok\(f\.id\)\.sym\)/, 'token symbols go through esc()');
});

test('finding balances: listed tokens only, small ones ticked, big ones and KOIN left for you to choose', async () => {
  const kdx = ['AAA', 'BBB'].map((s, i) => pair('p' + i, s, KOIN, 100000, 100000)).concat([pair('pz', 'ZZZ', KOIN, 100000, 100000), pair('pu', KOIN, VUSDT, 100000, 100000)]);
  const F = await load({ kdx, bal: { AAA: 10n * E8, BBB: 5000n * E8, ZZZ: 1n * E8, [KOIN]: 100n * E8 } });
  F.D.set(VUSDT, [], []); // sell into vUSDT, so KOIN is a possible source
  await F.D.scan();
  assert.match(F.el('dsList').innerHTML, /AAA/); assert.match(F.el('dsList').innerHTML, /BBB/);
  assert.doesNotMatch(F.el('dsList').innerHTML, /ZZZ/, 'a token on no list is never offered');
  same(F.D.pick(), ['AAA'], 'about $1 is dust; about $476 is not; KOIN is never ticked for you');
  assert.match(F.el('dsList').innerHTML, /keeps 5 KOIN \+ mana/);
});

test('engine: balance(id, {fresh: true}) reads the chain, not the wallet panel or the cache', async () => {
  const F = await load();
  F.ctx.AFP.W.bal = { KOIN: 1n };
  let chain = 7n;
  F.ctx.Contract = function (o) { this.id = o.id; this.functions = { balanceOf: async () => ({ result: { value: String(chain) } }) }; };
  F.ctx.AFP.big = v => BigInt(v || 0);
  assert.strictEqual(await F.ctx.realBalance(KOIN), 1n, 'normal read: the wallet panel figure');
  assert.strictEqual(await F.ctx.realBalance(KOIN, { fresh: true }), 7n, 'fresh: the chain');
  assert.strictEqual(await F.ctx.realBalance('AAA'), 7n);
  chain = 3n;
  assert.strictEqual(await F.ctx.realBalance('AAA'), 7n, 'normal read: cached');
  assert.strictEqual(await F.ctx.realBalance('AAA', { fresh: true }), 3n, 'fresh: never the cached figure');
});

test('send flow: selling KOIN uses mana read from the chain now, not the stale panel figure', async () => {
  const kdx = [pair('pk', KOIN, VUSDT, 100000, 100000)];
  const F = await load({ kdx, bal: { [KOIN]: 20n * E8 }, mana: 1000, rc: 12n * E8 });
  F.D.set(VUSDT, [{ id: KOIN, bal: 20n * E8, amt: 9n * E8 }], [KOIN]);
  // chain mana 12: min(20, 12) - 5 kept - 6 for this sweep = 1 KOIN
  await F.D.go();
  const sw = F.sends[0].ops.find(o => o.name === 'swap_tokens_in');
  assert.strictEqual(BigInt(sw.args.amountIn) + BigInt((F.sends[0].ops.find(o => o.name === 'transfer') || { args: { value: '0' } }).args.value), 1n * E8);
});

test('routing: a sale never passes through a token on no list', async () => {
  const kdx = [pair('pa', 'AAA', 'ZZZ', 100000, 100000), pair('pz', 'ZZZ', KOIN, 100000, 100000)];
  const { E } = await load({ kdx });
  const [l] = await E.planLegs(null, [{ from: 'AAA', to: KOIN, amt: 10n * E8 }], { rough: true });
  assert.strictEqual(l.r, null, 'the only way is through ZZZ: no route');
});

test('send flow: a later sale whose best route would now pay the fee is not sent', async () => {
  const kdx = ['AAA', 'BBB', 'CCC', 'DDD'].map((s, i) => pair('p' + i, s, KOIN, 100000, 100000)).concat([pair('pu', VUSDT, KOIN, 100000, 100000)]);
  // our pool at 0.1% beats KoinDX's 0.25% at first; after the first transaction it is nearly empty
  const own = [{ A: 'vUSDT', B: 'KOIN', ra: 100000n * E8, rb: 100000n * E8, fee: 10 }];
  const bal = { AAA: E8, BBB: E8, CCC: E8, DDD: E8, [VUSDT]: 10n * E8 };
  const F = await load({ kdx, own, bal, onSend: (n, ctx) => { if (n === 1) { ctx.AFP.pools[0].ra = 10n * E8; ctx.AFP.pools[0].rb = 10n * E8; } } });
  F.D.set(KOIN, Object.keys(bal).map(id => ({ id, bal: bal[id], amt: bal[id] })), Object.keys(bal));
  await assert.rejects(F.D.go(), /would now pay the 0\.1% aggregator fee/);
  assert.strictEqual(F.sends.length, 1);
  assert.ok(F.sends[0].ops.every(o => o.args.token_in !== VUSDT));
});

test('a token calling itself HTML is shown as text everywhere', async () => {
  const bad = '<img src=x onerror=alert(1)>';
  const kdx = [pair('p0', 'AAA', KOIN, 100000, 100000)];
  const F = await load({ kdx, bal: { AAA: E8 }, syms: { AAA: bad } });
  F.D.set(KOIN, [], []);
  await F.D.scan();
  assert.ok(F.el('dsList').innerHTML.includes('&lt;img'), 'escaped in the list');
  assert.ok(!F.el('dsList').innerHTML.includes('<img'), 'never raw HTML in the list');
  await F.D.quoteNow();
  assert.ok(F.el('dsPlan').innerHTML.length > 0 && !F.el('dsPlan').innerHTML.includes('<img'), 'never raw HTML in the plan');
  assert.ok(!F.el('dsSum').innerHTML.includes('<img'), 'never raw HTML in the summary (fee line)');
  await F.D.go();
  const rows = F.reviews[0].rows.map(r => r.join(' ')).join(' ');
  assert.ok(rows.includes(bad) && !rows.includes('&lt;'), 'the confirm box gets plain text (it escapes it itself)');
});

test('"can\'t be sold" says why, in plain words: no pool, tiny pools, unlisted hop, too small', async () => {
  const tiny = pair('pt', 'CCC', KOIN, 1, 1); tiny.reserveUSD = '2';
  const kdx = [pair('pa', 'AAA', 'ZZZ', 100000, 100000), pair('pz', 'ZZZ', KOIN, 100000, 100000), tiny, pair('pd', 'DDD', KOIN, 1000000, 0.00000002)];
  const { E } = await load({ kdx });
  assert.strictEqual(E.whyNoRoute('BBB', KOIN, E8).code, 'none');
  assert.strictEqual(E.whyNoRoute('CCC', KOIN, E8).code, 'tiny');
  assert.match(E.whyNoRoute('CCC', KOIN, E8).text, /less than \$5/);
  assert.strictEqual(E.whyNoRoute('AAA', KOIN, E8).code, 'unlisted');
  assert.strictEqual(E.whyNoRoute('DDD', KOIN, 1n).code, 'small');
});

test('the review leads with a big total, and a token that can\'t be sold shows its reason and blocks the button', async () => {
  const kdx = [pair('p0', 'AAA', KOIN, 100000, 100000)];
  const F = await load({ kdx, bal: { AAA: 10n * E8, BBB: 3n * E8 } });
  F.D.set(KOIN, [{ id: 'AAA', bal: 10n * E8, amt: 10n * E8 }, { id: 'BBB', bal: 3n * E8, amt: 3n * E8 }], ['AAA', 'BBB']);
  await F.D.quoteNow();
  assert.match(F.el('dsSum').innerHTML, /class="dsBig"><span>You'll get about<\/span><b>[\d.,]+ KOIN<\/b>/);
  assert.match(F.el('dsPlan').innerHTML, /BBB[\s\S]*Can't be sold[\s\S]*No pool trades this token/);
  assert.match(F.el('dsWarn').textContent, /BBB can't be sold/);
  assert.strictEqual(F.el('dsGo').disabled, true);
  assert.match(F.el('dsGo').textContent, /Untick the token that can't be sold/);
});

test('"at least" is cut down, never rounded up, and the total is the sum of the minimums sent', async () => {
  const kdx = [pair('p0', 'AAA', KOIN, 100000, 100000)];
  const F = await load({ kdx, bal: { AAA: 300n * E8 } });
  F.ctx.AFP.fmt = (x, d) => x.toFixed(d); // plain, so the test reads the digits exactly
  assert.strictEqual(F.D.niceFloor(12345599999n, KOIN), '123.45', '123.45599999 shows as 123.45, never 123.46');
  assert.strictEqual(F.D.niceFloor(199999n, KOIN), '0.001999');
  F.D.set(KOIN, [{ id: 'AAA', bal: 300n * E8, amt: 300n * E8 }], ['AAA']);
  await F.D.go();
  const shown = Number(F.reviews[0].rows[0][1].match(/at least ([\d.]+)/)[1]);
  const sent = F.sends.flatMap(s => s.ops.filter(o => o.name === 'swap_tokens_in')).reduce((t, o) => t + BigInt(o.args.amountOutMin), 0n);
  assert.ok(shown > 100, 'the 2-decimal case');
  assert.ok(BigInt(Math.round(shown * 1e8)) <= sent, `shown ${shown} must not exceed the minimums sent ${sent}`);
});

test('finding balances: a token that cannot be sold is never ticked, its box is off, and its reason shows', async () => {
  const kdx = [pair('p0', 'AAA', KOIN, 100000, 100000)];
  const F = await load({ kdx, bal: { AAA: 10n * E8, BBB: 1n * E8 } }); // BBB is listed but has no pool
  F.D.set(KOIN, [], []);
  await F.D.scan();
  same(F.D.pick(), ['AAA']);
  const html = F.el('dsList').innerHTML;
  assert.match(html, /data-id="BBB"[^>]*disabled/);
  assert.match(html, /Can&#39;t be sold: no pool trades this token/);
});

test('whyNoRoute: pools that never reach the target within 3 steps', async () => {
  const kdx = [pair('a', 'AAA', 'BBB', 100000, 100000), pair('b', 'BBB', 'CCC', 100000, 100000), pair('c', 'CCC', 'DDD', 100000, 100000), pair('d', 'DDD', KOIN, 100000, 100000)];
  const { E } = await load({ kdx });
  assert.strictEqual(E.whyNoRoute('AAA', KOIN, E8).code, 'far');
});
