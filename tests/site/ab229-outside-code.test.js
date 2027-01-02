// AB-229: code of others that runs inside the signer's transaction (the KOINDX token, the KoinDX router and pairs) must be
// the code this site has checked.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const root = path.join(__dirname, '..', '..');
const read = f => fs.readFileSync(path.join(root, f), 'utf8');
require('../../js/code-pin.js');
const P = globalThis.AFPCodePin;
const KOINDX = '1DdERbxQte8XCwLQT8KVDyq1NJo5EGhpdg', ROUTER = '17e1q6Fh5RgnuA8K7v4KvXXH4k9qHgsT5s', POOL = P.ADDRESSES.contract[0];
const ctx = { console, setTimeout, clearTimeout }; ctx.window = ctx; ctx.self = ctx; ctx.globalThis = ctx;
ctx.TextEncoder = TextEncoder; ctx.TextDecoder = TextDecoder; ctx.crypto = globalThis.crypto; ctx.atob = atob; ctx.btoa = btoa;
vm.createContext(ctx);
for (const f of fs.readdirSync(path.join(root, 'vendor')).filter(x => /^(long|koilib).*\.js$/.test(x)).sort().reverse()) vm.runInContext(read('vendor/' + f), ctx);
for (const f of ['js/abi.js', 'js/poolabi.js']) vm.runInContext(read(f), ctx);
const { utils, Contract } = ctx;
const ON = { authorizes_call_contract: true, authorizes_transaction_application: true, authorizes_upload_contract: true };
const cfg = { contract: POOL };
const good = { [POOL]: { ...ON, hash: P.PINS.contract[0] }, [KOINDX]: { hash: P.OUTSIDE[KOINDX].code }, [ROUTER]: { hash: P.OUTSIDE[ROUTER].code } };
const node = m => ({ async invokeGetContractMetadata(id) { if (m[id] instanceof Error) throw m[id]; return m[id] ? { value: m[id] } : {}; } });
const op = async (id, abi, name, args) => (await new Contract({ id, abi: JSON.parse(JSON.stringify(abi)) }).functions[name](args, { onlyOperation: true })).operation;
const poolOp = (name, args) => op(POOL, ctx.POOL_ABI, name, args);
const KOIN = '19GYjDBVXU7keLbYvMLazsGQn3GTWHjHkK', UP = '17t977jJZ7DYKPQsjqtStbpvmde1DditXW';
const user = ctx.Signer.fromSeed('afp-test').getAddress();
const pair = { token_a: KOIN, token_b: KOINDX };

test('the address bytes in js/code-pin.js are the address', () => {
  assert.equal(Buffer.from(utils.decodeBase58(KOINDX)).toString('hex'), P.OUTSIDE[KOINDX].raw);
});
test('the KoinDX codes are the ones the bot checks too', () => {
  const b = read('bot/src/code-check.js');
  assert.ok(b.includes(`ROUTER_CODE = '${P.OUTSIDE[ROUTER].code}'`)); assert.ok(b.includes(`PAIR_CODE = '${P.KOINDX_PAIR}'`));
});
test('which sends run KOINDX or the router, from the real operation bytes', async () => {
  const runs = async (o, want, why) => assert.equal(P.called([await o], cfg).includes(KOINDX), want, why);
  await runs({ call_contract: { contract_id: KOINDX, entry_point: 1, args: '' } }, true, 'an approve or a transfer');
  await runs(poolOp('swap', { from: user, token_in: KOIN, token_out: KOINDX, amount_in: '5', min_out: '1' }), true, 'a swap');
  await runs(poolOp('swap', { from: user, token_in: KOIN, token_out: UP, amount_in: '5', min_out: '1' }), false, 'a swap of others');
  await runs(poolOp('add_liquidity', { from: user, ...pair, amount_a: '5', amount_b: '5', min_a: '1', min_b: '1' }), true, 'a deposit');
  await runs(poolOp('remove_liquidity', { from: user, ...pair, shares: '5', min_a: '1', min_b: '1' }), true, 'a withdrawal of both');
  // ways out and safety switches that never call KOINDX must keep working when its code changed
  await runs(poolOp('exit_liquidity', { from: user, ...pair, shares: '5', min_a: '1', min_b: '1', hold_token: KOINDX }), false, 'leaving with KOINDX held back');
  await runs(poolOp('exit_liquidity', { from: user, ...pair, shares: '5', min_a: '1', min_b: '1', hold_token: KOIN }), true, 'leaving with KOIN held back pays KOINDX');
  await runs(poolOp('claim_owner_fees', { ...pair, to: user, hold_token: KOINDX }), false, 'fees with KOINDX held back');
  await runs(poolOp('set_token_paused', { token: KOINDX, paused: true }), false, 'pausing KOINDX');
  await runs(op(ROUTER, ctx.PERIPHERY_ABI, 'swap_tokens_in', { from: user, receiver: user, amountIn: '5', amountOutMin: '1', path: ['koin', KOINDX] }), true, 'a KoinDX swap');
  await runs(op(ROUTER, ctx.PERIPHERY_ABI, 'swap_tokens_in', { from: user, receiver: user, amountIn: '5', amountOutMin: '1', path: ['koin', UP] }), false, 'a KoinDX swap of others');
});
test('checked code passes; other or unreadable code stops the send', async () => {
  const swap = await poolOp('swap', { from: user, token_in: KOIN, token_out: KOINDX, amount_in: '5', min_out: '1' });
  const kdx = await op(ROUTER, ctx.PERIPHERY_ABI, 'swap_tokens_in', { from: user, receiver: user, amountIn: '5', amountOutMin: '1', path: ['koin', UP] });
  assert.equal(await P.check(node(good), [swap, kdx], cfg), true);
  await assert.rejects(P.check(node({ ...good, [KOINDX]: { hash: 'ee'.repeat(32) } }), [swap], cfg), /KOINDX token .* changed/);
  await assert.rejects(P.check(node({ ...good, [KOINDX]: new Error('x') }), [swap], cfg), /Could not read .* KOINDX/);
  const vhp = await op(ROUTER, ctx.PERIPHERY_ABI, 'swap_tokens_in', { from: user, receiver: user, amountIn: '5', amountOutMin: '1', path: ['koin', 'vhp'] });
  const PAIR = '1NqLghiFRwkXZR7NBFHHiCJkF5gLHyJap1';
  assert.equal(await P.check(node({ ...good, [PAIR]: { hash: P.KOINDX_PAIR } }), [vhp], cfg), true);
  await assert.rejects(P.check(node({ ...good, [PAIR]: { hash: 'ee'.repeat(32) } }), [vhp], cfg), /KOIN\/VHP pool .* changed/);
  await assert.rejects(P.check(node({ ...good, [ROUTER]: { hash: 'ee'.repeat(32) } }), [kdx], cfg), /KoinDX router .* changed/);
  assert.equal(await P.check(node({ ...good, [KOINDX]: { hash: 'ee'.repeat(32) } }), [kdx], cfg), true, 'a swap that never touches KOINDX goes on');
});
test('a route through a KoinDX pair with other code, or code nobody can read, is stopped', async () => {
  const s = read('js/swap.js'), i = s.indexOf('  async function checkPairs('), j = s.indexOf('  async function recheckMiddles(', i);
  assert.ok(i > 0 && j > i);
  const { codeHex } = require('../../js/token-safety.js');
  // codes: what each node answers, by pair; everyNode as in js/code-pin.js, over as many nodes as there are answers
  const run = (codes, hops, pin = P) => new Function('window', 'A', `${s.slice(i, j)}\nreturn checkPairs;`)({ AFPCodePin: pin, AFPSafety: { codeHex } }, () => ({ provider: node(Object.fromEntries(Object.entries(codes).map(([k, h]) => [k, { hash: '0x1220' + h }]))) }))({ parts: [{ route: { hops } }] });
  const kdx = id => ({ pool: { venue: 'koindx', id } }), own = { pool: { venue: 'own', id: 'mine' } };
  await run({ a: P.KOINDX_PAIR, b: P.KOINDX_PAIR }, [kdx('a'), own, kdx('b')]);
  await run({}, [own]);
  await assert.rejects(run({ a: P.KOINDX_PAIR, b: 'ee'.repeat(32) }, [kdx('a'), kdx('b')]), /pool b .* not checked/);
  await assert.rejects(run({ a: P.KOINDX_PAIR }, [kdx('a'), kdx('b')]), /pool b .* could not be read/);
  // a second node that disagrees stops it
  const two = { ...P, everyNode: async () => [P.KOINDX_PAIR, 'ee'.repeat(32)] };
  await assert.rejects(run({}, [kdx('a')], two), /not checked/);
  assert.match(s, /async function recheckMiddles\(r\) \{ await checkPairs\(r\);/);
});
test('the pairs of a route are read again after the wallet signed, for router calls only', async t => {
  const kdx = await op(ROUTER, ctx.PERIPHERY_ABI, 'swap_tokens_in', { from: user, receiver: user, amountIn: '5', amountOutMin: '1', path: ['koin', UP] });
  const own = await poolOp('swap', { from: user, token_in: KOIN, token_out: UP, amount_in: '5', min_out: '1' }), other = { hash: 'ee'.repeat(32) }, real = Date.now;
  const later = m => { Date.now = () => real() + m * 60e3; }; later(31); t.after(() => { Date.now = real; }); // (the tests above named pairs too)
  P.watchPairs(['pairX']);
  assert.equal(await P.check(node({ ...good, pairX: { hash: P.KOINDX_PAIR } }), [kdx], cfg), true);
  await assert.rejects(P.check(node({ ...good, pairX: other }), [kdx], cfg), /KoinDX pool pairX .* not checked/);
  await assert.rejects(P.check(node(good), [kdx], cfg), /Could not read .* pairX/);
  assert.equal(await P.check(node({ ...good, pairX: other }), [own], cfg), true, 'our own pool goes on');
  later(62); assert.equal(await P.check(node({ ...good, pairX: other }), [kdx], cfg), true, 'an old quote is forgotten');
  assert.match(read('js/swap.js'), /AFPCodePin\.watchPairs\(ids\)/);
});
