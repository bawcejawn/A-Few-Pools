// AB-116 (what was left after RUN 6): the code check before a send must not trust one node, and a KOIN Vault request,
// which is sent minutes after the page's last check, must not wait for approval while new code may be uploaded.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
require('../../js/code-pin.js');
const P = globalThis.AFPCodePin;
const AFPRpc = require('../../js/rpc-failover.js');
const read = f => fs.readFileSync(path.join(__dirname, '..', '..', f), 'utf8');
const ON = { authorizes_call_contract: true, authorizes_transaction_application: true, authorizes_upload_contract: true };
const cfg = { contract: '1Pool', tokens: [] };
const ops = [{ call_contract: { contract_id: '1Pool', entry_point: 1, args: '' } }];
const V4 = P.PINS.contract[0], BAD = 'ee'.repeat(32);
const A = 'https://a.example', B = 'https://b.example', C = 'https://c.example';

/** a provider as koilib's: invokeGetContractMetadata goes through this.call. answers: { url: hash | Error | {} } */
function provider(answers, { flags = {} } = {}) {
  const asked = [];
  const fetchFn = async (url) => {
    asked.push(url);
    const a = answers[url];
    if (a instanceof Error) throw a;
    return { ok: true, status: 200, json: async () => ({ result: { value: typeof a === 'string' ? { ...ON, ...(flags[url] || {}), hash: '0x1220' + a } : undefined } }) };
  };
  class Koilib {
    constructor() { this.rpcNodes = Object.keys(answers); this.currentNodeId = 0; this.onError = () => ++this.fails >= this.rpcNodes.length; this.fails = 0; }
    async call(method, params) {
      for (;;) {
        try { return (await (await fetchFn(this.rpcNodes[this.currentNodeId], { method, params })).json()).result; }
        catch (e) { this.currentNodeId = (this.currentNodeId + 1) % this.rpcNodes.length; if (this.onError(e)) throw e; }
      }
    }
    async invokeGetContractMetadata() { return this.call('chain.invoke_system_call', {}); }
  }
  return { p: new Koilib(), asked, fetchFn };
}
async function run(answers, { harden, flags } = {}) {
  const { p, asked, fetchFn } = provider(answers, { flags });
  const prev = [globalThis.AFPRpc, globalThis.fetch];
  globalThis.fetch = fetchFn;
  if (harden) { globalThis.AFPRpc = AFPRpc; AFPRpc.harden(p, Object.keys(answers)); } else delete globalThis.AFPRpc;
  const nodes = [...p.rpcNodes], call = p.call;
  try { await P.check(p, ops, cfg); return { ok: true, asked }; }
  catch (e) { return { ok: false, error: e.message, asked }; }
  finally {
    assert.deepStrictEqual([p.rpcNodes, p.call === call], [nodes, true], "the page's own provider is left as it was");
    [globalThis.AFPRpc, globalThis.fetch] = prev;
  }
}

for (const harden of [true, false]) {
  const kind = harden ? 'with rpc-failover.js (index.html)' : 'plain koilib (vhp.html)';
  test(`one lying node can't vouch for changed code, whichever node it is: ${kind}`, async () => {
    for (const answers of [{ [A]: V4, [B]: BAD }, { [A]: BAD, [B]: V4 }, { [A]: V4, [B]: V4, [C]: BAD }]) {
      const r = await run(answers, { harden });
      assert.strictEqual(r.ok, false);
      assert.match(r.error, /contract code changed/i);
    }
    const off = await run({ [A]: V4, [B]: V4 }, { harden, flags: { [B]: { authorizes_call_contract: false } } });
    assert.match(off.error || '', /permission flag off/);
  });
  test(`every node is asked, and nodes that agree pass: ${kind}`, async () => {
    const r = await run({ [A]: V4, [B]: V4 }, { harden });
    assert.deepStrictEqual([r.ok, [...r.asked].sort()], [true, [A, B]]);
  });
  test(`a node that is down does not lock people out; with no answer at all nothing is sent: ${kind}`, async () => {
    assert.strictEqual((await run({ [A]: new Error('down'), [B]: V4 }, { harden })).ok, true);
    assert.strictEqual((await run({ [A]: V4, [B]: {} }, { harden })).ok, true);
    const flagsOnly = provider({ [A]: V4 }).p; flagsOnly.invokeGetContractMetadata = async () => ({ value: { ...ON } });
    await assert.rejects(P.check(flagsOnly, ops, cfg), /Could not read the code fingerprint/, 'an answer without a fingerprint is no answer');
    assert.match((await run({ [A]: new Error('down'), [B]: BAD }, { harden })).error, /contract code changed/i);
    assert.match((await run({ [A]: new Error('down'), [B]: new Error('down') }, { harden })).error, /Could not read the code fingerprint/);
  });
}

// ---- KOIN Vault: the real function out of js/pools.js, with the real called() and everyNode() of js/code-pin.js
const js = read('js/pools.js');
const T0 = 1_800_000_000_000, MIN = 60e3, DAY = 24 * 60 * MIN;
const ADDR = P.ADDRESSES, POOL = ADDR.contract[0], BASK = ADDR.baskets[0], VOTE = ADDR.votes[0], LOCK = '1Lock';
/** ups: get_upgrade's answer per node ({} = nothing announced, Error = down). Returns run([[contract, method], ...]). */
function vaultCheck(...ups) {
  const a = js.indexOf('  // AB-116: KOIN Vault sends when'), b = js.indexOf('\n  async function send(', a);
  assert.ok(a > 0 && b > a, 'vaultWindowCheck is in js/pools.js');
  const abi = (...m) => ({ methods: Object.fromEntries(m.map((x, i) => [x, { entry_point: i + 1 }])) });
  const window = { AFPCodePin: P, BASKETS_ABI: abi('request_sponsor', 'withdraw_sponsor'), VOTES_ABI: abi('vote'), SHARELOCK_ABI: abi('lock', 'unlock'),
    POOL_ABI: abi('swap', 'add_liquidity', 'remove_liquidity', 'exit_liquidity', 'claim_balance', 'cancel_upgrade', 'set_paused', 'set_token_paused') };
  const at = p => { const u = ups[Number(p.rpcNodes[0])]; if (u instanceof Error) throw u; return u; };
  const provider = { rpcNodes: ups.map((_, i) => String(i)), async getHeadInfo() { return { head_block_time: String(at(this).now || T0) }; } };
  class Contract { constructor({ provider: p }) { this.functions = { get_upgrade: async () => ({ result: at(p) }) }; } }
  const CFG = { contract: POOL, baskets: BASK, votes: VOTE, shareLock: LOCK };
  const env = { window, CFG, CONTRACT: POOL, provider, Contract, upgWhen: String, epOf: (ab, m) => Number(((ab && ab.methods && ab.methods[m]) || {}).entry_point) };
  const f = new Function(...Object.keys(env), js.slice(a, b) + '\nreturn vaultWindowCheck;')(...Object.values(env));
  const abis = { [POOL]: window.POOL_ABI, [BASK]: window.BASKETS_ABI, [VOTE]: window.VOTES_ABI, [LOCK]: window.SHARELOCK_ABI };
  return async (...calls) => {
    const prev = [globalThis.POOLS_CONFIG, globalThis.AFPRpc]; globalThis.POOLS_CONFIG = CFG; delete globalThis.AFPRpc;
    try { await f([{ call_contract: { contract_id: '1Tok', entry_point: 9 } }, ...calls.map(([id, m]) => ({ call_contract: { contract_id: id, entry_point: abis[id].methods[m].entry_point } }))]); }
    finally { [globalThis.POOLS_CONFIG, globalThis.AFPRpc] = prev; }
  };
}
const OPEN = { announced_at: T0 - DAY, allowed_from: T0 - MIN, allowed_until: T0 + DAY };
test('KOIN Vault: no swap, deposit, vote or lock is handed over while new code may be uploaded before it is approved', async () => {
  await assert.rejects(vaultCheck(OPEN, OPEN)([POOL, 'swap']), /KOIN Vault[^]*Nothing was sent/);
  await assert.rejects(vaultCheck({ ...OPEN, allowed_from: T0 + 5 * MIN })([POOL, 'swap']), /Nothing was sent/, 'the window opens while the request waits');
  await assert.rejects(vaultCheck({ announced_at: T0 - MIN, allowed_until: T0 + DAY })([POOL, 'swap']), /Nothing was sent/, 'old code: open at once');
  await assert.rejects(vaultCheck(OPEN)([BASK, 'request_sponsor']), /Baskets contract/);
  await assert.rejects(vaultCheck(OPEN)([VOTE, 'vote']), /Roadmap votes contract/);
  await assert.rejects(vaultCheck(OPEN)([LOCK, 'lock']), /pool contract/, 'the Share lock calls the pool');
  await assert.rejects(vaultCheck(OPEN)([POOL, 'remove_liquidity'], [POOL, 'swap']), /withdraw liquidity as both tokens/, 'a one-token withdrawal swaps too');
});
test('KOIN Vault: one node that hides the window (or its time) is contradicted by the other; no node at all stops it', async () => {
  for (const [x, y] of [[{}, OPEN], [OPEN, {}], [{ ...OPEN, now: T0 + 9 * DAY }, OPEN], [new Error('down'), OPEN]]) await assert.rejects(vaultCheck(x, y)([POOL, 'swap']), /Nothing was sent/);
  await assert.rejects(vaultCheck(new Error('down'), new Error('down'))([POOL, 'swap']), /Could not check[^]*Nothing was sent/);
  await vaultCheck(new Error('down'), {})([POOL, 'swap']);
});
test('KOIN Vault: everything else still goes through, and people can always leave or stop an upgrade', async () => {
  for (const u of [{}, { ...OPEN, cancelled: true }, { ...OPEN, allowed_until: T0 - 1 }, { ...OPEN, allowed_from: T0 + 20 * 60 * MIN }]) {
    for (const c of [[POOL, 'swap'], [POOL, 'add_liquidity'], [LOCK, 'lock'], [BASK, 'request_sponsor'], [VOTE, 'vote']]) await vaultCheck(u, u)(c);
  }
  for (const u of [OPEN, new Error('down')]) {
    for (const m of ['remove_liquidity', 'exit_liquidity', 'claim_balance', 'cancel_upgrade', 'set_paused', 'set_token_paused']) await vaultCheck(u)([POOL, m]);
    await vaultCheck(u)([BASK, 'withdraw_sponsor']); await vaultCheck(u)([LOCK, 'unlock']); await vaultCheck(u)();
  }
});
test('KOIN Vault: the check runs right before the code pin and the hand-over', () => {
  assert.match(js, /await vaultWindowCheck\(ops\);[^\n]*\n\s*await pin\(\); \/\/ KOIN Vault[^\n]*\n\s*id = await kvSend\(ops, label\);/);
});
