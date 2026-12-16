// withdraw-bot.bat: sends one token, a chosen amount, from the bot to the owner's wallet. Fake chain only.
const test = require('node:test');
const assert = require('node:assert');
const { resolveToken, parseAmount, planWithdraw, runWithdraw } = require('../src/withdraw');
const { RC_KOIN, MARGIN, POOL_CONTRACT } = require('../src/rescue');

const E8 = 100000000n;
const BOT = '17sSArs9dkLDbDjt9Vj3vjKz3Uw3o7pvQJ';
const MINE = '1BqtgWBcqm9cSZ97avLGZGJdgso7wx6pCA';
const UP = '17t977jJZ7DYKPQsjqtStbpvmde1DditXW', VETH = '1Tf1QKv3gVYLjq34yURSHw5ErTYbFjqTG';

function fakeChain(bal, mana) {
  const sent = [];
  return {
    sent,
    async balance(t, who) { assert.strictEqual(who, BOT); return bal[t] || 0n; },
    async mana() { return mana; },
    async isContract() { return false; }, // the destination is a plain wallet (AB-056)
    async transferOp(token, from, to, value) { return { token, from, to, value: BigInt(value) }; },
    async send(signer, ops, maxMana) { sent.push({ ops, maxMana }); return { id: '0x1' }; },
    async guardActive() { return true; }, // the Bot Guard is on (mainnet since 12-15); AB-107 tests turn it off
  };
}
const signer = { getAddress: () => BOT };
const run = (chain, o) => runWithdraw({ chain, signer, confirm: async () => true, log: () => {}, ...o });

test('token names and addresses', () => {
  assert.deepStrictEqual(resolveToken('up'), { id: UP, label: 'UP' });
  assert.deepStrictEqual(resolveToken('VETH'), { id: VETH, label: 'vETH' });
  assert.deepStrictEqual(resolveToken('koin'), { id: 'koin', label: 'KOIN' });
  assert.deepStrictEqual(resolveToken('19GYjDBVXU7keLbYvMLazsGQn3GTWHjHkK'), { id: 'koin', label: 'KOIN' });
  assert.deepStrictEqual(resolveToken('1Ee4FLRyLWEhmhGZzwiRe82yXtJmq5J7yJ').label, 'RLE');
  // the loop start tokens Carl funds the bot with (2026-12-15), by name or address, without --any-token
  assert.strictEqual(resolveToken('drugs').id, '1A7ix1dr77wUVD3XtCwbthbysT5LeB1CeG');
  assert.strictEqual(resolveToken('KOINDX').id, '1DdERbxQte8XCwLQT8KVDyq1NJo5EGhpdg');
  assert.strictEqual(resolveToken('MK').id, '1HMmpaijocfMvTXDZ6hchQdqDfg2YoFdca');
  assert.strictEqual(resolveToken('1HMmpaijocfMvTXDZ6hchQdqDfg2YoFdca').label, 'MK');
  assert.strictEqual(resolveToken('DOGE'), null);
});

test('amounts: decimals, commas, nothing odd', () => {
  assert.strictEqual(parseAmount('100', 8), 100n * E8);
  assert.strictEqual(parseAmount('1,000.5', 8), 1000n * E8 + E8 / 2n);
  assert.strictEqual(parseAmount('0.000000001', 8), null); // more decimals than the token has
  for (const bad of ['0', '-1', '1e5', 'abc', '', '1.2.3']) assert.strictEqual(parseAmount(bad, 8), null, bad);
});

test('sends exactly the amount asked, one transfer, to the given wallet', async () => {
  const chain = fakeChain({ [UP]: 500n * E8 }, 50n * E8);
  const r = await run(chain, { tokenArg: 'UP', amountArg: '100', to: MINE });
  assert.ok(r.sent);
  assert.strictEqual(chain.sent.length, 1);
  assert.deepStrictEqual(chain.sent[0].ops, [{ token: UP, from: BOT, to: MINE, value: 100n * E8 }]);
});

test('"all" sends the whole balance of that token only', async () => {
  const chain = fakeChain({ [UP]: 123n, koin: 900n * E8 }, 50n * E8);
  await run(chain, { tokenArg: 'UP', amountArg: 'all', to: MINE });
  assert.deepStrictEqual(chain.sent[0].ops.map(o => [o.token, o.value]), [[UP, 123n]]);
});

test('refuses more than the bot holds, and bad addresses, before signing', async () => {
  const chain = fakeChain({ [UP]: 10n * E8 }, 50n * E8);
  await assert.rejects(run(chain, { tokenArg: 'UP', amountArg: '11', to: MINE }), /holds only 10/);
  await assert.rejects(run(chain, { tokenArg: 'UP', amountArg: '1', to: BOT }), /own address/);
  await assert.rejects(run(chain, { tokenArg: 'UP', amountArg: '1', to: POOL_CONTRACT }), /contract/);
  await assert.rejects(run(chain, { tokenArg: 'UP', amountArg: '1', to: MINE.slice(0, -1) + 'B' }), /not a valid|does not look/);
  await assert.rejects(run(chain, { tokenArg: 'UP', amountArg: '1', to: MINE, decimals: async () => NaN }), /decimals/);
  await assert.rejects(run(chain, { tokenArg: 'UP', amountArg: '1', to: '1Ee4FLRyLWEhmhGZzwiRe82yXtJmq5J7yJ' }), /token contract/);
  await assert.rejects(run(chain, { tokenArg: 'UP', amountArg: '1', to: UP }), /token contract/);
  assert.strictEqual(chain.sent.length, 0);
});

test('KOIN: only as much as mana allows', () => {
  const mana = 10n * E8;
  const room = mana - RC_KOIN - MARGIN;
  assert.strictEqual(planWithdraw({ token: 'koin', amountArg: '8.9', balance: 900n * E8, mana, dec: 8 }).value, room);
  assert.match(planWithdraw({ token: 'koin', amountArg: '9', balance: 900n * E8, mana, dec: 8 }).error, /mana/);
  assert.match(planWithdraw({ token: UP, amountArg: '1', balance: E8, mana: RC_KOIN - 1n, dec: 8 }).error, /mana/);
});

test('dry run and a wrong confirmation sign nothing', async () => {
  const chain = fakeChain({ [UP]: 10n * E8 }, 50n * E8);
  assert.strictEqual((await run(chain, { tokenArg: 'UP', amountArg: '1', to: MINE, dry: true })).sent, false);
  assert.strictEqual((await run(chain, { tokenArg: 'UP', amountArg: '1', to: MINE, confirm: async () => false })).sent, false);
  assert.strictEqual(chain.sent.length, 0);
});

test('a token outside the usual list needs --any-token', async () => {
  const ODD = '1HmmeCrX6Fv5gYUXjSEPUjhEDK8UoSvBX5';
  const chain = fakeChain({ [ODD]: 5n * E8 }, 50n * E8);
  await assert.rejects(run(chain, { tokenArg: ODD, amountArg: '1', to: MINE }), /--any-token/);
  assert.strictEqual(chain.sent.length, 0);
  await run(chain, { tokenArg: ODD, amountArg: '1', to: MINE, anyToken: true });
  assert.deepStrictEqual(chain.sent[0].ops, [{ token: ODD, from: BOT, to: MINE, value: E8 }]);
});

test('KOIN end to end, and a 6-decimal token', async () => {
  const KOIN_LOCAL = 'local-koin'; // the local chain's KOIN contract in integration runs
  const chain = fakeChain({ [KOIN_LOCAL]: 900n * E8 }, 50n * E8);
  await run(chain, { tokenArg: 'KOIN', amountArg: '20', to: MINE, koinId: KOIN_LOCAL });
  assert.deepStrictEqual(chain.sent[0].ops, [{ token: KOIN_LOCAL, from: BOT, to: MINE, value: 20n * E8 }]);
  const c6 = fakeChain({ [VETH]: 5000000n }, 50n * E8);
  await run(c6, { tokenArg: 'vETH', amountArg: '1.5', to: MINE, decimals: async () => 6 });
  assert.strictEqual(c6.sent[0].ops[0].value, 1500000n);
});

test('ab056: withdraw to a contract address (any contract, not only the listed ones) signs nothing', async () => {
  const c = fakeChain({ koin: 10n * E8 }, 100n * E8);
  c.isContract = async () => true;
  await assert.rejects(run(c, { tokenArg: 'KOIN', amountArg: '1', to: MINE }), /contract/);
  assert.strictEqual(c.sent.length, 0);
});

// Dec 2026: with the Bot Guard on, one transfer costs several KOIN of mana; the old fixed 1 KOIN ceiling failed
// with "insufficient rc". The ceiling now comes from a test run on the node (not broadcast), doubled + 0.5 KOIN.
test('mana ceiling comes from a real measurement, with headroom', async () => {
  const chain = fakeChain({ koin: 453000n * E8, [UP]: 5n * E8 }, 400000n * E8);
  const measured = [];
  chain.measureMana = async (s, ops) => { measured.push(ops); return 6n * E8; };
  await run(chain, { tokenArg: 'KOIN', amountArg: '1000', to: MINE });
  assert.strictEqual(chain.sent.length, 1);
  assert.strictEqual(chain.sent[0].maxMana, 12n * E8 + E8 / 2n);
  assert.deepStrictEqual(chain.sent[0].ops, [{ token: 'koin', from: BOT, to: MINE, value: 1000n * E8 }]);
  assert.strictEqual(measured[0][0].value, 1n, 'KOIN cost is measured with a tiny amount');
  await run(chain, { tokenArg: 'UP', amountArg: '5', to: MINE });
  assert.strictEqual(measured[1][0].value, 5n * E8, 'other tokens are measured with the real transfer');
});

test('not enough mana after the measurement: nothing is sent', async () => {
  const chain = fakeChain({ koin: 900n * E8 }, 20n * E8);
  chain.measureMana = async () => 6n * E8; // needs 12.5 KOIN of mana
  await assert.rejects(run(chain, { tokenArg: 'KOIN', amountArg: '8', to: MINE }), /needs about 12\.5 KOIN of mana left/);
  chain.measureMana = async () => { throw new Error('the test run was refused'); };
  await assert.rejects(run(chain, { tokenArg: 'KOIN', amountArg: '1', to: MINE }), /Could not measure.*Nothing was sent/);
  assert.strictEqual(chain.sent.length, 0);
});

test('the loop start tokens (DRUGS, KOINDX, MK) go out by name, without --any-token; never to their own contract', async () => {
  const DRUGS = '1A7ix1dr77wUVD3XtCwbthbysT5LeB1CeG', MK = '1HMmpaijocfMvTXDZ6hchQdqDfg2YoFdca';
  const chain = fakeChain({ [DRUGS]: 2n * E8, [MK]: 5n * E8 }, 50n * E8);
  await run(chain, { tokenArg: 'DRUGS', amountArg: '1', to: MINE });
  assert.deepStrictEqual(chain.sent[0].ops, [{ token: DRUGS, from: BOT, to: MINE, value: E8 }]);
  await run(chain, { tokenArg: 'mk', amountArg: 'all', to: MINE });
  assert.deepStrictEqual(chain.sent[1].ops, [{ token: MK, from: BOT, to: MINE, value: 5n * E8 }]);
  await assert.rejects(run(chain, { tokenArg: 'DRUGS', amountArg: '1', to: DRUGS }));
  assert.strictEqual(chain.sent.length, 2, 'nothing sent to a token contract');
});

// AB-107: with the Bot Guard off, a token is sent only while it runs the code the bot checked
const fs = require('fs');
const os = require('os');
const path = require('path');
const DRUGS = '1A7ix1dr77wUVD3XtCwbthbysT5LeB1CeG';
const UPCODE = 'ad3776a10baeca82b244292daef4217fc09071e1faa920838f1d979c9ea223dc';
const guardOff = (chain, code) => Object.assign(chain, { async guardActive() { return false; }, async codeHash(t) { return code[t] || ''; } });

test('ab107: Guard off: UP runs its listed code -> sent; changed code -> refused before signing', async () => {
  const chain = guardOff(fakeChain({ [UP]: 5n * E8 }, 50n * E8), { [UP]: UPCODE });
  await run(chain, { tokenArg: 'UP', amountArg: '1', to: MINE });
  assert.strictEqual(chain.sent.length, 1);
  const bad = guardOff(fakeChain({ [UP]: 5n * E8 }, 50n * E8), { [UP]: 'ab'.repeat(32) });
  await assert.rejects(run(bad, { tokenArg: 'UP', amountArg: '1', to: MINE }), /no longer runs the contract code.*Nothing was sent|Nothing was sent.*no longer runs/s);
  await assert.rejects(run(bad, { tokenArg: 'UP', amountArg: '1', to: MINE, dry: true }), /Guard/); // refused before the dry-run plan too
  assert.strictEqual(bad.sent.length, 0);
});

test('ab107: Guard off: a start token is sent only at the bot\'s own pin (or a hash accepted in config); --any-token does not skip it', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wd107-'));
  const h = 'cd'.repeat(32);
  const chain = guardOff(fakeChain({ [DRUGS]: 5n * E8 }, 50n * E8), { [DRUGS]: h });
  await assert.rejects(run(chain, { tokenArg: 'DRUGS', amountArg: '1', to: MINE, dataDir: dir, anyToken: true }), /never checked DRUGS/);
  fs.writeFileSync(path.join(dir, 'code-pins.json'), JSON.stringify({ since: 1, tokens: { [DRUGS]: { hash: h } } }));
  await run(chain, { tokenArg: 'DRUGS', amountArg: '1', to: MINE, dataDir: dir });
  assert.strictEqual(chain.sent.length, 1);
  fs.writeFileSync(path.join(dir, 'code-pins.json'), JSON.stringify({ since: 1, tokens: { [DRUGS]: { hash: 'ef'.repeat(32) } } }));
  await assert.rejects(run(chain, { tokenArg: 'DRUGS', amountArg: '1', to: MINE, dataDir: dir }), /no longer runs/);
  await run(chain, { tokenArg: 'DRUGS', amountArg: '1', to: MINE, dataDir: dir, accept: { [DRUGS]: h } });
  assert.strictEqual(chain.sent.length, 2);
});

test('ab107: an unreadable code or Guard read fails closed; KOIN and VHP need no check', async () => {
  const chain = fakeChain({ [UP]: 5n * E8, vhp: 5n * E8 }, 50n * E8);
  chain.guardActive = async () => { throw new Error('node down'); };
  chain.codeHash = async () => { throw new Error('node down'); };
  await assert.rejects(run(chain, { tokenArg: 'UP', amountArg: '1', to: MINE }), /could not read UP's contract code/);
  delete chain.codeHash;
  await assert.rejects(run(chain, { tokenArg: 'UP', amountArg: '1', to: MINE }), /could not read/);
  assert.strictEqual(chain.sent.length, 0);
  await run(chain, { tokenArg: 'VHP', amountArg: '1', to: MINE });
  assert.strictEqual(chain.sent.length, 1);
});

test('ab107: code that changes while you type the confirmation is caught before signing', async () => {
  const UPC = 'ad3776a10baeca82b244292daef4217fc09071e1faa920838f1d979c9ea223dc';
  const code = { [UP]: UPC };
  const chain = guardOff(fakeChain({ [UP]: 5n * E8 }, 50n * E8), code);
  await assert.rejects(run(chain, { tokenArg: 'UP', amountArg: '1', to: MINE, confirm: async () => { code[UP] = 'ab'.repeat(32); return true; } }), /no longer runs/);
  assert.strictEqual(chain.sent.length, 0);
});
