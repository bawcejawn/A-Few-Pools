// KoinDX's server down (502 for a day on 2026-12-30) or hanging: the site keeps KoinDX's pools by reading them from the
// chain (js/koindx-pools.js), never waits forever, does not ask the dead server again and again, and trusts no token more.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const ROOT = path.join(__dirname, '..', '..');
const src = f => fs.readFileSync(path.join(ROOT, f), 'utf8');
const KOIN = '19GYjDBVXU7keLbYvMLazsGQn3GTWHjHkK', VHP = '12Y5vW6gk8GceH53YfRkRre2Rrcsgw7Naq';

const varint = n => { const o = []; let v = BigInt(n); do { let b = Number(v & 127n); v >>= 7n; if (v) b |= 128; o.push(b); } while (v); return o; };
const reserves = (a, b) => Buffer.from([16, ...varint(a), 24, ...varint(b)]).toString('base64url');
// api: 'down' (502 page) | 'hang' | a function page -> body; chain: (pool id, node url) -> base64 answer, 'hang', or null (node error)
function load({ api = 'down', chain = () => reserves(10n ** 13n, 10n ** 13n), session = {}, on = false } = {}) {
  const seen = { api: 0, chain: [], now: 1e12, inFlight: 0, max: 0 };
  const store = session;
  const ctx = {
    console: { warn() {} }, AbortController, atob, TextDecoder, setImmediate,
    // the clock of the page: a deadline fires as soon as nothing else is left to do
    setTimeout: (f, ms) => { const t = setTimeout(() => { seen.now += ms; f(); }, 80); return t; }, clearTimeout,
    Date: { now: () => seen.now },
    sessionStorage: { getItem: k => (k in store ? store[k] : null), setItem: (k, v) => { store[k] = v; }, removeItem: k => { delete store[k]; } },
    fetch: async (url, o) => {
      if (url.startsWith('https://api.koindx.com/')) {
        seen.api++;
        if (api === 'hang') return new Promise(() => {}); // does not even obey the abort
        if (api === 'down') return { ok: false, status: 502, json: async () => { throw new SyntaxError('error code: 502'); } };
        return { ok: true, status: 200, json: async () => api(+url.match(/page=(\d+)$/)[1]) };
      }
      const id = JSON.parse(o.body).params.contract_id;
      seen.chain.push([id, url]); seen.inFlight++; seen.max = Math.max(seen.max, seen.inFlight);
      await new Promise(r => setImmediate(r));
      seen.inFlight--;
      const a = chain(id, url);
      if (a === 'hang') return new Promise(() => {});
      return a ? { ok: true, json: async () => ({ result: { result: a } }) } : { ok: false, status: 429, json: async () => ({}) };
    },
  };
  if (on) { seen.on = {}; ctx.addEventListener = (k, f) => { seen.on[k] = f; }; }
  ctx.window = ctx;
  vm.createContext(ctx);
  for (const f of ['js/koin-value.js', 'js/koinprice.js', 'js/koindx-pools.js']) vm.runInContext(src(f), ctx, { filename: f });
  return { K: ctx.AFPKoindx, seen, store, ctx };
}
const tk = (id, symbol) => ({ id, symbol, name: symbol, decimals: 8 });
const API_PAIR = { id: '1E8AjPZxKLJGFouXtNNkPcYxAgsTh4AUTN', token0: tk('koin', 'KOIN'), token1: tk(VHP, 'VHP'), reserve0: '5', reserve1: '6', reserveUSD: '7' };

test('the saved list is well formed: real addresses, whole decimals, no doubles, no price and no "listed" mark', () => {
  const { K } = load(), list = K.known(), addr = /^1[1-9A-HJ-NP-Za-km-z]{25,34}$/;
  assert.ok(list.length > 100, `${list.length} pools`);
  assert.strictEqual(new Set(list.map(p => p.id)).size, list.length);
  for (const p of list) {
    assert.deepStrictEqual(Object.keys(p), ['id', 'token0', 'token1']);
    assert.match(p.id, addr); assert.notStrictEqual(p.token0.id, p.token1.id);
    for (const t of [p.token0, p.token1]) {
      assert.deepStrictEqual(Object.keys(t), ['id', 'symbol', 'name', 'decimals']);
      assert.match(t.id, addr); assert.ok(t.symbol && Number.isInteger(t.decimals) && t.decimals >= 0 && t.decimals <= 18, p.id);
    }
  }
  // the pairs the site already names by address (js/koinprice.js) are in it, with the same tokens
  const at = new Map(list.map(p => [p.id, [p.token0.id, p.token1.id]]));
  const { ctx } = load();
  for (const [t, id] of Object.entries(ctx.KoinPrice.KOIN_PAIRS)) assert.deepStrictEqual([...at.get(id)].sort(), [KOIN, t].sort());
});

test('server up: its list is used as it is and the chain is not read', async () => {
  const { K, seen } = load({ api: pg => ({ result: pg === 1 ? [API_PAIR] : [] }) });
  const r = await K.pairs();
  assert.strictEqual(r.src, 'koindx'); assert.strictEqual(r.pairs[0], API_PAIR); assert.strictEqual(seen.chain.length, 0);
});

test('server down (502): every known pool comes from the chain, with the reserves read there and its size in KOIN', async () => {
  const { K, seen } = load({ chain: () => reserves(1234n * 10n ** 8n, 5n * 10n ** 8n) });
  const r = await K.pairs();
  assert.strictEqual(r.src, 'chain'); assert.strictEqual(r.pairs.length, K.known().length);
  assert.ok(r.pairs.every(p => p.reserve0 === '1234' && p.reserve1 === '5'));
  assert.ok(seen.max <= 8, `at most 8 reads at a time (${seen.max})`);
  const k = r.pairs.find(p => p.token0.id === KOIN); assert.ok(k.koin > 1234, `KOIN pool counts both sides: ${k.koin}`);
});

test('the biggest pools are handed over first, while the rest is still being read', async () => {
  const { K, seen } = load();
  const got = [];
  const r = await K.pairs({ first: x => got.push([x.length, seen.chain.length]) });
  assert.strictEqual(got.length, 1, 'once');
  assert.ok(got[0][0] >= 40 && got[0][1] < r.pairs.length, JSON.stringify(got));
});

test('server hanging: it ends by itself, and the chain is read', async () => {
  const { K, seen } = load({ api: 'hang' }), t0 = seen.now;
  const r = await K.pairs();
  assert.strictEqual(r.src, 'chain'); assert.ok(seen.now - t0 <= 3 * K.API_MS, 'the deadline ended it');
});

test('an answer that is not a pool list, or an empty one, is a failure (it never empties the page\'s pools)', async () => {
  for (const body of [{ message: 'error' }, { result: [] }, null, { result: [{ id: 5 }] }]) {
    const { K } = load({ api: () => body });
    assert.strictEqual((await K.pairs()).src, 'chain', JSON.stringify(body));
  }
});

test('a slow answer is not an outage: once KoinDX answers, the rest of the list gets more time', async () => {
  const { K, ctx, seen } = load();
  const f = ctx.fetch;
  // timers fire after 80 ms here: 50 ms to start and 60 ms more for the body only fits when the body has its own deadline
  ctx.fetch = async (url, o) => (url.includes('koindx') ? await new Promise(r => setTimeout(r, 50)) || { ok: true, json: async () => { await new Promise(r => setTimeout(r, 60)); return { result: url.endsWith('page=1') ? [API_PAIR] : [] }; } } : f(url, o));
  assert.strictEqual((await K.pairs()).src, 'koindx');
});

test('a silent server is tried again after a minute; the visitor\'s own lost connection or leaving the page marks nothing', async () => {
  const one = load({ api: 'hang' }); await one.K.pairs();
  const n = one.seen.api; one.seen.now += one.K.SLOW_MS + 1; await one.K.pairs();
  assert.ok(one.seen.api > n);
  const off = load(); off.ctx.navigator = { onLine: false }; await off.K.pairs();
  assert.deepStrictEqual(off.store, {});
  const go = load({ on: true }); go.seen.on.pagehide(); await go.K.pairs(); assert.deepStrictEqual(go.store, {});
  go.seen.on.pageshow(); await go.K.pairs(); assert.notDeepStrictEqual(go.store, {});
});

test('the dead server is not asked again for 5 minutes (also after a page change), then it is tried again', async () => {
  const session = {}, one = load({ session });
  await one.K.pairs(); const n = one.seen.api, c = one.seen.chain.length;
  await one.K.pairs(); await one.K.names();
  assert.strictEqual(one.seen.api, n, 'not asked again'); assert.strictEqual(one.seen.chain.length, c, 'a chain read is kept for a minute');
  const two = load({ session }); two.seen.now = one.seen.now;
  assert.strictEqual((await two.K.pairs()).src, 'chain'); assert.strictEqual(two.seen.api, 0);
  const three = load({ session, api: pg => ({ result: pg === 1 ? [API_PAIR] : [] }) }); three.seen.now = one.seen.now + three.K.DOWN_MS + 1;
  assert.strictEqual((await three.K.pairs()).src, 'koindx'); assert.deepStrictEqual(session, {}, 'the mark is gone');
});

test('two askers at once share one run', async () => {
  const { K, seen } = load();
  const [a, b] = await Promise.all([K.pairs(), K.pairs()]);
  assert.strictEqual(a, b); assert.strictEqual(seen.chain.length, K.known().length);
});

test('one node failing: the other is asked; pools no node answers for are left out; nothing hangs', async () => {
  const one = load({ chain: (id, url) => (url.includes('koinosblocks') ? null : reserves(10n ** 12n, 10n ** 12n)) });
  assert.strictEqual((await one.K.pairs()).pairs.length, one.K.known().length);
  const gone = one.K.known()[3].id;
  const two = load({ chain: id => (id === gone ? null : reserves(10n ** 12n, 10n ** 12n)) });
  const r2 = await two.K.pairs();
  assert.ok(!r2.pairs.some(p => p.id === gone)); assert.deepStrictEqual([...r2.unread], [gone]);
  const three = load({ chain: () => 'hang' });
  await assert.rejects(three.K.pairs(), /no KoinDX pool could be read/);
});

test('an empty pool, or an answer without both reserves, is left out', async () => {
  const [a, b] = load().K.known().map(p => p.id);
  const { K } = load({ chain: id => (id === a ? reserves(0n, 5n) : id === b ? Buffer.from([16, 5]).toString('base64url') : reserves(10n ** 12n, 10n ** 12n)) });
  const ids = (await K.pairs()).pairs.map(p => p.id);
  assert.ok(!ids.includes(a) && !ids.includes(b) && ids.length > 100);
});

test('pools of the last KoinDX list are read too, but only well-formed ones', async () => {
  const NEW = '17WzWfZYkkmBfeBhQSXRc5vYWjRYEpKgG7', T1 = '1Htbqhoi9ixk1VvvKDhSinD5PcnJvzDSjH';
  const { K } = load();
  const base = K.known().length;
  const r = await K.pairs({ extra: [
    { id: NEW, token0: tk('koin', 'KOIN'), token1: tk(T1, 'KAS') }, { id: NEW, token0: tk('koin', 'KOIN'), token1: tk(T1, 'KAS') },
    { id: '<img>', token0: tk('koin', 'KOIN'), token1: tk(T1, 'KAS') }, { id: T1, token0: tk('koin', 'KOIN'), token1: tk(KOIN, 'KOIN') },
    { id: VHP, token0: { ...tk(T1, 'KAS'), decimals: 99 }, token1: tk('koin', 'KOIN') }, null,
  ] });
  assert.strictEqual(r.pairs.length, base + 1);
  assert.strictEqual(r.pairs.find(p => p.id === NEW).token0.id, KOIN);
});

// ---------- the swap page ----------
function swapPage(pairs, { fetch, meta, timer = () => 0 } = {}) {
  const ctx = { AFP_TEST: true, console: { warn() {} }, setTimeout: timer, URLSearchParams, localStorage: { getItem: () => null, setItem() {} },
    document: { getElementById: () => null, addEventListener() {} }, fetch: fetch || (async () => { throw new Error('offline'); }) };
  ctx.window = ctx; vm.createContext(ctx);
  for (const f of ['js/official-tokens.js', 'js/token-safety.js', 'js/loopcore.js']) vm.runInContext(src(f), ctx, { filename: f });
  ctx.POOLS_CONFIG = { tokens: [{ sym: 'KOIN', id: KOIN, dec: 8 }] };
  ctx.AFP = { T: { KOIN: { id: KOIN, sym: 'KOIN', dec: 8 } }, pools: [], KDX_RAW: pairs, KDX_DONE: true, provider: { invokeGetContractMetadata: async id => ({ value: { hash: meta ? meta(id, ctx.AFPSafety) : '' } }) } };
  vm.runInContext(src('js/swap.js'), ctx, { filename: 'swap.js' });
  ctx.AFPSwapTest.page = ctx;
  return ctx.AFPSwapTest;
}
const UP = '17t977jJZ7DYKPQsjqtStbpvmde1DditXW', X = '1Htbqhoi9ixk1VvvKDhSinD5PcnJvzDSjH';
const pair = (id, a, b, koin, more = {}) => ({ id, token0: a, token1: b, reserve0: '10000', reserve1: '10000', reserveUSD: '0', koin, ...more });

test('swap: a chain-read pool with no dollar figure is used by its KOIN size; a dust one is not', async () => {
  const S = swapPage([pair('p1', tk(KOIN, 'KOIN'), tk(UP, 'UP'), 20000)]);
  assert.ok((await S.best(KOIN, UP, 10n ** 8n, { rough: true })).out > 0n);
  assert.strictEqual(await swapPage([pair('p1', tk(KOIN, 'KOIN'), tk(UP, 'UP'), 499)]).best(KOIN, UP, 10n ** 8n, { rough: true }), null);
});

test('swap: being in the saved list never makes a token listed: no route THROUGH it, and a copycat stays blocked', async () => {
  const FAKE = '1NukkXJRYagDxqCt1RTDixAU7tq343g6Ea';
  const S = swapPage([pair('p1', tk(KOIN, 'KOIN'), tk(X, 'KAS'), 20000), pair('p2', tk(X, 'KAS'), tk(UP, 'UP'), 20000), pair('p3', tk(KOIN, 'KOIN'), tk(FAKE, 'vUSDT'), 20000)]);
  assert.strictEqual(await S.best(KOIN, UP, 10n ** 8n, { rough: true }), null);
  assert.ok(!S.tokInfo(X).listed);
  assert.match(S.safetyHtml([FAKE]), /not the real vUSDT/);
});

test('swap: the safety card gives a pool\'s size in KOIN when there is no dollar figure', () => {
  const S = koin => { const s = swapPage([pair('p1', tk(KOIN, 'KOIN'), tk(X, 'KAS'), koin)]); s.start(); s.poolsChanged(); return s.safetyHtml([X]); };
  assert.match(S(200000), /1 pool; the deepest holds about 200,000 KOIN in all\./); assert.match(S(600), /600 KOIN in all: very thin/);
  // a small pool with an old dollar figure next to a deep one known in KOIN: the deep one counts
  const card = p => S(1) && swapPage([]).page.AFPSafety.card({ sym: 'KAS', id: X }, p);
  assert.match(card([{ usd: 8 }, { usd: 0, koin: 200000 }]).lines.at(-1).text, /2 pools; .* 200,000 KOIN in all\.$/);
  assert.match(card([{ usd: 5000, koin: 500000 }, { usd: 0, koin: 600 }]).lines.at(-1).text, /2 pools; .*\$5,000\.$/);
});

test('swap: tokens of pools that come in after the start get their code check too', async () => {
  const p1 = pair('p1', tk(KOIN, 'KOIN'), tk(X, 'KAS'), 20000), p2 = pair('p2', tk(X, 'KAS'), tk(UP, 'UP'), 20000);
  const S = swapPage([], { meta: (id, safety) => safety.KNOWN_CODE[0] });
  S.start(); await S.checkCodes(); assert.ok(!S.codeOk(X));
  S.page.AFP.KDX_RAW = [p1, p2]; await S.poolsChanged();
  assert.ok(S.codeOk(X)); assert.ok((await S.best(KOIN, UP, 10n ** 8n, { rough: true, code: true })).out > 0n);
});

test('swap: a token list later than 6 seconds does not hold the start up, and still counts when it comes', async () => {
  let late, give;
  const S = swapPage([], { timer: (f, ms) => { if (ms === 6000) late = f; return 0; }, fetch: () => new Promise(r => { give = () => r({ json: async () => ({ tokens: [{ address: X, symbol: 'KAS', name: 'Kaspa', decimals: 8 }] }) }); }) });
  const loaded = S.loadTokens(); late(); await loaded; S.start();
  assert.ok(!S.tokInfo(X));
  give(); await new Promise(r => setTimeout(r, 20));
  assert.ok(S.tokInfo(X).listed);
});

test('AB-044: a late token list landing while a token\'s decimals are read on chain does not undo them', async () => {
  let late, give, answer;
  const S = swapPage([], { timer: (f, ms) => { if (ms === 6000) late = f; return 0; }, fetch: () => new Promise(r => { give = () => r({ json: async () => ({ tokens: [{ address: X, symbol: 'KAS', name: 'Kaspa', decimals: 8 }] }) }); }) });
  const loaded = S.loadTokens(); late(); await loaded; S.start();
  S.addTok({ id: X, sym: 'KAS', dec: 8 });
  S.page.AFP.lookupToken = () => new Promise(r => { answer = () => r({ raw: 'KAS', sym: 'KAS', dec: 6 }); });
  const sure = S.sureDec(X); give(); await new Promise(r => setTimeout(r, 20)); answer(); await sure;
  assert.deepStrictEqual([S.tokInfo(X).dec, S.tokInfo(X).decOk, S.tokInfo(X).listed], [6, true, true]);
});

test('the pages: helper loaded before its users, none asks KoinDX\'s pool server itself, and the token list has a deadline', () => {
  for (const [f, js] of [['index.html', ['pools.js']], ['route.html', ['route.js', 'orderbook-page.js']], ['holders.html', ['holders.js']], ['tokens.html', ['tokens-page.js']]]) {
    const h = src(f), i = h.indexOf('js/koindx-pools.js?v=');
    assert.ok(i > 0, f); for (const j of js) { assert.ok(h.indexOf(`js/${j}?v=`) > i, `${f}: ${j}`); assert.ok(!src('js/' + j).includes('api.koindx.com'), j); }
    if (f !== 'holders.html') { const v = h.indexOf('js/koin-value.js?v='); assert.ok(v > 0 && v < i, `${f}: pool sizes need js/koin-value.js`); }
    assert.match(h, /connect-src [^;]*https:\/\/api\.koinos\.io https:\/\/api\.koinosblocks\.com/, f);
  }
  assert.match(src('js/tokens-page.js'), /Promise\.race\(\[[^\n]*tokens\.koindx\.com[^\n]*no answer in time'\)\), 6000\)/);
  assert.ok(!/\.sign\(|signTransaction|sendTransaction|submit_transaction|kondor/i.test(src('js/koindx-pools.js')), 'read only');
});

test('pools page: chain-read pools are never saved as KoinDX\'s list, and a pool no node answered for keeps its row', async () => {
  const s = src('js/pools.js'), a = s.indexOf('  async function loadMarket() {'), b = s.indexOf('// ---------- any token', a);
  const run = async (res, had) => {
    const out = { saved: 0, used: null };
    await new Function('T', 'CFG', 'localStorage', 'window', 'out', 'had', `let MARKET = {}, MARKET_KOINPX = 0, KDX_DONE = false, KDX_RAW = had; const KDX_CACHE = 'k', slimTok = t => t, useKdx = x => { out.used = x; };\n${s.slice(a, b)}\nreturn loadMarket().then(() => { out.done = KDX_DONE; });`)(
      { KOIN: { id: KOIN } }, { tokens: [{ sym: 'KOIN', id: KOIN }] }, { setItem() { out.saved++; } }, { AFPKoindx: { pairs: async () => { if (!res) throw new Error('x'); return res; } } }, out, had);
    return out;
  };
  const p = [pair('p1', tk(KOIN, 'KOIN'), tk(UP, 'UP'), 1)];
  assert.deepStrictEqual(await run({ src: 'koindx', pairs: p }, []), { saved: 1, used: p, done: true });
  assert.deepStrictEqual(await run({ src: 'chain', pairs: p }, []), { saved: 0, used: p, done: true });
  const old = [{ id: 'p1', old: 1 }, { id: 'p2' }, { id: 'p3' }]; // p1 read again, p2 no answer, p3 read and empty
  assert.deepStrictEqual(await run({ src: 'chain', pairs: p, unread: ['p2'] }, old), { saved: 0, used: [...p, { id: 'p2' }], done: true });
  assert.deepStrictEqual(await run(null, old), { saved: 0, used: null, done: true });
});

test('pools page: when it started with the biggest pools, the swap box is told once the rest is there', async () => {
  const s = src('js/pools.js'), a = s.indexOf('  async function loadMarket() {'), b = s.indexOf('// ---------- any token', a);
  const run = async had => {
    const log = [];
    await new Function('T', 'CFG', 'window', 'log', 'had', `let MARKET = {}, MARKET_KOINPX = 0, KDX_DONE = false, KDX_RAW = had; const useKdx = x => { KDX_RAW = x; log.push(x.length); };\n${s.slice(a, b)}\nreturn loadMarket();`)(
      { KOIN: { id: KOIN } }, { tokens: [] }, { AFPSwapEngine: { poolsChanged: () => log.push('told') }, AFPKoindx: { pairs: async ({ first }) => { const p = [pair('p1', tk(KOIN, 'KOIN'), tk(UP, 'UP'), 1), pair('p2', tk(KOIN, 'KOIN'), tk(X, 'KAS'), 1)]; first(p.slice(0, 1)); return { src: 'chain', pairs: p }; } } }, log, had);
    return log;
  };
  assert.deepStrictEqual(await run([]), [1, 2, 'told']);
  assert.deepStrictEqual(await run([{ id: 'p9' }]), [2], 'a page with a saved list keeps it until the whole read is in');
});
