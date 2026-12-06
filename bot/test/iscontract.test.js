// AB-056: chain.isContract on nodes with and without the contract-metadata call
const test = require('node:test');
const assert = require('node:assert');
const { Provider } = require('koilib');
const { makeChain } = require('../src/chain');

function withNode(meta, read, fn, urls = ['http://127.0.0.1:1']) {
  const m0 = Provider.prototype.invokeGetContractMetadata, c0 = Provider.prototype.call;
  Provider.prototype.invokeGetContractMetadata = async function (a) { return meta(a); };
  Provider.prototype.call = async function (method, p) { if (method === 'chain.read_contract') return read(p.contract_id); return c0.call(this, method, p); };
  return fn(makeChain(urls)).finally(() => { Provider.prototype.invokeGetContractMetadata = m0; Provider.prototype.call = c0; });
}
const unknown = () => { throw new Error('{"error":"attempted to call unknown rpc","code":1}'); };

test('a mainnet-style node: the metadata hash decides', () => withNode(
  a => ({ value: a === 'C' ? { hash: '0x1220ab' } : {} }), () => { throw new Error('not used'); },
  async ch => { assert.strictEqual(await ch.isContract('C'), true); assert.strictEqual(await ch.isContract('W'), false); }));

test('a node without the metadata call: a read on the address tells wallet from contract', () => withNode(
  unknown,
  a => { if (a === 'W') throw new Error('{"error":"contract does not exist","code":102,"logs":[]}'); throw new Error('{"error":"exit error did not contain error data","code":1,"logs":[]}'); },
  async ch => { assert.strictEqual(await ch.isContract('C'), true); assert.strictEqual(await ch.isContract('W'), false); }));

test('a node that can answer neither way throws (the rescue then refuses, nothing sent)', () => withNode(
  unknown, unknown,
  async ch => { await assert.rejects(ch.isContract('W')); }));

test('a public node without the metadata call is never asked the fallback: it throws (refuse, nothing sent)', () => withNode(
  unknown, () => { throw new Error('{"error":"contract does not exist","code":102,"logs":[]}'); },
  async ch => { await assert.rejects(ch.isContract('W')); }, ['https://api.example.invalid']));

test('a metadata error that is not "unknown rpc" is passed on (refuse), not guessed', () => withNode(
  () => { throw new Error('{"error":"bad address","code":1}'); }, () => { throw new Error('not used'); },
  async ch => { await assert.rejects(ch.isContract('W'), /bad address/); }));

test('fallback: a node problem throws; a 102 with logs is not taken for a wallet', () => withNode(
  unknown,
  a => { if (a === 'D') throw new Error('{"error":"An internal server error has occurred","data":"rpc failed, context deadline exceeded"}');
    if (a === 'N') throw new Error('connect ECONNREFUSED 127.0.0.1:1');
    throw new Error('{"error":"contract does not exist","code":102,"logs":["from the contract"]}'); },
  async ch => { await assert.rejects(ch.isContract('D')); await assert.rejects(ch.isContract('N')); await assert.rejects(ch.isContract('S')); }));
