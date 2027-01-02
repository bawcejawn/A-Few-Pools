// AB-201: pinned code is not enough. All three permission flags must be on, a contract reached through another own contract
// is checked too, and each role is bound to its reviewed address. AB-218: owner uploads read the live code as well.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const vm = require('node:vm');
require('../../js/code-pin.js');
const P = globalThis.AFPCodePin;
const root = path.join(__dirname, '..', '..');
const read = f => fs.readFileSync(path.join(root, f), 'utf8');
const ON = { authorizes_call_contract: true, authorizes_transaction_application: true, authorizes_upload_contract: true };
const call = id => ({ call_contract: { contract_id: id, entry_point: 1, args: '' } });
const upload = id => ({ upload_contract: { contract_id: id, bytecode: 'AA' } });
const cfg = { contract: '1Pool', baskets: '1Bask', votes: '1Vote', shareLock: '1Lock', tokens: [] };
const node = meta => ({ calls: [], async invokeGetContractMetadata(id) { this.calls.push(id); return meta[id] ? { value: meta[id] } : {}; } });
const POOL = '17JXKTCKbhAemkUnU7414frEXBj2X6DebR', OTHER = '1NsQbH5AhQXgtSNg1ejpFqTi2hmCWz1eQS';
const V4 = P.PINS.contract[0], V5 = P.PINS.contract[1], LOCK = P.PINS.shareLock[0];
const siteConfig = () => { const c = { window: {} }; vm.runInNewContext(read('js/pools-config.js'), c); return c.window.POOLS_CONFIG; };

test('AB-201: pinned code with any permission flag off (or not told) stops the send', async () => {
  assert.strictEqual(await P.check(node({ '1Pool': { ...ON, hash: V5 } }), [call('1Pool')], cfg), true);
  for (const f of Object.keys(ON)) {
    await assert.rejects(P.check(node({ '1Pool': { ...ON, hash: V5, [f]: false } }), [call('1Pool')], cfg), /permission flag off/, f);
    const m = { ...ON, hash: P.PINS.baskets[0] }; delete m[f];
    await assert.rejects(P.check(node({ '1Bask': m }), [call('1Bask')], cfg), /permission flag off/, 'missing ' + f);
  }
});
test('AB-201: a Share lock call also checks the pool that the Share lock calls', async () => {
  const good = { '1Lock': { ...ON, hash: LOCK }, '1Pool': { ...ON, hash: V5 } };
  const n = node(good);
  assert.strictEqual(await P.check(n, [call('1Lock')], cfg), true, 'legitimate use');
  assert.deepStrictEqual(n.calls.sort(), ['1Lock', '1Pool']);
  await assert.rejects(P.check(node({ ...good, '1Pool': { ...ON, hash: 'ee'.repeat(32) } }), [call('1Lock')], cfg), /contract code changed/i);
  await assert.rejects(P.check(node({ ...good, '1Pool': { ...ON, hash: V5, authorizes_call_contract: false } }), [call('1Lock')], cfg), /permission flag off/);
  await assert.rejects(P.check(node(good), [call('1Lock')], { shareLock: '1Lock' }), /does not know the pool/);
});
test('AB-201: every own contract that a pinned contract calls is listed in js/code-pin.js', () => {
  // only the Share lock calls another own contract; the others call token contracts only. (The pool's `a` is the address
  // the owner names in set_share_lock, asked once for its settings. The site names only the reviewed Share lock, after this same check: pool-v5-share-lock.test.js.)
  for (const c of ['pool', 'baskets', 'votes', 'offers', 'sharelock']) {
    const src = fs.readdirSync(path.join(root, 'contracts', c, 'assembly')).filter(f => f.endsWith('.ts')).map(f => read(`contracts/${c}/assembly/${f}`)).join('\n').replace(/\/\/.*$/gm, '');
    const targets = [...new Set([...src.matchAll(/System\.call(?:Contract)?\(\s*([\w.!]+)/g)].map(m => m[1]))].sort();
    if (c === 'pool') assert.deepStrictEqual([...read('js/pools.js').matchAll(/set_share_lock', \{ value: ([^}]*?) \}/g)].map(m => m[1]).sort(), ["''", 'a'], 'the site only switches the Share lock off, or names the reviewed one');
    assert.deepStrictEqual(targets, { pool: ['a', 'token'], baskets: ['token'], votes: ['r.token!'], offers: ['s.fee_token!'], sharelock: ['pool'] }[c], c);
  }
});
test('AB-201: pinned code at an address nobody reviewed stops the send; the reviewed address passes', async () => {
  const n = id => node({ [id]: { ...ON, hash: V5 } });
  await assert.rejects(P.check(n(OTHER), [call(OTHER)], { contract: OTHER }), /not the address A Few Pools has checked/);
  assert.strictEqual(await P.check(n(POOL), [call(POOL)], { contract: POOL }), true);
  // the real pool stays an own contract even when the config points elsewhere or did not load
  await assert.rejects(P.check(node({ [POOL]: { ...ON, hash: 'ee'.repeat(32) } }), [call(POOL)], { contract: OTHER }), /contract code changed/i);
  await assert.rejects(P.check(node({ [POOL]: { ...ON, hash: 'ee'.repeat(32) } }), [call(POOL)], {}), /contract code changed/i);
  // no Share lock v2 is uploaded yet: its pinned code at any address is still refused
  await assert.rejects(P.check(node({ [OTHER]: { ...ON, hash: LOCK }, [POOL]: { ...ON, hash: V5 } }), [call(OTHER)], { contract: POOL, shareLock: OTHER }), /not the address/);
});
test('AB-201: the shipped config names the reviewed addresses and the owner wallet', () => {
  const c = siteConfig();
  assert.strictEqual(c.contract, POOL);
  assert.strictEqual(c.baskets, '175Wqv9SybhhC4j27wRYqFGRHmQ3k153Ch');
  assert.strictEqual(c.votes, '13MaPxYJYkmbjthL9X9JCmXfjS5Gi1yr24');
  assert.strictEqual(c.owner, '1AWBxG97KSXZmeYKRTX8LnCRY9g3R8wjSU');
  for (const role of ['contract', 'baskets', 'votes']) assert.deepStrictEqual([...P.ADDRESSES[role]], [c[role]], role);
  // the retired Share lock v1 stays in the config for reading old locks only: it is never a reviewed send address
  assert.ok(!P.ADDRESSES.shareLock.includes('14iGTHgHY9eoHBbwzABs64yuBw1aAAJD4U'));
  for (const a of P.configured(c, 'escrowUpgradeable')) assert.ok(P.ADDRESSES.escrowUpgradeable.includes(a), a);
});
test('AB-262 groundwork: the upgradeable escrow is read from its list shape and refused until pinned', async () => {
  const c = { contract: '1Pool', escrowUpgradeable: { mainnet: [{ address: '1EscA', owner: 'x', feeTo: 'y' }, { address: ' 1EscB ' }], test: [{ address: '1EscT' }] } };
  assert.deepStrictEqual(P.called([call('1EscA'), call('1EscB'), call('1EscT')], c).sort(), ['1EscA', '1EscB']);
  await assert.rejects(P.check(node({ '1EscA': { ...ON, hash: 'ab'.repeat(32) } }), [call('1EscA')], c), /contract code changed/i);
  const pins = { ...P.PINS, escrowUpgradeable: ['ab'.repeat(32)] };
  assert.strictEqual(await P.check(node({ '1EscA': { ...ON, hash: 'ab'.repeat(32) } }), [call('1EscA')], c, pins), true);
});

// ---- AB-218 ----
test('AB-218: signCheckSend sends nothing when the code check did not load', async () => {
  require('../../js/signed-check.js');
  const prev = [globalThis.AFPCodePin, globalThis.Transaction];
  globalThis.Transaction = { prepareTransaction: async t => ({ id: 'x', header: { ...t.header, operation_merkle_root: 'm' }, operations: t.operations }) };
  try {
    const tx = { header: { chain_id: 'c', nonce: 'n', payer: '1P', rc_limit: '10' }, operations: [call('1Tok')] };
    const signer = { signTransaction: async t => ({ ...t, id: 'x', header: { ...t.header, operation_merkle_root: 'm' }, signatures: ['sig'] }) };
    let sent = 0;
    const provider = { sendTransaction: async () => { sent++; return { receipt: {} }; } };
    const go = () => globalThis.AFPSignedCheck.signCheckSend({ signer, provider, tx, rcAvailable: '10' });
    delete globalThis.AFPCodePin;
    await assert.rejects(go(), /code check did not load/);
    assert.strictEqual(sent, 0);
    globalThis.AFPCodePin = prev[0];
    await go();
    assert.strictEqual(sent, 1, 'with the check loaded, a send to another contract goes through');
  } finally { [globalThis.AFPCodePin, globalThis.Transaction] = prev; }
});

// the real functions out of js/pools.js, run with stand-ins for the wallet, the node and the page
const js = read('js/pools.js');
const between = (from, to) => { const a = js.indexOf(from), b = js.indexOf(to, a); assert.ok(a > 0 && b > a, from); return js.slice(a, b); };
const PINNED = js.match(/const POOL_WASM_SHA256 = '([0-9a-f]{64})'/)[1];
/** code: the fingerprint(s) the node answers, one per read (the last one repeats). Returns { sent, signed, error }. */
async function ownerSend(which, code, { what = 'upgrade', flags = ON } = {}) {
  const out = { sent: 0, signed: 0, reads: 0, error: '' };
  const codes = [].concat(code);
  const OWNER = '1Own';
  const target = which === 'prepared' ? POOL : OTHER;
  const tx = { id: 't', header: {}, operations: [upload(target)], signatures: ['s'] };
  const provider = {
    invokeGetContractMetadata: async () => { const c = codes[Math.min(out.reads++, codes.length - 1)]; if (c instanceof Error) throw c; return c === 'NOHASH' ? { value: { ...flags } } : c ? { value: { ...flags, hash: '0x1220' + c } } : {}; },
    getNextNonce: async () => 'n', getChainId: async () => 'c', getAccountRc: async () => '100', wait: async () => ({}),
    sendTransaction: async () => { out.sent++; return { receipt: {} }; },
  };
  const okFile = async () => ({ ok: true, errors: [], tx, rows: [], file: { what, contract: target } });
  const window = {
    AFPCodePin: P, POOL_ABI: {}, BASKETS_ABI: {}, VOTES_ABI: {}, OFFICIAL_TOKENS: { koinos: [{ sym: 'vUSDT', id: 'u' }] }, TermsGate: { beforeSend: async () => true },
    AFPPrepared: { checkPrepared: okFile, checkPreparedBaskets: okFile, checkPreparedVotes: okFile, checkSigned: async () => ({ ok: true, direct: true, tx }) },
  };
  const now = Date.now();
  const env = {
    window, provider, OWNER, CONTRACT: POOL, CFG: { contract: POOL, feeTo: 'f' }, W: { address: OWNER, busy: false }, pool: { functions: { get_upgrade: async () => ({ result: { announced_at: now - 1, allowed_from: now - 1, allowed_until: now + 1e6 } }) } },
    viaKV: () => false, viaWC: () => false, viaPS: () => false, review: async () => true, renderAll() {}, toast() {}, logAct() {}, refresh: async () => {}, plainAbis: {}, rebuildId: 0, rebuildTx: 0, OFFERS_WASM_SHA256: '', VOTES_WASM_SHA256: '', SHARELOCK_WASM_SHA256: '',
    kondor: { getSigner: () => ({ signTransaction: async t => { out.signed++; return t; } }) },
  };
  const src = between("  const POOL_UPGRADE_FROM = '", '\n  // Baskets (audit round 3): the same flow').replace(/^/, '')
    + '\n' + between('  const POOL_TARGET = () =>', '  // AB-091:') + between('  const liveCodeSha = async id =>', '  const BASKETS_TARGET')
    + between('  // AB-218: the live code is checked', '  // Roadmap votes contract set-up (one time)') + between('  const FROZEN_SETUP = {', '  function renderFees()');
  const prevCfg = globalThis.POOLS_CONFIG; globalThis.POOLS_CONFIG = env.CFG;
  try {
    const f = new Function(...Object.keys(env), `${src}\nreturn { doSendPrepared, doSendBaskets, doSendVotes };`)(...Object.values(env));
    await (which === 'prepared' ? f.doSendPrepared : which === 'votes' ? f.doSendVotes : f.doSendBaskets)({ size: 10, text: async () => '' });
  } catch (e) { out.error = String(e.message || e); } finally { globalThis.POOLS_CONFIG = prevCfg; }
  return out;
}
test('AB-218: the prepared pool upload is sent only over pool v4 with its flags on, read before signing and before sending', async () => {
  const ok = await ownerSend('prepared', V4);
  assert.deepStrictEqual([ok.error, ok.signed, ok.sent], ['', 1, 1], 'legitimate upgrade');
  const re = await ownerSend('prepared', PINNED, { what: 'reupload' });
  assert.deepStrictEqual([re.error, re.sent], ['', 1], 'legitimate re-upload');
  for (const [name, code, o] of [['changed code', 'ee'.repeat(32)], ['v5 already live', PINNED], ['re-upload over v4', V4, { what: 'reupload' }], ['unreadable', new Error('timeout')], ['a flag off', V4, { flags: { ...ON, authorizes_upload_contract: false } }]]) {
    const r = await ownerSend('prepared', code, o);
    assert.deepStrictEqual([r.signed, r.sent], [0, 0], name);
    assert.ok(r.error, name);
  }
  const late = await ownerSend('prepared', [V4, V4, 'ee'.repeat(32)]);
  assert.deepStrictEqual([late.signed, late.sent], [1, 0], 'code changed while the wallet was open');
  assert.match(late.error, /code changed/i);
  // v5 is pinned too, so only the upgrade's own rule (from v4) can see that it went live meanwhile
  const twice = await ownerSend('prepared', [V4, V4, PINNED]);
  assert.deepStrictEqual([twice.signed, twice.sent], [1, 0], 'v5 went live while the wallet was open');
  assert.match(twice.error, /not pool v4/);
});
test('AB-218: the other one-time set-ups (votes) also check the address again after the wallet popup', async () => {
  const ok = await ownerSend('votes', '');
  assert.deepStrictEqual([ok.error, ok.sent], ['', 1], 'legitimate set-up');
  const late = await ownerSend('votes', ['', 'ee'.repeat(32)]);
  assert.deepStrictEqual([late.signed, late.sent], [1, 0]); assert.match(late.error, /already code/);
});
test('AB-218: an address record without a readable fingerprint is not taken for an empty address', async () => {
  for (const which of ['baskets', 'votes']) {
    const r = await ownerSend(which, 'NOHASH');
    assert.deepStrictEqual([r.signed, r.sent], [0, 0], which); assert.match(r.error, /Could not read/);
  }
});
test('AB-201: a config that gives one role another role\'s contract is refused', async () => {
  const c = { contract: P.ADDRESSES.contract[0], baskets: P.ADDRESSES.contract[0] };
  const n = node({ [c.contract]: { ...ON, hash: P.PINS.contract[0] } });
  await assert.rejects(P.check(n, [call(c.contract)], c), /mixes up two of its contracts/);
  assert.strictEqual(await P.check(n, [call(c.contract)], { contract: c.contract }), true);
});
test('AB-218: the Baskets set-up is sent only onto an empty address', async () => {
  const ok = await ownerSend('baskets', '');
  assert.deepStrictEqual([ok.error, ok.sent], ['', 1], 'legitimate set-up');
  const used = await ownerSend('baskets', P.PINS.baskets[0]);
  assert.deepStrictEqual([used.signed, used.sent], [0, 0]); assert.match(used.error, /already code/);
  const unread = await ownerSend('baskets', new Error('timeout'));
  assert.strictEqual(unread.sent, 0); assert.match(unread.error, /Could not read/);
  const late = await ownerSend('baskets', ['', 'ee'.repeat(32)]);
  assert.deepStrictEqual([late.signed, late.sent], [1, 0], 'taken while the wallet was open');
});
