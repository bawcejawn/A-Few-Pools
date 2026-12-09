// Holders page: "paste any token address" reads any Koinos token's holders live from the chain (read-only),
// and marks a token that isn't in A Few Pools as unvetted (with a copycat warning when its name copies a real one).
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const ROOT = path.join(__dirname, '..', '..');
const src = f => fs.readFileSync(path.join(ROOT, f), 'utf8');
const L = require('../../js/holders-live.js');
const S = require('../../js/token-safety.js');

const TOKEN = '1BRmrUgtSQVUggoeE9weG4f7nidyydnYfQ';
const A = '1AWBxUwhFsVGJWyJ1c8u2Y4aV3fWj3cX9Z', B = '17sSArs9dkLDbDjt9Vj3vjKz3Uw3o7pvQJ';

test('addresses: only Koinos base58 addresses are accepted', () => {
  assert.ok(L.isAddress(TOKEN));
  for (const bad of ['', '0x1234', 'KOIN', TOKEN + 'x'.repeat(10), '2BRmrUgtSQVUggoeE9weG4f7nidyydnYfQ', '1BRmrUgtSQVUggoeE9weG4f7nidyydnYf0', null, undefined, 42])
    assert.ok(!L.isAddress(bad), `accepted ${bad}`);
});

test("a token's own symbol is cleaned before it is shown", () => {
  assert.strictEqual(L.cleanSymbol('<img src=x onerror=alert(1)>'), 'img src=x onerro');
  assert.strictEqual(L.cleanSymbol('  UP\u0000 '), 'UP');
  assert.strictEqual(L.cleanSymbol(''), '?');
  assert.ok(L.cleanSymbol('A'.repeat(100)).length <= 16);
});

test('history pages: newest first, cover [lo, hi) exactly once, at most 500 each', () => {
  const p = L.pageStarts(1201, 0);
  assert.deepStrictEqual(p, [{ seq: 1200, limit: 500 }, { seq: 700, limit: 500 }, { seq: 200, limit: 201 }]);
  const covered = p.flatMap(x => Array.from({ length: x.limit }, (_, i) => x.seq - i)).sort((a, b) => a - b);
  assert.deepStrictEqual(covered, Array.from({ length: 1201 }, (_, i) => i));
  assert.deepStrictEqual(L.pageStarts(0, 0), []);
  // a later batch continues where the last one stopped
  const lo = 1201 - L.STEP < 0 ? 0 : 1201 - L.STEP;
  assert.strictEqual(L.pageStarts(1201, lo).at(-1).seq - L.pageStarts(1201, lo).at(-1).limit + 1, lo);
});

test("accounts come only from the token's own events, never the token itself", () => {
  const vals = [
    { trx: { receipt: { events: [{ source: TOKEN, impacted: [A, TOKEN] }, { source: 'otherContract', impacted: [B] }] } } },
    { block: { receipt: { events: [{ source: TOKEN, impacted: [B, 'not-an-address'] }] } } },
    {}, null,
  ];
  assert.deepStrictEqual([...L.touched(vals, TOKEN)].sort(), [A, B].sort());
});

test('live data has the same shape as the published lists, sorted, zero balances left out', () => {
  const d = L.build({ token: TOKEN, symbol: 'ABC', decimals: 8, supply: 1000n, balances: { [A]: '5', [B]: '700', x: '0' }, read: 400, total: 1000 });
  assert.deepStrictEqual(d.holders, [{ a: B, b: '700' }, { a: A, b: '5' }]);
  assert.strictEqual(d.holderCount, 2);
  assert.strictEqual(d.heldTotal, '705');
  assert.strictEqual(d.complete, false);
  assert.strictEqual(d.source, 'live');
  assert.strictEqual(L.build({ token: TOKEN, symbol: 'ABC', decimals: 8, supply: 0, balances: {}, read: 10, total: 10 }).complete, true);
});

test('copycat names of official tokens are caught (same rules as the swap box)', () => {
  const trusted = [{ sym: 'KOIN', id: '19GYjDBVXU7keLbYvMLazsGQn3GTWHjHkK' }, { sym: 'vUSDT', id: '12VoHz41a4HtfiyhTWbg9RXqGMRbYk6pXh' }];
  assert.strictEqual(L.copies('K0IN', TOKEN, trusted, S.look).sym, 'KOIN');
  assert.strictEqual(L.copies('v-usdt', TOKEN, trusted, S.look).sym, 'vUSDT');
  assert.strictEqual(L.copies('MEME', TOKEN, trusted, S.look), null);
  assert.strictEqual(L.copies('KOIN', '19GYjDBVXU7keLbYvMLazsGQn3GTWHjHkK', trusted, S.look), null, 'the real token is not its own copy');
});

test('holders page: lookup box, unvetted warning, scripts and read-only chain access', () => {
  const html = src('holders.html'), js = src('js/holders.js');
  assert.match(html, /id="addr"[^>]*placeholder="Or paste any Koinos token address…"/);
  assert.match(html, /id="addrGo"/);
  assert.match(html, /id="unvetted"[^>]*hidden/);
  for (const f of ['token-safety', 'holders-live']) assert.ok(html.indexOf(`js/${f}.js?v=`) > 0 && html.indexOf(`js/${f}.js?v=`) < html.indexOf('js/holders.js?v='), `${f}.js must load before holders.js`);
  // the page's chain access stays limited to the two public Koinos nodes it already used (no new hosts)
  // (plus KoinDX's public token list for the "Other tokens" group, the same host the Tokens page reads)
  assert.match(html, /connect-src 'self' https:\/\/api\.koinos\.io https:\/\/api\.koinosblocks\.com https:\/\/api\.koindx\.com https:\/\/tokens\.koindx\.com https:\/\/raw\.githubusercontent\.com;/);
  assert.match(js, /Unvetted token\./);
  // read-only: no signing, no wallet, no transactions
  assert.ok(!/\.sign\(|signTransaction|sendTransaction|Signer|kondor|walletconnect/i.test(js + src('js/holders-live.js')), 'holders scripts must stay read-only');
  // a looked-up symbol is escaped before it reaches innerHTML
  assert.match(js, /<option value="\$\{esc\(t\.token\)\}">\$\{esc\(t\.symbol\)\}/);
  assert.match(js, /grp\('Looked up by address', g\.extra, ' · unvetted'\)/);
});

// ---- 2026-12-09: the page is back (Carl): verified tokens first, contracts marked, pie of real holders ----
const vm = require('vm');
const KOIN = '19GYjDBVXU7keLbYvMLazsGQn3GTWHjHkK', UP = '17t977jJZ7DYKPQsjqtStbpvmde1DditXW';
const meta = methods => ({ meta: { abi: JSON.stringify({ methods: Object.fromEntries(methods.map(m => [m, {}])) }) } });

test('account kinds from the chain: wallet, smart wallet, pool, other contract', () => {
  assert.strictEqual(L.accountKind({}), '', 'no contract: a plain wallet');
  assert.strictEqual(L.accountKind(null), '');
  assert.strictEqual(L.accountKind({ meta: {} }), '');
  assert.strictEqual(L.accountKind(meta(['authorize', 'set_allowance'])), 'w', "the bot's Bot Guard is a smart wallet");
  assert.strictEqual(L.accountKind(meta(['swap', 'get_reserves', 'transfer', 'balance_of', 'mint', 'burn'])), 'p', 'a KoinDX-style pool');
  assert.strictEqual(L.accountKind(meta(['authorize', 'stake', 'unstake', 'claim', 'getStakes'])), 'c', 'a staking contract');
  assert.strictEqual(L.accountKind(meta(['authorize', 'lock', 'unlock', 'get_lock'])), 'c', 'a lock contract');
  assert.strictEqual(L.accountKind(meta(['authorize', 'lock', 'unlock'])), 'c', 'a small lock contract is still a contract (not counted by size)');
  assert.strictEqual(L.accountKind(meta(['authorize', 'set_allowance', 'get_allowances', 'remove_allowance'])), 'w', 'a bigger smart wallet is still a wallet');
  assert.strictEqual(L.accountKind(meta(['get_info', 'get_deal', 'create', 'take', 'cancel'])), 'c', 'escrow-style: no authorize, keeps deals');
  assert.strictEqual(L.accountKind(meta(['name', 'symbol', 'balance_of', 'transfer', 'mint'])), 'c', 'a token contract holding another token');
  assert.strictEqual(L.accountKind(meta(['authorize', 'get_block', 'alphabet', 'border_color', 'devote'])), 'w', 'whole words only: block, alphabet, border, devote are not custody words');
  assert.strictEqual(L.accountKind(meta(['authorize', 'getBulkUserStakes'])), 'c', 'camelCase names are split into words');
  // code we can't read is never dropped from the pie on a guess
  assert.strictEqual(L.accountKind({ meta: { abi: '{not json' } }), '');
  assert.strictEqual(L.accountKind({ meta: { hash: 'x' } }), '');
  assert.strictEqual(L.accountKind(meta([])), '');
});

test('the data job lists every verified Koinos token (not the Ethereum ones) and marks the largest holders', () => {
  const ids = L.officialKoinosIds(src('js/official-tokens.js'));
  for (const id of [KOIN, UP, '12Y5vW6gk8GceH53YfRkRre2Rrcsgw7Naq', '1DdERbxQte8XCwLQT8KVDyq1NJo5EGhpdg']) assert.ok(ids.includes(id), id);
  assert.ok(ids.every(L.isAddress), 'only Koinos addresses');
  assert.deepStrictEqual(L.officialKoinosIds("koinos: [ { sym: 'A', name: 'a', id: '0xabc' } ], ethereum: [ { sym: 'B', name: 'b', id: '" + UP + "' } ]"), []);
  const job = src('scripts/token-holders.mjs');
  assert.match(job, /officialKoinosIds\(fs\.readFileSync\('js\/official-tokens\.js'/);
  assert.strictEqual(job.split('holders: listed, kindsChecked: await markKinds(listed),').length, 3, 'both writers (history and KoinosScan) mark kinds and say how many they checked');
  assert.match(job, /contract_meta_store\.get_contract_meta/);
  assert.strictEqual(L.KIND_TOP, 100);
});

// runs js/holders.js against a fake page and fake network
async function page({ index, lists, koindx, ask = '', rpc = null, token = null, until = null }) {
  const els = {};
  const el = id => (els[id] ||= {
    id, innerHTML: '', textContent: '', value: '', hidden: false, checked: false, dataset: {},
    firstChild: { textContent: '' }, classList: { toggle() {} }, querySelectorAll: () => [], on: {}, addEventListener(t, f) { this.on[t] = f; }, set onclick(f) {},
  });
  // a <select> keeps a value only if it has that option
  const tok = el('tok'); let v = '';
  Object.defineProperty(tok, 'value', { get: () => v, set: x => { v = tok.innerHTML.includes(`value="${x}"`) ? x : (tok.innerHTML.match(/value="([^"]+)"/) || [])[1] || ''; } });
  const json = x => ({ ok: true, status: 200, json: async () => x });
  const ctx = {
    console: { warn() {}, log() {} }, Math, Number, String, BigInt, Date, Promise, JSON, Object, Array, Set, Map, URL, URLSearchParams, isFinite, Error,
    setTimeout, clearTimeout, setInterval: () => 0, AbortController,
    location: { href: 'https://afewpools.com/holders.html' + ask, search: ask }, history: { replaceState() {} },
    document: { getElementById: el, title: '' },
    fetch: async (u, o) => {
      if (o && o.method === 'POST' && rpc) { const b = JSON.parse(o.body); return json({ jsonrpc: '2.0', id: 1, result: await rpc(b.method, b.params) }); }
      if (u.includes('holders-index.json')) return json(index);
      const m = u.match(/holders-([^.]+)\.json/); if (m) return lists[m[1]] ? json(lists[m[1]]) : { ok: false, status: 404 };
      if (u.includes('tokens.koindx.com')) return json({ tokens: koindx });
      if (u.includes('api.koindx.com')) return json({ result: [] });
      throw new Error('unexpected fetch ' + u);
    },
  };
  ctx.window = ctx;
  if (token) {
    // koilib stand-ins: a token contract answering symbol, decimals, supply and balances
    ctx.Provider = function () {};
    ctx.utils = { tokenAbi: {} };
    ctx.POOL_ABI = {};
    ctx.Contract = function ({ id }) { this.functions = token(id); };
  }
  vm.createContext(ctx);
  for (const f of ['js/pools-config.js', 'js/official-tokens.js', 'js/token-safety.js', 'js/holders-live.js', 'js/holders.js']) vm.runInContext(src(f), ctx, { filename: f });
  for (let i = 0; i < 100 && !/holders/.test(el('donutSub').textContent + el('rows').innerHTML); i++) await new Promise(r => setTimeout(r, 5));
  await new Promise(r => setTimeout(r, 30));
  for (let i = 0; until && i < 200 && !until(el); i++) await new Promise(r => setTimeout(r, 5));
  return el;
}

test('token picker: verified tokens first (official order), then our other pool tokens, then KoinDX list', async () => {
  const OTHER = '1BRmrUgtSQVUggoeE9weG4f7nidyydnYfQ', FAKE = '1Fck65EpAr8za7FAHipC3wKdZswabGHHNM', LISTED = '1KoxeNMCRjwYTmigXYrmmpXr7Gt3z7L4dL';
  const el = await page({
    index: [{ token: UP, symbol: 'UP', complete: true }, { token: KOIN, symbol: 'KOIN', complete: true }, { token: OTHER, symbol: 'POOLY', complete: false }],
    lists: { [KOIN]: { token: KOIN, symbol: 'KOIN', decimals: 8, totalSupply: '1000', holderCount: 1, heldTotal: '10', complete: true, updated: new Date().toISOString(), holders: [{ a: B, b: '10' }] } },
    koindx: [{ address: KOIN, symbol: 'KOIN' }, { address: FAKE, symbol: 'K0IN' }, { address: LISTED, symbol: 'ZED<b>' }, { address: 'not-an-address', symbol: 'X' }],
  });
  const h = el('tok').innerHTML;
  const groups = [...h.matchAll(/<optgroup label="([^"]+)">/g)].map(m => m[1]);
  assert.deepStrictEqual(groups, ['Verified tokens', 'Other tokens in A Few Pools', 'Other tokens on the KoinDX list']);
  const order = [...h.matchAll(/value="([^"]+)"/g)].map(m => m[1]);
  const off = L.officialKoinosIds(src('js/official-tokens.js'));
  assert.deepStrictEqual(order.slice(0, off.length), off, 'every verified token first, in the official order');
  assert.deepStrictEqual(order.slice(off.length), [OTHER, LISTED], 'then our other pool token, then the KoinDX list (no copycat, no repeat, no junk)');
  assert.match(h, /POOLY \(partial\)/);
  assert.match(h, /ZEDb · unvetted/, "a list token's name is cleaned");
  assert.strictEqual(el('tok').value, KOIN, 'opens on KOIN');
});

test('pie chart: pools and contracts are left out, people and smart wallets stay in; tags name what each is', async () => {
  const P = '1E8AjPZxKLJGFouXtNNkPcYxAgsTh4AUTN', C = '1JdWbd5SrK4rkmqNABubLr4q8JPbpq5vhJ', X = '1GpeFzz9rGcEp9y8S9wo8nWoCimu91F8BW', W = '155eDg56RnPyKi129vxJDxPJuM7DaRUJiY';
  const holders = [{ a: P, b: '500', k: 'p' }, { a: X, b: '200', k: 'c' }, { a: C, b: '100' }, { a: A, b: '120' }, { a: W, b: '80', k: 'w' }];
  const el = await page({
    index: [{ token: KOIN, symbol: 'KOIN', complete: true }],
    lists: { [KOIN]: { token: KOIN, symbol: 'KOIN', decimals: 0, totalSupply: '1000', holderCount: 5, heldTotal: '1000', complete: true, updated: new Date().toISOString(), holders } },
    koindx: [],
  });
  const sub = el('donutSub').textContent;
  assert.match(sub, /^2 holders keep 200 KOIN/, 'A and the smart wallet: ' + sub);
  assert.match(sub, /the other 500 KOIN \(50\.0%\) sits in liquidity pools and 300 KOIN \(30\.0%\) in other contracts/);
  const rows = el('rows').innerHTML;
  assert.match(rows, /tag pool">Liquidity pool</);
  assert.match(rows, /tag shared">Contract</);
  assert.match(rows, /tag shared">Escrow swap contract</, 'our own contracts are named from pools-config.js');
  assert.match(rows, /tag wallet">Smart wallet</);
  assert.match(el('donutTitle').textContent, /leaving out liquidity pools and other contracts/);
});

test('any token read live: the browser asks the chain which big holders are contracts, and the pie leaves them out', async () => {
  const LIVE = '1BRmrUgtSQVUggoeE9weG4f7nidyydnYfQ', STAKE = '1Fck65EpAr8za7FAHipC3wKdZswabGHHNM', POOL = '1E8AjPZxKLJGFouXtNNkPcYxAgsTh4AUTN', ME = '1GpeFzz9rGcEp9y8S9wo8nWoCimu91F8BW';
  const bal = { [A]: '300', [STAKE]: '500', [POOL]: '100', [ME]: '100' };
  const asked = [];
  const el = await page({
    ask: '?token=' + LIVE, index: [], lists: {}, koindx: [],
    token: () => ({
      symbol: async () => ({ result: { value: 'LIV' } }), decimals: async () => ({ result: { value: 0 } }), totalSupply: async () => ({ result: { value: '1000' } }),
      balanceOf: async ({ owner }) => ({ result: { value: bal[owner] || '0' } }),
    }),
    rpc: async (method, p) => {
      if (method === 'account_history.get_account_history') return p.seq_num == null ? { values: [{ seq_num: '3' }] } : { values: [{ trx: { receipt: { events: [{ source: LIVE, impacted: [A, STAKE, POOL, ME] }] } } }] };
      if (method === 'contract_meta_store.get_contract_meta') { asked.push(p.contract_id); return p.contract_id === STAKE ? meta(['authorize', 'stake', 'unstake']) : p.contract_id === POOL ? meta(['swap', 'get_reserves']) : {}; }
      throw new Error(method);
    },
    until: el => /Contract</.test(el('rows').innerHTML) && /in other contracts/.test(el('donutSub').textContent),
  });
  assert.ok(asked.includes(STAKE) && asked.includes(POOL), 'checked on the chain: ' + asked.join(','));
  assert.match(el('unvetted').innerHTML, /Unvetted token\./);
  assert.match(el('tok').innerHTML, /<optgroup label="Looked up by address"><option value="1BRmrUgtSQVUggoeE9weG4f7nidyydnYfQ">LIV · unvetted/);
  assert.match(el('rows').innerHTML, /tag shared">Contract</);
  assert.match(el('rows').innerHTML, /tag pool">Liquidity pool</);
  assert.match(el('donutSub').textContent, /^2 holders keep 400 LIV .* 100 LIV \(10\.0%\) sits in liquidity pools and 500 LIV \(50\.0%\) in other contracts/);
});

test('a token switch mid-read never paints the old reading (contract checks and our pool rows)', async () => {
  const LIVE = '1BRmrUgtSQVUggoeE9weG4f7nidyydnYfQ', HOLD = '1Fck65EpAr8za7FAHipC3wKdZswabGHHNM';
  const POOLC = require('vm').runInNewContext(src('js/pools-config.js') + ';window.POOLS_CONFIG.contract', { window: {} });
  let release, releaseKoin; const gate = new Promise(r => { release = r; }), gateKoin = new Promise(r => { releaseKoin = r; });
  let poolAsked = 0;
  const el = await page({
    ask: '?token=' + LIVE, koindx: [],
    index: [{ token: KOIN, symbol: 'KOIN', complete: true }],
    // the KOIN list also holds the LIVE token's holder and our pool contract, so a mix-up would show
    lists: { [KOIN]: { token: KOIN, symbol: 'KOIN', decimals: 0, totalSupply: '100', holderCount: 3, heldTotal: '22', kindsChecked: 3, complete: true, updated: new Date().toISOString(), holders: [{ a: A, b: '10' }, { a: POOLC, b: '7' }, { a: HOLD, b: '5' }] } },
    token: id => id === POOLC
      // our pool contract: the LIVE token's pools answer only after the switch, with a pool the KOIN list must not get
      ? { get_pool: async ({ token_a }) => { poolAsked++; await (token_a === LIVE ? gate : gateKoin); return { result: { exists: true, token_a, token_b: 'x', reserve_a: '7', reserve_b: '7', fee_bps: 30 } }; } }
      : { symbol: async () => ({ result: { value: 'LIV' } }), decimals: async () => ({ result: { value: 0 } }), totalSupply: async () => ({ result: { value: '100' } }), balanceOf: async () => ({ result: { value: '50' } }) },
    rpc: async (method, p) => {
      if (method === 'account_history.get_account_history') return p.seq_num == null ? { values: [{ seq_num: '1' }] } : { values: [{ trx: { receipt: { events: [{ source: LIVE, impacted: [HOLD] }] } } }] };
      if (method === 'contract_meta_store.get_contract_meta') { await gate; return meta(['stake']); }
      throw new Error(method);
    },
    until: el => /LIV/.test(el('stat').innerHTML || '') && poolAsked > 0,
  });
  // the visitor picks KOIN while the LIVE token's contract checks and pool reads are still waiting
  el('tok').value = KOIN; el('tok').on.change();
  await new Promise(r => setTimeout(r, 30));
  release();                                     // the old token's reads finish first…
  await new Promise(r => setTimeout(r, 30));
  releaseKoin();                                 // …then KOIN's pool reads, and KOIN paints
  await new Promise(r => setTimeout(r, 60));
  el('q').on.input();                            // any later repaint uses the same rows
  const rows = el('rows').innerHTML;
  assert.match(rows, new RegExp(A), 'the KOIN list is shown');
  assert.match(rows, new RegExp(HOLD), 'a KOIN holder');
  assert.doesNotMatch(rows, /Contract</, "the old token's contract check never marks KOIN's rows");
  assert.doesNotMatch(rows, /A Few Pools · LIV/, "the old token's pool rows never land in KOIN's list");
  assert.match(rows, /A Few Pools · KOIN\//, "KOIN's own pool rows do");
});

test('verified tokens use their published list even if the index did not load (KOIN is never read live)', async () => {
  const history = [];
  const rpc = async m => { if (m === 'account_history.get_account_history') history.push(m); return {}; };
  const el = await page({
    index: null, koindx: [], rpc,
    lists: { [KOIN]: { token: KOIN, symbol: 'KOIN', decimals: 0, totalSupply: '100', holderCount: 1, heldTotal: '10', complete: true, updated: new Date().toISOString(), holders: [{ a: A, b: '10' }] } },
  });
  assert.match(el('rows').innerHTML, new RegExp(A));
  assert.match(el('donutSub').textContent, /^1 holders keep 10 KOIN/);
  // and with no published list at all, KOIN waits for the job instead of a live read of its millions of entries
  const el2 = await page({ index: null, koindx: [], rpc, lists: {}, until: el => /can't be loaded right now/.test(el('stat').textContent) });
  assert.match(el2('stat').textContent, /can't be loaded right now/);
  assert.deepStrictEqual(history, [], 'no history reads for KOIN');
});

test('the data job stays inside its time limit: kind checks are one short try each and stop past the budget', () => {
  const job = src('scripts/token-holders.mjs');
  assert.match(job, /const KIND_STOP = started \+ BUDGET_MS \+ 6 \* 60e3;/);
  assert.match(job, /i < top\.length && Date\.now\(\) < KIND_STOP/);
  assert.match(job, /signal: AbortSignal\.timeout\(10000\)/);
  assert.match(job, /signal: AbortSignal\.timeout\(30000\), body: JSON\.stringify\(\{ jsonrpc: '2\.0', id: 1, method, params \}\)/);
});

test("a published list the job couldn't finish checking gets its remaining big holders checked in the browser", async () => {
  const X = '1GpeFzz9rGcEp9y8S9wo8nWoCimu91F8BW', asked = [];
  const el = await page({
    index: [{ token: KOIN, symbol: 'KOIN', complete: true }], koindx: [],
    lists: { [KOIN]: { token: KOIN, symbol: 'KOIN', decimals: 0, totalSupply: '100', holderCount: 2, heldTotal: '30', kindsChecked: 1, complete: true, updated: new Date().toISOString(), holders: [{ a: A, b: '20' }, { a: X, b: '10' }] } },
    rpc: async (m, p) => { asked.push(p.contract_id); return meta(['authorize', 'stake']); },
    until: el => /Contract</.test(el('rows').innerHTML),
  });
  assert.deepStrictEqual(asked, [X], 'only the holder the job did not check');
  assert.match(el('rows').innerHTML, /tag shared">Contract</);
  assert.match(el('donutSub').textContent, /^1 holders keep 20 KOIN/);
});
