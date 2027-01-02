// Audit AB-264: a token remembers an allowance an address gave while it was still a plain wallet, and that allowance
// survives the upload of the escrow's code: its holder could later move people's deposits. The contract can't see it, so
// contracts/escrow/deploy.js refuses any key that is not brand-new, before it prepares and again before it sends.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
globalThis.window = globalThis; globalThis.self = globalThis;
require('../../vendor/koilib-9.4.1.min.js');
const { deployScript } = require('./escrow-deploy-script.js');
const D = deployScript();
const { utils, Serializer } = globalThis;
const MAINNET = 'EiBZK_GGVP0H_fXVAM3j6EAuz3-B-l3ejxRSewi7qIBfSA==';
const KEY = '1BoatSLRHtKNngkdXEeobR76b53LETtpyT', SPENDER = '1AWBxG97KSXZmeYKRTX8LnCRY9g3R8wjSU';
const KOIN = '19GYjDBVXU7keLbYvMLazsGQn3GTWHjHkK', VUSDT = '12VoHz41a4HtfiyhTWbg9RXqGMRbYk6pXh';
const RPC = 'https://api.koinos.io', USED = '1AWBxG97KSXZmeYKRTX8LnCRY9g3R8wjSU'; // USED: a wallet every node has a history for
const ser = new Serializer(utils.tokenAbi.koilib_types);
const M = utils.tokenAbi.methods;
const out = async (v, type) => ({ result: utils.encodeBase64url(await ser.serialize(v, type)) });

// a pretend node, asked over fetch (deploy.js makes its own Provider for the second one)
function node({ nonce = {}, history = {}, listed = {}, single = {}, down = [], blind = [], chain = MAINNET } = {}) {
  return async (url, init) => {
    const { method, params, id } = JSON.parse(init.body);
    const host = new URL(url).origin;
    const answer = (result) => ({ ok: true, status: 200, json: async () => ({ jsonrpc: '2.0', id, result }) });
    const fail = () => ({ ok: true, status: 200, json: async () => ({ jsonrpc: '2.0', id, error: { message: 'down' } }) });
    if (down.includes(method) || down.includes(`${host} ${method}`)) return fail();
    if (method === 'chain.get_chain_id') return answer({ chain_id: chain });
    if (method === 'chain.get_account_nonce') return answer(nonce[host] ? { nonce: await utils.encodeBase64url(Uint8Array.from([0x28, nonce[host]])) } : { nonce: 'KAA=' });
    if (method === 'account_history.get_account_history' && params.address === USED) return answer(blind.includes(host) ? {} : { values: [{ trx: { transaction: { id: '0xold' } } }] });
    if (method === 'account_history.get_account_history') return answer(history[host] ? { values: history[host].map((x) => ({ trx: { transaction: { id: x } } })) } : {});
    if (method === 'chain.read_contract') {
      const e = Number(params.entry_point);
      if (e === M.getAllowances.entry_point) return listed[params.contract_id] === 'none' ? fail() : answer(await out({ owner: KEY, allowances: listed[params.contract_id] || [] }, M.getAllowances.return));
      if (e === M.allowance.entry_point) return answer(await out({ value: (single[params.contract_id] || '0') }, M.allowance.return));
    }
    return fail();
  };
}
const fresh = async (o, opts) => {
  const real = [globalThis.fetch, globalThis.setTimeout];
  globalThis.fetch = node(o);
  globalThis.setTimeout = (f) => real[1](f, 0); // no real waits between retries
  try { return await D.freshProblems(new globalThis.Provider([RPC]), KEY, RPC, opts); } finally { [globalThis.fetch, globalThis.setTimeout] = real; }
};

test('a brand-new key passes', async () => { assert.deepStrictEqual(await fresh({}), []); });
test('an allowance the key gave before is refused: on KOIN (listed) and on a bridged coin (asked per spender)', async () => {
  assert.match((await fresh({ listed: { [KOIN]: [{ spender: SPENDER, value: '500' }] } })).join(), /lets 1AWBx\w+ move its KOIN/);
  assert.match((await fresh({ single: { [VUSDT]: '1' } })).join(), /move its vUSDT/);
});
test('a key that sent anything, or whose address any transaction ever touched, is refused (either node may know)', async () => {
  assert.match((await fresh({ nonce: { [RPC]: 1 } })).join(), /already sent 1 transaction/);
  assert.match((await fresh({ history: { [RPC]: ['0xaa'] } })).join(), /already used: 0xaa/);
  assert.match((await fresh({ history: { 'https://api.koinosblocks.com': ['0xbb'] } })).join(), /already used: 0xbb/, 'the second node');
});
test('a read that fails is a refusal, never a pass', async () => {
  for (const m of ['chain.get_account_nonce', 'account_history.get_account_history', 'chain.read_contract', 'https://api.koinosblocks.com account_history.get_account_history']) {
    assert.notDeepStrictEqual(await fresh({ down: [m] }), [], m);
  }
});
test('an empty history from a node that keeps none (not even the owner wallet\'s) is a refusal', async () => {
  for (const h of [RPC, 'https://api.koinosblocks.com']) assert.match((await fresh({ blind: [h] })).join(), new RegExp(`could not read the address history from ${h}`));
});
test('after the upload only the set-up transaction itself may be in the history', async () => {
  const h = { [RPC]: ['0xsetup'], 'https://api.koinosblocks.com': ['0xsetup'] };
  assert.deepStrictEqual(await fresh({ history: h }, { except: ['0xsetup'] }), []);
  assert.match((await fresh({ history: { ...h, [RPC]: ['0xsetup', '0xother'] } }, { except: ['0xsetup'] })).join(), /already used: 0xother/);
});
test('checked before the file is made, again before it is sent, and in confirm; the owner is never the fee wallet', () => {
  const s = fs.readFileSync(path.join(__dirname, '..', '..', 'contracts', 'escrow', 'deploy.js'), 'utf8');
  const part = (a, b) => s.slice(s.indexOf(`async function ${a}(`), s.indexOf(b));
  const dep = part('deploy', '// Kondor re-made'), send = part('sendSigned', '// READ-ONLY: reads everything back'), conf = part('confirm', 'async function main(');
  assert.ok(dep.indexOf('freshProblems(') > 0 && dep.indexOf('freshProblems(') < dep.indexOf('new Transaction('));
  assert.ok(send.indexOf('freshProblems(') > 0 && send.indexOf('freshProblems(') < send.indexOf('signer.signTransaction(tx)'));
  assert.match(conf, /freshProblems\(/);
  assert.match(dep, /owner === SETTINGS\.fee_to/);
});
