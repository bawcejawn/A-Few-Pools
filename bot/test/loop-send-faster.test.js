// 2026-12-30 speed: the time from seeing a block to sending went mostly to the bot's own computing (measured on
// recorded node answers: ~400 ms a pass, almost all CPU). Two parts are cut without changing any result:
// 1. a loop's best size is worked out again only when its pools' reserves (or the amount it may use) changed;
//    a loop whose pools did not move gets the answer it got before, which is the same answer
// 2. each pool's and token's contract reader is built once and kept, not rebuilt for every read
// Each test fails on the code before the change.
const test = require('node:test');
const assert = require('node:assert');

// count contract readers built: koilib's Contract is wrapped before chain.js loads it (each test file has its own process)
// (koilib's index hands out lib/Contract's export through a getter, so that export is the one wrapped)
const lib = require(require('path').join(require('path').dirname(require.resolve('koilib')), 'Contract.js'));
const RealContract = lib.Contract;
let built = 0;
lib.Contract = class extends RealContract { constructor(...a) { super(...a); built++; } };
assert.ok(require('koilib').Contract !== RealContract, 'the wrap reaches koilib.Contract');
const { Bot } = require('../src/bot');
const { makeChain, LoopCore } = require('../src/chain');

const E8 = 100000000n;
const KOIN = '19GYjDBVXU7keLbYvMLazsGQn3GTWHjHkK';
const UP = '17t977jJZ7DYKPQsjqtStbpvmde1DditXW';
const VUSDT = '12VoHz41a4HtfiyhTWbg9RXqGMRbYk6pXh';
const OWN = 'own:17JXKTCKbhAemkUnU7414frEXBj2X6DebR:' + KOIN + ':' + UP;

// a small random generator with a fixed seed, so every run checks the same loops
function rng(seed) { let s = seed >>> 0; return () => { s = (s * 1664525 + 1013904223) >>> 0; return s / 4294967296; }; }
const big = (r, lo, hi) => BigInt(Math.floor(lo + r() * (hi - lo)));
function randomHops(r) {
  const n = 2 + Math.floor(r() * 3);
  const pools = ['1PoolA', '1PoolB', '1PoolC', OWN];
  const toks = [KOIN, UP, VUSDT];
  const hops = [];
  let from = KOIN;
  for (let i = 0; i < n; i++) {
    const to = i === n - 1 ? KOIN : toks.filter(t => t !== from)[Math.floor(r() * 2)];
    // a pool is one token pair, and the same pool may come twice (a loop back through it)
    const name = pools[Math.floor(r() * pools.length)], own = name === OWN;
    const pool = name + ':' + [from, to].sort().join('/');
    const rin = big(r, 1e9, 5e13), rout = rin * big(r, 95, 108) / 100n;
    const h = { rin, rout, fwd: r() < 0.5, pool, venue: own ? 'own' : 'koindx', feeBps: own ? 100 : undefined, from, to };
    if (own && r() < 0.5) h.ownerShareBps = 2000;
    hops.push(h);
    from = to;
  }
  return hops;
}

test('a best size worked out before is the same answer as working it out again', () => {
  assert.equal(typeof Bot.bestSize, 'function', 'Bot.bestSize keeps answers for loops whose pools did not move');
  const r = rng(42);
  for (let i = 0; i < 300; i++) {
    const hops = randomHops(r);
    const cap = r() < 0.3 ? hops[0].rin : big(r, 1, 1e12);
    const want = LoopCore.bestSize(hops, cap);
    const a = Bot.bestSize(hops, cap), b = Bot.bestSize(hops.map(h => ({ ...h })), cap);
    assert.deepStrictEqual(a, want, `loop ${i}: first answer`);
    assert.deepStrictEqual(b, want, `loop ${i}: kept answer`);
  }
});

test('a pool that moved, a new fee setting or another amount gets a new answer', () => {
  const hops = [
    { rin: 1000n * E8, rout: 1100n * E8, pool: '1PoolA', venue: 'koindx', from: KOIN, to: UP },
    { rin: 1000n * E8, rout: 1000n * E8, pool: OWN, venue: 'own', feeBps: 100, ownerShareBps: 0, from: UP, to: KOIN },
  ];
  const cap = 500n * E8;
  const base = Bot.bestSize(hops, cap);
  assert.deepStrictEqual(base, LoopCore.bestSize(hops, cap));
  const change = [
    hs => { hs[0].rin += 1n; },
    hs => { hs[0].rout -= 1n; },
    hs => { hs[1].rin += 7n; },
    hs => { hs[1].feeBps = 30; },
    hs => { hs[1].ownerShareBps = 5000; },
    hs => { delete hs[1].ownerShareBps; },
    hs => { hs[1].venue = 'koindx'; },
    hs => { hs[0].pool = '1PoolB'; },
    hs => { hs[1].pool = '1PoolA'; }, // the loop now comes back through the pool it started in
    hs => { hs[0].to = VUSDT; hs[1].from = VUSDT; },
  ];
  for (const [i, f] of change.entries()) {
    const hs = hops.map(h => ({ ...h })); f(hs);
    assert.deepStrictEqual(Bot.bestSize(hs, cap), LoopCore.bestSize(hs, cap), `change ${i}`);
  }
  assert.deepStrictEqual(Bot.bestSize(hops, cap + 1n), LoopCore.bestSize(hops, cap + 1n), 'another amount');
  // a loop back through the same own pool: here the owner share and the direction change the answer, so the kept
  // answer must tell them apart
  const back = (share, other) => [
    { rin: 1000n * E8, rout: 1000n * E8, pool: OWN, venue: 'own', feeBps: 100, ownerShareBps: share, from: KOIN, to: UP },
    { rin: 1000n * E8, rout: 1300n * E8, pool: '1PoolB', venue: 'koindx', from: UP, to: VUSDT },
    { rin: 1000n * E8, rout: 1300n * E8, pool: '1PoolC', venue: 'koindx', from: VUSDT, to: UP },
    { rin: 1000n * E8, rout: 1000n * E8, pool: other ? '1PoolD' : OWN, venue: 'own', feeBps: 100, ownerShareBps: share, from: UP, to: KOIN },
  ];
  const variants = [back(0, false), back(5000, false), back(undefined, false), back(0, true)];
  const answers = variants.map(hs => LoopCore.bestSize(hs, cap));
  assert.equal(new Set(answers.map(a => `${a.amountIn}:${a.profit}`)).size, 4, 'the owner share and direction change the answer here');
  for (let k = 0; k < 2; k++) for (const [i, hs] of variants.entries()) assert.deepStrictEqual(Bot.bestSize(hs, cap), answers[i], `variant ${i}, round ${k}`);
  assert.deepStrictEqual(Bot.bestSize(hops, cap), base, 'and the first one again');
});

test('a kept answer is worked out once, and changing what was handed out does not change it', () => {
  const hops = [
    { rin: 3000n * E8, rout: 3300n * E8, pool: '1PoolQ', venue: 'koindx', from: KOIN, to: UP },
    { rin: 3000n * E8, rout: 3000n * E8, pool: '1PoolR', venue: 'koindx', from: UP, to: KOIN },
  ];
  const real = LoopCore.bestSize; let calls = 0;
  LoopCore.bestSize = (...a) => { calls++; return real(...a); };
  try {
    const a = Bot.bestSize(hops, 900n * E8);
    const want = { ...a };
    a.amountIn = 1n; a.profit = 999n;
    for (let i = 0; i < 5; i++) assert.deepStrictEqual(Bot.bestSize(hops, 900n * E8), want);
    assert.equal(calls, 1, 'the same loop on the same pools is sized once');
  } finally { LoopCore.bestSize = real; }
});

test('the kept answers stay a bounded size', () => {
  const hops = [{ rin: 1000n, rout: 1100n, pool: '1PoolS', venue: 'koindx', from: KOIN, to: KOIN }];
  for (let i = 0; i < 7000; i++) Bot.bestSize([{ ...hops[0], rin: 1000n + BigInt(i) }], 500n);
  assert.ok(Bot.sizeMemoSize() <= 5000, `kept ${Bot.sizeMemoSize()}`);
  assert.deepStrictEqual(Bot.bestSize(hops, 500n), LoopCore.bestSize(hops, 500n));
});

test('the loop search sizes a loop again only when its pools moved', async () => {
  // loopFind's three sizing calls go through the kept answers
  const src = require('fs').readFileSync(require.resolve('../src/bot'), 'utf8');
  const body = src.slice(src.indexOf('  async loopFind('), src.indexOf('  gapBook()'));
  assert.ok(!/LoopCore\.bestSize\(/.test(body), 'loopFind sizes loops with Bot.bestSize');
  assert.ok((body.match(/Bot\.bestSize\(/g) || []).length >= 3);
});

test('a pool or token contract reader is built once, not for every read', async () => {
  const chain = makeChain(['http://127.0.0.1:9'], []);
  // answer every read without a node: a pool's get_pool and a token's balanceOf
  chain.provider.call = async (method, params) => ({ result: '' });
  const before = built;
  for (let i = 0; i < 5; i++) {
    await chain.reserves(OWN);
    await chain.balance(KOIN, '17sSArs9dkLDbDjt9Vj3vjKz3Uw3o7pvQJ');
  }
  assert.ok(built - before <= 2, `built ${built - before} contract readers for 10 reads`);
  // and a reader is still per contract: two pools, two answers
  const seen = [];
  chain.provider.call = async (method, params) => { seen.push(params.contract_id); return { result: '' }; };
  await chain.reserves(OWN);
  await chain.reserves('own:1N55NkbDiovpuZobzVa7ww6CtaWSjfdM8T:' + KOIN + ':' + UP);
  assert.deepStrictEqual(seen, ['17JXKTCKbhAemkUnU7414frEXBj2X6DebR', '1N55NkbDiovpuZobzVa7ww6CtaWSjfdM8T']);
});

test('a block pass does not work out the unused rough estimate of every watched loop', () => {
  const src = require('fs').readFileSync(require.resolve('../src/bot'), 'utf8');
  const body = src.slice(src.indexOf('  async loopFind('), src.indexOf('  gapBook()'));
  assert.ok(!/LoopCore\.estimate\(/.test(body), 'loopFind no longer calls LoopCore.estimate for every loop');
});

test('our pools are read at once, and listed in the same order', async () => {
  const chain = makeChain(['http://127.0.0.1:9'], []);
  const CONTRACT = '17JXKTCKbhAemkUnU7414frEXBj2X6DebR';
  const VUSDC = '1N8iYrYEJdCVK1rhbqv3qZUzHcpoeKmFnj';
  const pairs = [[KOIN, UP], [KOIN, VUSDT], [VUSDT, VUSDC], [UP, VUSDC]];
  const { Serializer } = require('koilib');
  const POOL_ABI = require('../../contracts/pool/build/pool-abi.json');
  const ser = new Serializer(POOL_ABI.koilib_types);
  let open = 0, most = 0;
  const answer = async (a, b, i) => (await ser.serialize({ exists: true, token_a: a, token_b: b, reserve_a: String((i + 1) * 1000), reserve_b: String((i + 1) * 2000), fee_bps: 100 }, 'pool.pool_object')).toString('base64url');
  chain.provider.call = async (method, params) => {
    open++; most = Math.max(most, open);
    // the first pool answers last
    const i = pairs.findIndex(([a, b]) => params.args && Buffer.from(params.args, 'base64url').includes(Buffer.from(require('koilib').utils.decodeBase58(b))) && Buffer.from(params.args, 'base64url').includes(Buffer.from(require('koilib').utils.decodeBase58(a))));
    await new Promise(r => setTimeout(r, 40 - i * 10));
    open--;
    return { result: await answer(pairs[i][0], pairs[i][1], i) };
  };
  const t = Date.now();
  const got = await chain.ownPools(CONTRACT, pairs);
  assert.ok(most >= pairs.length, `reads open at once: ${most}`);
  assert.deepStrictEqual(got.map(p => p.id), pairs.map(([a, b]) => `own:${CONTRACT}:${a}:${b}`));
  assert.deepStrictEqual(got.map(p => p.r0), [1000, 2000, 3000, 4000].map(v => v / 1e8));
  assert.ok(Date.now() - t < 100, 'four reads took about as long as one');
  // a pool read that fails still fails the whole call, as before
  chain.provider.call = async (method, params) => { throw new Error('the pool contract refused the read'); };
  await assert.rejects(chain.ownPools(CONTRACT, pairs), /refused/);
});

test('a contract reader stays with its own node set', async () => {
  const asked = [];
  const { Provider } = require('koilib');
  const call = Provider.prototype.call;
  Provider.prototype.call = async function (method, params) { asked.push(this.rpcNodes.join(',')); return { result: '' }; };
  const chain = makeChain(['http://127.0.0.1:9', 'http://127.0.0.1:10'], []);
  try {
    await chain.reserves(OWN); await chain.primaryPool(OWN); await chain.reserves(OWN); await chain.primaryPool(OWN);
  } finally { Provider.prototype.call = call; }
  // reserves() goes through every node, primaryPool() through the first node only, every time
  assert.deepStrictEqual(asked, ['http://127.0.0.1:9,http://127.0.0.1:10', 'http://127.0.0.1:9', 'http://127.0.0.1:9,http://127.0.0.1:10', 'http://127.0.0.1:9']);
});
