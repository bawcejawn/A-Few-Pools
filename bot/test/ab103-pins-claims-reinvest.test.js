// AB-103 (audit 2026-12-15): code pins are checked on every path that runs a token's code in a transaction the bot
// signs, not only loops: owner-fee claims (the batch and the pool-by-pool fallback) and fee reinvesting. A token whose
// code changed since it was pinned is left out; the other pools still go. (Fee conversion: audit-bot-tests/
// afp-bot.pins-feeconvert.test.js.)
const test = require('node:test');
const assert = require('node:assert');
const os = require('os');
const fs = require('fs');
const path = require('path');
const { Bot } = require('../src/bot');
const { ADDR } = require('../src/chain');
const { POOL_BUILDS } = require('../src/code-check'); // AB-205: our pool contract must run a reviewed build

const E8 = 100000000n;
const BOT = '1BotAddressxxxxxxxxxxxxxxxxxxxxxx';
const USDT = '12VoHz41a4HtfiyhTWbg9RXqGMRbYk6pXh';
const BAD = '1ChangedTokenxxxxxxxxxxxxxxxxxxxx'; // pinned earlier, its code changed since
const PINNED = 'a'.repeat(64), NOW = 'b'.repeat(64);
const notifier = { async send() { return true; }, dailyDue() { return null; } };

function mk(chainExtra) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ab103-'));
  fs.writeFileSync(path.join(dir, 'code-pins.json'), JSON.stringify({ since: Date.now() - 864e5 * 3, tokens: {
    [BAD]: { hash: PINNED, at: new Date(Date.now() - 864e5).toISOString(), clean: 9, trial: false },
    [USDT]: { hash: 'c'.repeat(64), at: new Date(Date.now() - 864e5).toISOString(), clean: 9, trial: false } } }));
  const sent = [];
  const chain = {
    lastHead: { height: 10 },
    async head() { return { height: 10 }; },
    async balance(t) { return 10000n * E8; },
    async mana() { return 10000n * E8; },
    async codeHash(t) { return t === BAD ? NOW : t === 'POOLC' ? POOL_BUILDS[0] : 'c'.repeat(64); },
    async feeSettings() { return { collector: BOT, fee_to: BOT }; },
    async claimOp(c, a, b, to) { return { claim: [a, b] }; },
    async approveOp(t, o, v, sp) { return { approve: [t, v] }; },
    async guardAllowanceOp(b, t, sp, to, v) { return { guard: [t, v] }; },
    async addLiquidityOp(...a) { return { add: a }; },
    async verify() { return { ok: true, sources: 3, bad: [] }; },
    async send(signer, ops) { sent.push(ops); return { id: '0xsent' + sent.length }; },
    ...chainExtra,
  };
  const bot = new Bot({ mode: 'live', rpc: [], producerAddress: '1DAHmrQJMAbn4FmMMrew78wPUizjVdbBrd', reserveKoin: 100, lowBalanceKoin: 150, pollMs: 3000, remotePause: false,
    vhp: { enabled: false }, loops: { enabled: false, starts: ['koin'], allowTokens: [] }, paper: { startKoin: 1000 },
    ownPools: { contract: 'POOLC', discover: false, pairs: [] }, fees: { compound: false } },
  { chain, dataDir: dir, notifier, signer: { getAddress: () => BOT }, stopFile: path.join(dir, 'STOP') });
  bot.address = BOT; bot.guardOn = true;
  bot.guardOffPoolOk = async () => true;
  return { bot, chain, sent };
}
const pools = () => [
  { tokenA: BAD, tokenB: ADDR.KOIN, feesA: 50n * E8, feesB: 1n * E8, reserveA: 1000n * E8, reserveB: 1000n * E8, totalShares: 1000n * E8 },
  { tokenA: ADDR.KOIN, tokenB: USDT, feesA: 300n * E8, feesB: 20n * E8, reserveA: 1000n * E8, reserveB: 100n * E8, totalShares: 1000n * E8 },
];
const claimed = sent => sent.flat().filter(o => o && o.claim).map(o => o.claim.join('/'));

test('AB-103: the fee claim batch leaves out a pool whose token changed its code; the others are claimed', async () => {
  const { bot, sent } = mk({ async ownFees() { return pools(); } });
  bot.lastFeeCheck = 0;
  await bot.feeCheck(() => 10);
  assert.deepStrictEqual(claimed(sent), [`${ADDR.KOIN}/${USDT}`]);
});

test('AB-103: the pool-by-pool fallback checks the pins too', async () => {
  let first = true;
  const { bot, chain, sent } = mk({ async ownFees() { return [...pools(), { tokenA: ADDR.KOIN, tokenB: ADDR.VHP, feesA: 5n * E8, feesB: 5n * E8 }]; } });
  const send = chain.send;
  chain.send = async (s, ops) => { if (first && ops.length > 1) { first = false; throw new Error('batch refused'); } return send(s, ops); };
  bot.lastFeeCheck = 0;
  await bot.feeCheck(() => 10);
  assert.ok(!claimed(sent).some(c => c.includes(BAD)), 'the changed token is never claimed: ' + claimed(sent));
  assert.ok(claimed(sent).includes(`${ADDR.KOIN}/${USDT}`));
});

test('AB-103: reinvesting signs nothing for a pool whose token changed its code; a healthy pool still gets its add', async () => {
  const { bot, sent } = mk({});
  bot.earned = 400n * E8;
  bot.addClaimed(BAD, 10n * E8); bot.addClaimed(USDT, 10n * E8);
  bot.priceNearAverage = async () => true; // not an AB-070 test
  const ps = pools().map(p => ({ ...p, feesA: 0n, feesB: 0n }));
  await bot.compound({ contract: 'POOLC' }, ps).catch(() => {});
  const adds = sent.flat().filter(o => o && o.add).map(o => [o.add[2], o.add[3]].join('/'));
  assert.ok(!adds.some(a => a.includes(BAD)), 'no add with the changed token: ' + adds);
  assert.deepStrictEqual(adds, [`${ADDR.KOIN}/${USDT}`]);
});
