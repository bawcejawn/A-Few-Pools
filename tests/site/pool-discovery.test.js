// AB-032: the pools page finds owner pools through js/pool-discovery.js (newest history first), decoded with the
// pool ABI, not a hand-made reader. The finder's behaviour is tested in bot/test/site-discovery.test.js (it needs
// koilib, which the site tests don't install).
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const ROOT = path.join(__dirname, '..', '..');

test('pools.js uses the shared finder (no hand-made protobuf reader) and index.html loads it first', () => {
  const pools = fs.readFileSync(path.join(ROOT, 'js', 'pools.js'), 'utf8');
  const index = fs.readFileSync(path.join(ROOT, 'index.html'), 'utf8');
  assert.ok(!/decodeCreated/.test(pools));
  assert.match(pools, /AFPDiscover\.discover\(/);
  assert.match(pools, /decode: e => pool\.decodeEvent\(e\)/);
  const i = index.indexOf('js/pool-discovery.js?v='), j = index.indexOf('js/pools.js?v=');
  assert.ok(i > 0 && j > i);
});

test('the bot and the website use the very same pool finder (two copies kept identical)', () => {
  const site = fs.readFileSync(path.join(ROOT, 'js', 'pool-discovery.js'), 'utf8');
  const bot = fs.readFileSync(path.join(ROOT, 'bot', 'src', 'pool-discovery.js'), 'utf8');
  assert.strictEqual(bot, site, 'copy js/pool-discovery.js to bot/src/pool-discovery.js (the bot update copies only the bot folder)');
});

test('AB-075: pools come back oldest first, so a later pool copying a symbol never takes the plain name', async () => {
  const { discover } = require(path.join(ROOT, 'js', 'pool-discovery.js'));
  const OWNER = '1AWBxG97KSXZmeYKRTX8LnCRY9g3R8wjSU', C = '1PoolContractXXXXXXXXXXXXXXXXXXXXX';
  const KOIN = '19GYjDBVXU7keLbYvMLazsGQn3GTWHjHkK', REAL = '1Q9o3uTa6L9XMFeUM5yfZyYuyGxn1ai2gx', FAKE = '1NHcY1gpZAA7JL4mUsk8tVAhwCHAFQaiKB';
  const ev = (a, b) => ({ source: C, name: 'pool.pool_created_event', data: JSON.stringify({ token_a: a, token_b: b }) });
  const all = [{ seq_num: '1', trx: { receipt: { events: [ev(KOIN, REAL)] } } }, { seq_num: '2', trx: { receipt: { events: [ev(KOIN, FAKE)] } } }];
  const call = async (m, p) => {
    if (p.ascending) return { values: all.filter(v => Number(v.seq_num) >= Number(p.seq_num || 0)) };
    const desc = all.slice().reverse();
    return { values: p.seq_num != null ? desc.filter(v => Number(v.seq_num) <= Number(p.seq_num)) : desc };
  };
  const decode = async e => ({ args: JSON.parse(e.data) });
  const state = {};
  const pairs = await discover({ call, decode, owner: OWNER, contract: C, state });
  assert.deepStrictEqual(pairs, [[KOIN, REAL], [KOIN, FAKE]], 'the pool created first comes first');
  assert.deepStrictEqual(state.at, { [`${KOIN}/${REAL}`]: 1, [`${KOIN}/${FAKE}`]: 2 });
  // a saved state in the wrong order (from before this fix, plus its positions) is put right on the next visit
  const again = await discover({ call, decode, owner: OWNER, contract: C, state: { owner: OWNER, seq: 3, pairs: [[KOIN, FAKE], [KOIN, REAL]], at: { [`${KOIN}/${FAKE}`]: 2, [`${KOIN}/${REAL}`]: 1 } } });
  assert.deepStrictEqual(again, [[KOIN, REAL], [KOIN, FAKE]]);
  // a state saved before positions were kept (newest first, seq past both pools) is read again from the start
  const old = { owner: OWNER, seq: 3, pairs: [[KOIN, FAKE], [KOIN, REAL]] };
  assert.deepStrictEqual(await discover({ call, decode, owner: OWNER, contract: C, state: old }), [[KOIN, REAL], [KOIN, FAKE]]);
  assert.deepStrictEqual(old.at, { [`${KOIN}/${REAL}`]: 1, [`${KOIN}/${FAKE}`]: 2 });
  // a damaged position is dropped, never trusted
  const bad = {};
  await discover({ call, decode, owner: OWNER, contract: C, state: Object.assign(bad, { owner: OWNER, seq: 0, pairs: [], at: { x: -1, [`${KOIN}/${REAL}`]: 'zero' } }) });
  assert.deepStrictEqual(bad.at, { [`${KOIN}/${REAL}`]: 1, [`${KOIN}/${FAKE}`]: 2 });
});

test('AB-075: the Launch page refuses a copy of a token already launched here; the swap box lists only site tokens', () => {
  const launch = fs.readFileSync(path.join(ROOT, 'js', 'launch.js'), 'utf8');
  assert.match(launch, /const launched = Object\.values\(\(A\(\) && A\(\)\.T\) \|\| \{\}\)\.filter\(k => k && isAddr\(k\.id\) && k\.id !== t\.id && !officialIds\(\)\.includes\(k\.id\)\)/);
  assert.match(launch, /\[\.\.\.official\(\)\.map\(o => \(\{ sym: o\.sym, id: o\.id \}\)\), \.\.\.launched\]/);
  const swap = fs.readFileSync(path.join(ROOT, 'js', 'swap.js'), 'utf8');
  assert.match(swap, /const mine = !site \|\| site\.has\(t\.id\); addTok\(\{ id: t\.id, sym: t\.sym, name: t\.name \|\| t\.sym, dec: t\.dec, listed: mine, decOk: true \}\)/);
  const S = require(path.join(ROOT, 'js', 'token-safety.js'));
  const api = S.blockReason ? S : globalThis.AFPSafety;
  assert.ok(api.blockReason({ sym: 'MOON', id: '1NHcY1gpZAA7JL4mUsk8tVAhwCHAFQaiKB', official: false, listed: false }, [{ sym: 'MOON', id: '1Q9o3uTa6L9XMFeUM5yfZyYuyGxn1ai2gx' }]));
});

test('AB-071: the Pools page launch guard, run: site pairs are free, launch pairs need the Launch page while empty or dust', () => {
  const src = fs.readFileSync(path.join(ROOT, 'js', 'pools.js'), 'utf8');
  const pick = re => { const m = src.match(re); assert.ok(m, 'found ' + re); return m[0]; };
  const code = [pick(/const configTokens = [^\n]+/), pick(/const siteIds = [^\n]+/), pick(/const isLaunchPair = [^\n]+/), pick(/const ownerOpened = [^\n]+/), pick(/const isDust = p => \{[\s\S]*?\n  \};/), pick(/const baseWorth = p => \{[\s\S]*?\n  \};/), pick(/const lockState = p => \{[\s\S]*?\n  \};/), pick(/const notLocked = [^\n]+/), pick(/function launchGuard\(p, first\) \{[\s\S]*?\n  \}/)].join('\n');
  const KOIN = '19GYjDBVXU7keLbYvMLazsGQn3GTWHjHkK', VUSDT = '12VoHz41a4HtfiyhTWbg9RXqGMRbYk6pXh', MOON = '1Q9o3uTa6L9XMFeUM5yfZyYuyGxn1ai2gx', LOCAL = '1LocalTestTokenXXXXXXXXXXXXXXXXXX';
  const OWNER = '1AWBxG97KSXZmeYKRTX8LnCRY9g3R8wjSU';
  const make = (who, override, LOCKS = null) => {
    const window = { OFFICIAL_TOKENS: { koinos: [{ id: KOIN }] }, POOLS_CONFIG: { tokens: [{ id: KOIN }, { id: VUSDT }] }, POOLS_CONFIG_OVERRIDE: override, AFPLaunch: require(path.join(ROOT, 'js', 'launch-rules.js')) };
    const T = { KOIN: { id: KOIN, dec: 8 }, vUSDT: { id: VUSDT, dec: 8 }, MOON: { id: MOON, dec: 0 }, LOC: { id: LOCAL, dec: 8 } };
    return new Function('window', 'T', 'W', 'OWNER', 'CHAIN_KOIN', 'LOCKS', `${code}\nreturn launchGuard;`)(window, T, { address: who }, OWNER, { KOIN: 1 }, LOCKS);
  };
  const g = make('1Someone');
  const pool = (B, ra, rb, total) => ({ A: 'KOIN', B, ra: BigInt(ra), rb: BigInt(rb), total: BigInt(total) });
  assert.doesNotThrow(() => g(pool('vUSDT', 0, 0, 0), true), 'a site pair: anyone seeds it');
  assert.throws(() => g(pool('MOON', 0, 0, 0), true), /launch pool/);
  assert.throws(() => g(pool('MOON', 1001, 1001, 1001), false), /launch pool/, 'dust put in from outside: still closed');
  // AB-117: 10,000 KOIN of liquidity is open only with the required lock (here: lifetime) on its shares
  assert.throws(() => g(pool('MOON', 1000000000000, 1000, 10000000), false), /not locked/, 'seeded without the lock: closed');
  const locked = make('1Someone', undefined, [{ token_a: KOIN, token_b: MOON, shares: '9999000', start_ms: '1', unlock_ms: '0', lifetime: true }]);
  assert.doesNotThrow(() => locked(pool('MOON', 1000000000000, 1000, 10000000), false), 'a real launch with a 0-decimal token, its first shares (all but the 1,000 the pool keeps) locked for good, is open');
  assert.throws(() => g(pool('MOON', 1000000000000, 1000, 10000000), false), /not locked/, 'a big pool needs the launch lock too');
  assert.throws(() => g({ ...pool('MOON', 1000000000000, 1000, 10000000), own: 9000000n }, false), /not locked/, 'shares sent to the owner prove nothing');
  assert.doesNotThrow(() => make(OWNER)(pool('MOON', 0, 0, 0), true), 'the owner may seed any pool');
  // the page test's config override counts as the site's own tokens
  assert.throws(() => g(pool('LOC', 0, 0, 0), true), /launch pool/);
  assert.doesNotThrow(() => make('1Someone', { tokens: [{ id: KOIN }, { id: LOCAL }] })(pool('LOC', 0, 0, 0), true));
});
