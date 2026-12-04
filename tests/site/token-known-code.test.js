// Unlisted tokens that run exactly UP's token code (js/token-safety.js KNOWN_CODE) may be a middle step of a route
// (Carl 2026-12-04: "Yes, site routing only"). Their code is read again right before every transaction.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const S = require('../../js/token-safety.js');
const ROOT = path.join(__dirname, '..', '..');
const src = f => fs.readFileSync(path.join(ROOT, f), 'utf8');
const UPCODE = '0x1220ad3776a10baeca82b244292daef4217fc09071e1faa920838f1d979c9ea223dc';
const OTHER = '0x1220' + 'ab'.repeat(32);

test('known code: exact hash only, with or without the 0x / 1220 prefix', () => {
  assert.strictEqual(S.knownCode(UPCODE), true);
  assert.strictEqual(S.knownCode(UPCODE.slice(6)), true);
  assert.strictEqual(S.knownCode(OTHER), false);
  assert.strictEqual(S.knownCode(UPCODE.slice(0, -2)), false, 'a cut hash never matches');
  assert.strictEqual(S.knownCode(UPCODE.toUpperCase()), true, 'upper case (0X…) is the same hash');
  assert.strictEqual(S.knownCode('0x1221' + UPCODE.slice(6)), false, 'another multihash prefix never matches');
  assert.strictEqual(S.knownCode(''), false); assert.strictEqual(S.knownCode(undefined), false);
  assert.ok(Object.isFrozen(S.KNOWN_CODE));
});

test('the card says when a pay/get token runs the known code', () => {
  const c = S.card({ sym: 'RLE', id: '1rle', listed: false, sameCode: true }, [{ usd: 2800 }]);
  assert.ok(c.lines.some(l => !l.bad && /same token code as UP/.test(l.text)));
  assert.ok(!S.card({ sym: 'X', id: '1x', listed: false }, []).lines.some(l => /same token code/.test(l.text)));
});

function engine(hashes) {
  const ctx = { AFP_TEST: true, console, setTimeout: () => 0, clearTimeout() {}, URLSearchParams, localStorage: { getItem: () => null, setItem() {} },
    document: { getElementById: () => null, addEventListener() {} }, fetch: async () => { throw new Error('offline'); } };
  ctx.window = ctx; ctx.globalThis = ctx;
  vm.createContext(ctx);
  vm.runInContext(src('js/loopcore.js'), ctx);
  vm.runInContext(src('js/token-safety.js'), ctx);
  ctx.OFFICIAL_TOKENS = { koinos: [{ sym: 'KOIN', id: 'KOIN' }], isOfficial: (n, id) => id === 'KOIN' };
  const reads = [];
  ctx.AFP = { T: {}, pools: [], KDX_RAW: [], KDX_DONE: true, addAbi() {}, wallet: 'ME', slipBps: () => 50n, PERIPHERY: 'PERI', periphery: { id: 'PERI' },
    op: async (c, name) => ({ name }),
    provider: { invokeGetContractMetadata: async id => { reads.push(id); if (hashes[id] instanceof Error) throw hashes[id]; return { value: { hash: hashes[id] } }; } } };
  ctx.Contract = function (o) { this.id = o.id; }; ctx.TOKEN_ABI = {};
  vm.runInContext(src('js/swap.js'), ctx);
  const T = ctx.AFPSwapTest;
  T.addTok({ id: 'KOIN', sym: 'KOIN', dec: 8, listed: true });
  T.addTok({ id: 'USDC', sym: 'USDC2', dec: 8, listed: true });
  T.addTok({ id: '1rle', sym: 'RLE', dec: 8, listed: false });
  T.addTok({ id: '1odd', sym: 'ODD', dec: 8, listed: false });
  T.addTok({ id: '1fake', sym: 'K0IN', dec: 8, listed: false });
  const pool = (id, a, b) => ({ venue: 'koindx', id, t: [a, b], r: [10n ** 12n, 10n ** 12n], fee: 25, usd: 5000 });
  T.setPools([pool('a', 'KOIN', '1rle'), pool('b', '1rle', 'USDC'), pool('c', 'KOIN', '1odd'), pool('d', '1odd', 'USDC'), pool('e', 'KOIN', '1fake'), pool('f', '1fake', 'USDC')]);
  return { ctx, T, reads, pool };
}

test('only an unlisted token with the known code opens a middle step, after its code is read', async () => {
  const { T, reads } = engine({ '1rle': UPCODE, '1odd': OTHER, '1fake': UPCODE });
  assert.strictEqual(T.paths('KOIN', 'USDC', 3, false, true).length, 0, 'before the check: no unlisted middle');
  await T.checkCodes();
  assert.strictEqual(T.paths('KOIN', 'USDC').length, 0, 'Rebalance and dust (no code flag): listed middles only, still');
  const mids = T.paths('KOIN', 'USDC', 3, false, true).map(r => r.hops[0].to);
  assert.strictEqual(JSON.stringify(mids), '["1rle"]', 'RLE (known code) yes; other code no; a copycat never, even with the known code');
  assert.ok(!reads.includes('1fake'), 'a blocked token is not even looked up');
  assert.ok(!reads.includes('KOIN') && !reads.includes('USDC'), 'listed tokens are not looked up');
  await T.checkCodes();
  assert.strictEqual(reads.filter(id => id === '1rle').length, 1, 'read once per visit');
});

test('a failed read keeps the token out and is tried again later', async () => {
  const h = { '1rle': new Error('node down'), '1odd': OTHER };
  const { T } = engine(h);
  await T.checkCodes();
  assert.strictEqual(T.paths('KOIN', 'USDC', 3, false, true).length, 0);
  h['1rle'] = UPCODE; await T.checkCodes();
  assert.strictEqual(T.paths('KOIN', 'USDC', 3, false, true).length, 1);
});

test('the code is read again right before the transaction is built; a change stops it', async () => {
  const h = { '1rle': UPCODE, '1odd': OTHER };
  const { ctx, T, reads, pool } = engine(h);
  await T.checkCodes();
  const r = { parts: [{ amt: 1000n, out: 1n, route: { hops: [{ pool: pool('a', 'KOIN', '1rle'), from: 'KOIN', to: '1rle' }, { pool: pool('b', '1rle', 'USDC'), from: '1rle', to: 'USDC' }] } }], out: 1n };
  const before = reads.length;
  const x = await ctx.AFPSwapEngine.legOps(r, null);
  assert.ok(x.ops.length > 0); assert.strictEqual(reads.length, before + 1, 'read again at send');
  h['1rle'] = OTHER;
  await assert.rejects(ctx.AFPSwapEngine.legOps(r, null), /no longer running the token code we checked.*Nothing was sent/);
  assert.strictEqual(T.codeOk('1rle'), false, 'and it drops out of routing');
  await assert.rejects(ctx.AFPSwapEngine.batchOps([{ r, base: null }]), /no longer running the token code/, 'rebalance/dust builder too');
  h['1rle'] = new Error('node down');
  await assert.rejects(ctx.AFPSwapEngine.legOps(r, null), /could not be read/, 'an unreadable code also stops it');
  // a route whose only unlisted token is the one you pay or get is not re-read (the safety card covers that case)
  const r2 = { parts: [{ amt: 1000n, out: 1n, route: { hops: [{ pool: pool('c', 'KOIN', '1odd'), from: 'KOIN', to: '1odd' }] } }], out: 1n };
  const n = reads.length; await ctx.AFPSwapEngine.legOps(r2, null); assert.strictEqual(reads.length, n);
});

test('the swap box asks for known-code middles; Rebalance and dust do not', () => {
  const s = src('js/swap.js');
  assert.strictEqual((s.match(/quoteWithFee\(FROM, TO, [^)]*code: true/g) || []).length, 4, 'every swap-box quote (estimate, live, solve, send)');
  const plan = s.slice(s.indexOf('async function planLegs'), s.indexOf('window.AFPSwapEngine = {'));
  assert.ok(!/code:\s*true/.test(plan), 'planLegs (Rebalance, dust) never sets it');
});
