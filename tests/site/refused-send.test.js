// A block can hold a transaction and still have reverted it (out of mana, a limit reached first). Then nothing moved, so
// no page may say "confirmed" or "Done". These tests run the real send code with a node that answers each way.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');

const root = path.join(__dirname, '..', '..');
const read = (f) => fs.readFileSync(path.join(root, f), 'utf8');
globalThis.window = globalThis;
require('../../js/code-pin.js');
require('../../js/signed-check.js');
require('../../js/mana-msg.js');
const C = globalThis.AFPSignedCheck, P = globalThis.AFPCodePin;
const cut = (js, from, to) => { const a = js.indexOf(from), b = js.indexOf(to, a); assert.ok(a > 0 && b > a, from); return js.slice(a, b); };

const ID = '0x1220aa';
/** kind: kept | reverted | missing (the block has no such receipt) | noreceipt (node down after the block) | nowait */
function node(kind, logs = ['transaction reverted: request cancelled, insufficient rc']) {
  const seen = { reads: 0, args: null };
  return {
    seen,
    getAccountRc: async () => '1000000000', getNextNonce: async () => 'n', getChainId: async () => 'c',
    wait: async () => { if (kind === 'nowait') throw new Error('timeout'); return { blockId: '0xbb', blockNumber: 77 }; },
    getHeadInfo: async () => { if (kind === 'noreceipt') throw new Error('Failed to fetch'); return { head_topology: { id: '0xhead' } }; },
    call: async (method, args) => {
      seen.reads++; seen.args = [method, args];
      const mine = { id: ID, ...(kind === 'reverted' ? { reverted: true, logs } : {}) };
      return { block_items: [{ receipt: { transaction_receipts: [{ id: '0xother', reverted: kind === 'kept' }, ...(kind === 'missing' ? [] : [mine])] } }] };
    },
    sendTransaction: async () => ({ receipt: { id: ID }, transaction: { id: ID } }),
  };
}
const FAST = { tries: 2, pauseMs: 1, readMs: 500 };

test('landed: only the block\'s own receipt for this transaction counts as kept', async () => {
  const kept = node('kept');
  assert.deepStrictEqual(await C.landed(kept, ID, FAST), { state: 'kept' });
  assert.strictEqual(kept.seen.args[0], 'block_store.get_blocks_by_height');
  assert.deepStrictEqual([kept.seen.args[1].ancestor_start_height, kept.seen.args[1].return_receipt], [77, true]);
  const bad = await C.landed(node('reverted'), ID, FAST);
  assert.strictEqual(bad.state, 'reverted'); assert.match(bad.logs[0], /insufficient rc/);
  for (const k of ['missing', 'noreceipt', 'nowait']) assert.deepStrictEqual(await C.landed(node(k), ID, FAST), { state: 'unknown' }, k);
  // koilib answers undefined when the wait finds nothing, and a node can hang for good
  assert.deepStrictEqual(await C.landed({ ...node('kept'), wait: async () => undefined }, ID, FAST), { state: 'unknown' });
  assert.deepStrictEqual(await C.landed({ ...node('kept'), call: () => new Promise(() => {}) }, ID, { ...FAST, readMs: 60 }), { state: 'unknown' });
  assert.ok(/within\(waitMs \+ 5000, provider\.wait\(/.test(read('js/signed-check.js')), 'a node that never answers the wait has a time limit too');
});

test('landed: a node one block behind is asked again', async () => {
  const p = node('kept'), answer = p.call; let n = 0;
  p.call = async (...a) => (n++ ? answer(...a) : { block_items: [] });
  assert.deepStrictEqual(await C.landed(p, ID, FAST), { state: 'kept' });
});

// the real send functions, run with stand-ins for the wallet and the page (and a short wait for the receipt)
const quick = { ...C, landed: (p, id) => C.landed(p, id, FAST), signCheckSend: async ({ provider }) => provider.sendTransaction() };
async function poolsSend(kind) {
  const out = { toasts: [], acts: [], error: '', after: 0 };
  const el = { value: 'x' };
  const env = {
    window: { AFPSignedCheck: quick, AFPCodePin: { check: async () => true }, AFPManaMsg: globalThis.AFPManaMsg, TermsGate: { beforeSend: async () => true } },
    AFPSignedCheck: quick, AFPManaMsg: globalThis.AFPManaMsg, AFP: { afterSend() { out.after++; } }, provider: node(kind), W: { address: '1Me', busy: false, mana: 10 },
    upgradeCheckOps: async () => {}, renderAll() {}, refresh: async () => {}, viaKV: () => false, viaWC: () => false, viaPS: () => false, manaLimit: () => 1,
    Transaction: { prepareTransaction: async () => ({}) }, kondor: { getSigner: () => ({}) }, plainAbis: {}, MANA_KEEP: 1, $: () => el,
    toast: (m, k) => out.toasts.push([m, k]), logAct: (a) => out.acts.push(a.status),
  };
  const send = new Function(...Object.keys(env), `${cut(read('js/pools.js'), '  async function send(ops, label, opts', '  function getActs()')}\nreturn send;`)(...Object.values(env));
  try { out.res = await send([{}], 'Add liquidity KOIN/UP'); } catch (e) { out.error = e.message; }
  assert.strictEqual(env.W.busy, false);
  return out;
}
const good = (o) => o.toasts.filter(([m, k]) => k === 'ok' || /: confirmed|^Done/.test(m));

test('pools, swap, Baskets, Votes and owner sends: a reverted transaction is never "confirmed"', async () => {
  const ok = await poolsSend('kept');
  assert.deepStrictEqual([ok.error, ok.res.confirmed, ok.acts.at(-1), good(ok).length], ['', true, 'confirmed', 1]);
  const bad = await poolsSend('reverted');
  assert.deepStrictEqual([good(bad).length, bad.acts.at(-1), bad.after], [0, 'reverted', 0]);
  // the logs say "cancelled" and "insufficient rc": still not reworded into "Nothing was sent" or "Nothing was traded"
  assert.match(bad.error, /failed on chain, so nothing changed/); assert.match(bad.error, /insufficient rc/);
  assert.doesNotMatch(bad.error, /Nothing was sent|You rejected|Nothing was traded/);
});

test('pools, swap, Baskets, Votes and owner sends: an unread result says so', async () => {
  for (const kind of ['missing', 'noreceipt', 'nowait']) {
    const o = await poolsSend(kind);
    assert.deepStrictEqual([o.error, o.res.confirmed, o.acts.at(-1), good(o).length], ['', false, 'sent (not yet confirmed)', 0], kind);
    assert.match(o.toasts.at(-1)[0], /not confirmed yet/);
  }
});

async function vhpSend(kind) {
  const out = { toasts: [], error: '' };
  const env = {
    window: { AFPManaMsg: globalThis.AFPManaMsg, TermsGate: { beforeSend: async () => true } }, AFPSignedCheck: quick, AFPManaMsg: globalThis.AFPManaMsg, provider: node(kind),
    W: { address: '1Me', koin: 5, vhp: 5, lp: 0 }, emit() {}, refreshBalances: async () => {}, Transaction: { prepareTransaction: async () => ({}) }, kondor: { getSigner: () => ({}) }, plainAbis: {}, MANA_BUFFER: 1,
    toast: (m, k) => out.toasts.push([m, k]), logActivity: (e) => { out.status = e.status; },
  };
  const send = new Function(...Object.keys(env), `${cut(read('js/wallet.js'), '  async function send(ops, activity)', '  // ---------- activity log')}\nreturn send;`)(...Object.values(env));
  try { out.res = await send([{}], { kind: 'buy' }); } catch (e) { out.error = e.message; }
  return out;
}

test('VHP page: a reverted buy is an error, an unread one is not "Done"', async () => {
  assert.strictEqual((await vhpSend('kept')).res.status, 'confirmed');
  const bad = await vhpSend('reverted');
  assert.strictEqual(bad.status, 'reverted'); assert.match(bad.error, /failed on chain, so nothing changed/); assert.doesNotMatch(bad.error, /Nothing was sent|Nothing was traded/);
  assert.strictEqual((await vhpSend('noreceipt')).res.status, 'sent (not yet confirmed)');
  // js/buy.js: the "Done" line needs a confirmed result
  const tail = cut(read('js/buy.js'), "    if (res && res.status !== 'confirmed')", '  const MIN_GAIN').replace(/\}\s*$/, '');
  const say = (status) => { const t = []; new Function('res', 'k', tail)({ status, delta: { koin: 0, vhp: 0 } }, { toast: (m) => t.push(m), fmt: String }); return t; };
  assert.match(say('confirmed')[0], /^Done/);
  assert.deepStrictEqual(say('sent (not yet confirmed)').map((m) => /^Done/.test(m)), [false]);
});

// the three one-time owner sends (prepared pool upload, Baskets set-up, Votes set-up)
async function ownerSend(which, kind) {
  const js = read('js/pools.js'), out = { toasts: [], acts: [], error: '' };
  const POOL = P.ADDRESSES.contract[0], OTHER = '1BvsYEMFwWuRy6YrKSGP1HPGngQY3ig134', OWNER = '1Own', v4 = P.PINS.contract[0];
  const flags = { authorizes_call_contract: true, authorizes_transaction_application: true, authorizes_upload_contract: true };
  const target = which === 'prepared' ? POOL : OTHER, tx = { id: ID, header: {}, operations: [{ upload_contract: { contract_id: target, bytecode: '' } }], signatures: ['s'] };
  const okFile = async () => ({ ok: true, errors: [], tx, rows: [], file: { what: 'upgrade', contract: target } });
  const provider = { ...node(kind), invokeGetContractMetadata: async () => (which === 'prepared' ? { value: { ...flags, hash: '0x1220' + v4 } } : {}) };
  const win = { AFPSignedCheck: quick, AFPCodePin: P, POOL_ABI: {}, BASKETS_ABI: {}, VOTES_ABI: {}, OFFICIAL_TOKENS: { koinos: [{ sym: 'vUSDT', id: 'u' }] }, TermsGate: { beforeSend: async () => true },
    AFPPrepared: { checkPrepared: okFile, checkPreparedBaskets: okFile, checkPreparedVotes: okFile, checkSigned: async () => ({ ok: true, direct: true, tx }) } };
  const now = Date.now(), CFG = { contract: POOL, feeTo: 'f' };
  const env = {
    window: win, provider, OWNER, CONTRACT: POOL, CFG, W: { address: OWNER, busy: false }, pool: { functions: { get_upgrade: async () => ({ result: { announced_at: now - 1, allowed_from: now - 1, allowed_until: now + 1e6 } }) } },
    viaKV: () => false, viaWC: () => false, viaPS: () => false, review: async () => true, renderAll() {}, refresh: async () => {}, plainAbis: {}, rebuildId: 0, rebuildTx: 0, OFFERS_WASM_SHA256: '', VOTES_WASM_SHA256: '', SHARELOCK_WASM_SHA256: '',
    toast: (m, k) => out.toasts.push([m, k]), logAct: (a) => out.acts.push(a.status), kondor: { getSigner: () => ({ signTransaction: async (t) => t }) },
  };
  const src = cut(js, "  const POOL_UPGRADE_FROM = '", '\n  // Baskets (audit round 3): the same flow') + '\n' + cut(js, '  const POOL_TARGET = () =>', '  // AB-091:') + cut(js, '  const liveCodeSha = async id =>', '  const BASKETS_TARGET')
    + cut(js, '  // AB-218: the live code is checked', '  // Roadmap votes contract set-up (one time)') + cut(js, '  const FROZEN_SETUP = {', '  function renderFees()');
  const prev = globalThis.POOLS_CONFIG; globalThis.POOLS_CONFIG = CFG;
  try {
    const f = new Function(...Object.keys(env), `${src}\nreturn { prepared: doSendPrepared, baskets: doSendBaskets, votes: doSendVotes };`)(...Object.values(env));
    await f[which]({ size: 10, text: async () => '' });
  } catch (e) { out.error = String(e.message || e); } finally { globalThis.POOLS_CONFIG = prev; }
  return out;
}
test('owner page: an upload or set-up the block refused is never "confirmed", an unread one says so', async () => {
  for (const which of ['prepared', 'baskets', 'votes']) {
    const ok = await ownerSend(which, 'kept');
    assert.deepStrictEqual([ok.error, ok.acts.at(-1), good(ok).length], ['', 'confirmed', 1], which);
    const bad = await ownerSend(which, 'reverted');
    assert.deepStrictEqual([bad.acts.at(-1), good(bad).length], ['reverted', 0], which); assert.match(bad.error, /The chain refused/);
    const unread = await ownerSend(which, 'noreceipt');
    assert.deepStrictEqual([unread.error, unread.acts.at(-1), good(unread).length], ['', 'sent (not yet confirmed)', 0], which);
    assert.match(unread.toasts.at(-1)[0], /not confirmed yet/);
  }
});

// The Koinos escrow and cross-chain pages send through the copied kt/ code, which is not covered here.
test('no file in js/ waits for a block by itself: js/signed-check.js landed() is the one place, and it reads the receipt', () => {
  for (const f of fs.readdirSync(path.join(root, 'js'))) {
    if (!f.endsWith('.js') || f === 'signed-check.js') continue;
    assert.doesNotMatch(read('js/' + f), /\.wait\([^)]*['"]by(Block|TransactionId)['"]/, f);
  }
});
