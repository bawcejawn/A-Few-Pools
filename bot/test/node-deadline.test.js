// 2026-12-05 overnight log: the local node answered "rpc failed, context deadline exceeded" twice and one pool read
// failed the same way. That is the node being slow for a moment, not the chain saying no, so it must be treated
// like any other node timeout: retried (and moved to the next node), never used to park a pool, loop or fee token.
const test = require('node:test');
const assert = require('node:assert');
const { TRANSPORT, resilient } = require('../src/chain');

const NODE_MSG = 'rpc failed, context deadline exceeded';

test('a Koinos node "context deadline exceeded" counts as a node hiccup, not a chain refusal', () => {
  assert.ok(TRANSPORT.test(NODE_MSG));
  assert.ok(TRANSPORT.test(JSON.stringify({ code: -32603, message: NODE_MSG })), 'also inside a JSON-RPC error body');
  assert.ok(TRANSPORT.test('Context Deadline Exceeded'), 'any case');
  // real chain answers still are refusals (they park a loop or are reported as refused)
  for (const m of ['transaction reverted: insufficient balance', 'insufficient rc', 'invalid nonce', '{"error":"contract reverted","code":1}']) {
    assert.ok(!TRANSPORT.test(m), m);
  }
});

test('a "context deadline exceeded" answer is retried instead of failing the whole scan', async () => {
  let calls = 0;
  const node = { rpcNodes: ['http://127.0.0.1:8080', 'https://api.koinos.io'], currentNodeId: 0,
    async call() { calls++; if (calls === 1) throw new Error(NODE_MSG); return 'ok'; } };
  resilient(node);
  assert.strictEqual(await node.call('chain.read_contract', {}), 'ok');
  assert.strictEqual(calls, 2);
});
