// js/signed-check.js landed(): "kept" is said only when no node that answers says the block reverted the transaction.
const test = require('node:test');
const assert = require('node:assert/strict');
globalThis.AFPRpc = require('../../js/rpc-failover.js');
require('../../js/signed-check.js');
const S = globalThis.AFPSignedCheck;
const ID = '0x1220' + 'ab'.repeat(32), A = 'https://a.test', B = 'https://b.test', FAST = { waitMs: 50, tries: 2, pauseMs: 1, readMs: 300 };
// says: what each node answers for the block: 'kept', 'reverted', 'none' (a block behind), 'down', 'hangs'
async function ask(says, bare = false) {
  const f = async (url, init) => {
    const body = JSON.parse(init.body), k = says[url];
    if (k === 'down') throw new Error('down');
    if (k === 'hangs') return new Promise(() => {});
    const result = k === 'none' ? { block_items: [] } : { block_items: [{ receipt: { transaction_receipts: [{ id: ID, ...(k === 'reverted' ? { reverted: true, logs: ['why'] } : {}) }] } }] };
    return { ok: true, status: 200, json: async () => ({ jsonrpc: '2.0', id: body.id, result }) };
  };
  const was = globalThis.fetch; globalThis.fetch = f;
  try {
    const p = { rpcNodes: [A, B], wait: async () => ({ blockNumber: 10 }), getHeadInfo: async () => ({ head_topology: { id: '0x02' } }) };
    // bare: a page without js/rpc-failover.js (vhp.html), where koilib itself calls the node
    const rpc = globalThis.AFPRpc;
    if (bare) { globalThis.AFPRpc = undefined; p.currentNodeId = 0; p.call = async function (method, params) { return (await (await f(this.rpcNodes[this.currentNodeId], { body: JSON.stringify({ id: 1, method, params }) })).json()).result; }; } else rpc.harden(p, [A, B], { fetch: f });
    let r; try { r = await S.landed(p, ID, FAST); } finally { globalThis.AFPRpc = rpc; }
    assert.deepEqual(p.rpcNodes, [A, B], 'the page\'s own provider is not touched');
    return r;
  } finally { globalThis.fetch = was; }
}
test('two nodes that disagree: unknown, whichever answers first', async () => {
  for (const s of [['kept', 'reverted'], ['reverted', 'kept']]) for (const bare of [false, true]) assert.equal((await ask({ [A]: s[0], [B]: s[1] }, bare)).state, 'unknown');
});
test('both agree: their answer', async () => {
  assert.deepEqual(await ask({ [A]: 'kept', [B]: 'kept' }), { state: 'kept' });
  assert.deepEqual(await ask({ [A]: 'reverted', [B]: 'reverted' }), { state: 'reverted', logs: ['why'] });
});
test('a node that is down, behind or hanging has no say; none at all is unknown', async () => {
  for (const k of ['down', 'none', 'hangs']) { assert.equal((await ask({ [A]: k, [B]: 'kept' })).state, 'kept', k); assert.equal((await ask({ [A]: 'kept', [B]: k })).state, 'kept', k); }
  assert.equal((await ask({ [A]: 'down', [B]: 'none' })).state, 'unknown');
});
