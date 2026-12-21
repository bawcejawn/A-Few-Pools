// Escrow swap + Cross-chain swap pages (escrow.html, cross-chain.html), their fee (0.15% each side, at most $30), the offer board and the
// copied Koinos Tools code in kt/. Run: node --test tests/site/p2p-swaps.test.js
'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const vm = require('node:vm');
const { pathToFileURL } = require('node:url');

const ROOT = path.join(__dirname, '..', '..');
const read = (p) => fs.readFileSync(path.join(ROOT, p), 'utf8');
// The pages load the pinned koilib browser bundle first; load the same files here so kt/koilib-global.js works.
globalThis.window = globalThis;
globalThis.self = globalThis;
for (const f of ['vendor/long-5.3.2.js', 'vendor/koilib-10.0.0.min.js']) vm.runInThisContext(read(f));
const imp = (p) => import(pathToFileURL(path.join(ROOT, p)).href);
const FEE_TO = '17sSArs9dkLDbDjt9Vj3vjKz3Uw3o7pvQJ';
const KOIN = '19GYjDBVXU7keLbYvMLazsGQn3GTWHjHkK';
const VUSDT = '12VoHz41a4HtfiyhTWbg9RXqGMRbYk6pXh';
const JUNK = '1AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA'.slice(0, 34);
const ANN = '1NsQbH5AhQXgtSNg1ejpFqTi2hmCWz1eQS';
const BOB = '1DQzuCcTKacbs9GGScRTU1Hc8BsyARTPqe';

test('fee: 0.15% per side rounded down, never negative, $30 cap per swap', async () => {
  const f = await imp('js/p2p-fee.js');
  assert.strictEqual(f.SIDE_BPS, 15n);
  assert.strictEqual(f.CAP_USD, 30);
  assert.strictEqual(f.CLAIM_CAP_USD, 15);
  assert.strictEqual(f.feeOf(100000000n), 150000n);
  assert.strictEqual(f.feeOf(666n), 0n);
  assert.strictEqual(f.feeOf(-5n), 0n);
  assert.deepStrictEqual(Object.values(f.FEE_TOKENS).sort(), ['KOIN', 'UP', 'VHP', 'vETH', 'vUSDC', 'vUSDT']);
});

test('fee wallet comes from the site config and must be an address', async () => {
  const f = await imp('js/p2p-fee.js');
  assert.strictEqual(f.feeWallet({ feeTo: FEE_TO }), FEE_TO);
  assert.throws(() => f.feeWallet({ feeTo: '' }), /not set/);
  assert.throws(() => f.feeWallet({}), /not set/);
  assert.match(read('js/pools-config.js'), new RegExp(`feeTo:\\s*'${FEE_TO}'`));
});

const VHP = '12Y5vW6gk8GceH53YfRkRre2Rrcsgw7Naq';
const UP = '17t977jJZ7DYKPQsjqtStbpvmde1DditXW';
const VETH = '1Tf1QKv3gVYLjq34yURSHw5ErTYbFjqTG';
const E8 = 100000000n;
const usd = (fees) => fees.reduce((s, x) => s + x.usdMicro, 0n);

test('escrow take: the taker carries 0.15% of each side, in the same transaction, any token', async () => {
  const f = await imp('js/p2p-fee.js');
  // 1000 KOIN for 100 vUSDT: 1.5 KOIN + 0.15 vUSDT
  const both = f.escrowTakeFees({ giveToken: KOIN, giveAmount: 1000n * E8, getToken: VUSDT, getAmount: 100n * E8 }, BOB, FEE_TO);
  assert.deepStrictEqual(both.map((x) => [x.token, x.amount, x.side, x.from, x.to]), [[KOIN, 150000000n, 'receive', BOB, FEE_TO], [VUSDT, 15000000n, 'pay', BOB, FEE_TO]]);
  assert.strictEqual(usd(both), 150000n, 'only the stablecoin part has a dollar value: $0.15');
  // any token pays its own 0.15% (AB-108: no side carries the other's half, nothing depends on a price)
  const one = f.escrowTakeFees({ giveToken: JUNK, giveAmount: 5000n * E8, getToken: VUSDT, getAmount: 200n * E8 }, BOB, FEE_TO, { [JUNK]: { symbol: 'JNK', decimals: 8 } });
  assert.deepStrictEqual(one.map((x) => [x.token, x.amount, x.side, x.symbol]), [[JUNK, 750000000n, 'receive', 'JNK (1AAAAA…)'], [VUSDT, 30000000n, 'pay', 'vUSDT']]);
  assert.deepStrictEqual(f.escrowTakeFees({ giveToken: JUNK, giveAmount: 10000n, getToken: JUNK, getAmount: 20000n }, BOB, FEE_TO).map((x) => x.amount), [15n, 30n], 'junk for junk pays too');
  assert.deepStrictEqual(f.escrowTakeFees({ giveToken: KOIN, giveAmount: 100n, getToken: VUSDT, getAmount: 100n }, BOB, FEE_TO), [], 'fees that round to 0 are skipped');
  assert.deepStrictEqual(f.escrowTakeFees(null, BOB, FEE_TO), []);
  assert.deepStrictEqual(f.escrowTakeFees({ giveToken: KOIN, giveAmount: E8, getToken: VUSDT, getAmount: E8 }, 'not-an-address', FEE_TO), []);
});
test('escrow take: vUSDT and vUSDC at most 30 a side; every other token uncapped', async () => {
  const f = await imp('js/p2p-fee.js');
  const big = f.escrowTakeFees({ giveToken: VUSDT, giveAmount: 100000n * E8, getToken: KOIN, getAmount: 1000000n * E8 }, BOB, FEE_TO);
  assert.strictEqual(big.length, 2);
  assert.strictEqual(big[0].amount, 30n * E8, '30 vUSDT (0.15% would be 150)');
  assert.strictEqual(big[1].amount, 1500n * E8, '0.15% of the KOIN, no cap');
  const usdc = f.escrowTakeFees({ giveToken: JUNK, giveAmount: 1n, getToken: VUSDC_ID(), getAmount: 50000n * E8 }, BOB, FEE_TO);
  assert.deepStrictEqual(usdc.map((x) => x.amount), [30n * E8], 'vUSDC capped too (the 1-unit junk side rounds to 0)');
  assert.strictEqual(f.CAP_UNITS, 30n);
  assert.deepStrictEqual(Object.values(f.CAPPED).sort(), ['vUSDC', 'vUSDT']);
});function VUSDC_ID() { return '1N8iYrYEJdCVK1rhbqv3qZUzHcpoeKmFnj'; }

test('escrow take: no price is read, so a hard-to-price side never escapes the fee', async () => {
  const f = await imp('js/p2p-fee.js');
  // vETH, UP, and KOIN with no price anywhere: each still pays its 0.15%
  const eth = f.escrowTakeFees({ giveToken: VETH, giveAmount: 10n * E8, getToken: VUSDT, getAmount: 10n * E8 }, BOB, FEE_TO);
  assert.deepStrictEqual(eth.map((x) => [x.token, x.amount]), [[VETH, 1500000n], [VUSDT, 1500000n]]);
  const up = f.escrowTakeFees({ giveToken: KOIN, giveAmount: 1000n * E8, getToken: UP, getAmount: 5n * E8 }, BOB, FEE_TO);
  assert.deepStrictEqual(up.map((x) => [x.token, x.amount]), [[KOIN, 150000000n], [UP, 750000n]]);
  // usdMicro / pricesFrom stay for the cross-chain page
  assert.strictEqual(f.usdMicro(UP, { koinUsd: 0.1, koinPer: { [UP]: 20 } }), 2000000n);
  assert.strictEqual(f.usdMicro(VHP, { koinUsd: 0.1, koinPer: { [VHP]: 1.4 } }), 100000n);
  assert.strictEqual(f.usdMicro(VHP, { koinUsd: 0.1, koinPer: { [VHP]: 0.9 } }), 90000n);
  assert.strictEqual(f.usdMicro(VETH, { ethUsd: 3000 }), 3000000000n);
  assert.strictEqual(f.usdMicro(JUNK, { koinUsd: 1 }), 0n);
  assert.deepStrictEqual(f.pricesFrom({ price: 0.1, thin: true }), {});
  assert.deepStrictEqual(f.pricesFrom(null), {});
  const p = f.pricesFrom({ price: 0.1, ethUsd: 3000 }, { [UP]: { koin: 20, koinSide: 1000 }, [VHP]: { koin: 1, koinSide: 1 } });
  assert.deepStrictEqual(p, { koinUsd: 0.1, ethUsd: 3000, koinPer: { [UP]: 20 } }, 'a KOIN pool holding under $100 gives no rate');
});
test('cross-chain claim fee: 0.15% of the KOIN, at most $15, mainnet only, receiver only', async () => {
  const f = await imp('js/p2p-fee.js');
  const lock = { token: KOIN, amount: 20n * E8, receiver: ANN };
  assert.deepStrictEqual(f.claimFees(lock, BOB, FEE_TO, 'harbinger'), []);
  const small = f.claimFees(lock, ANN, FEE_TO, 'mainnet', { koinUsd: 0.1 });
  assert.deepStrictEqual(small.map((x) => [x.token, x.amount, x.from, x.to, x.symbol]), [[KOIN, 3000000n, ANN, FEE_TO, 'KOIN']]);
  const big = f.claimFees({ ...lock, amount: 1000000n * E8 }, ANN, FEE_TO, 'mainnet', { koinUsd: 0.1 });
  assert.strictEqual(big[0].amount, 150n * E8, '$15 of KOIN at $0.10');
  assert.deepStrictEqual(f.claimFees(lock, ANN, FEE_TO, 'mainnet', {}), [], 'no KOIN price: not charged');
  assert.throws(() => f.claimFees(lock, BOB, FEE_TO, 'mainnet'), /only the receiver/);
  assert.throws(() => f.claimFees({ ...lock, token: VUSDT }, ANN, FEE_TO, 'mainnet'), /Only KOIN/);
});

test('feeOperation: one transfer per fee, from the signer to the fee wallet', async () => {
  const b = await imp('js/p2p-board.js');
  const ops = await b.feeOperation([{ token: KOIN, amount: 5n, from: BOB, to: FEE_TO }, { token: VUSDT, amount: 7n, from: BOB, to: FEE_TO }]);
  assert.strictEqual(ops.length, 2);
  const { Contract, utils } = await imp('kt/koilib-global.js');
  for (const [i, [id, v]] of [[KOIN, '5'], [VUSDT, '7']].entries()) {
    assert.strictEqual(ops[i].call_contract.contract_id, id);
    const want = (await new Contract({ id, abi: utils.tokenAbi }).functions.transfer({ from: BOB, to: FEE_TO, value: v }, { onlyOperation: true })).operation;
    assert.deepStrictEqual(ops[i], JSON.parse(JSON.stringify(want)));
  }
  assert.deepStrictEqual(await b.feeOperation([]), []);
  assert.deepStrictEqual(await b.feeOperation(null), []);
});

test('readFeePrices: no KoinPrice or a failed read gives {} (only stablecoins get charged)', async () => {
  const b = await imp('js/p2p-board.js');
  const saved = globalThis.KoinPrice;
  try {
    globalThis.KoinPrice = { read: async () => { throw new Error('node down'); } };
    assert.deepStrictEqual(await b.readFeePrices({ call: async () => ({}) }), {});
  } finally { globalThis.KoinPrice = saved; }
});

test('fee words: both parts, the cap, and that network fees are the user\'s', async () => {
  const f = await imp('js/p2p-fee.js');
  const w = f.feeWords([{ amount: 150000000n, symbol: 'KOIN', decimals: 8 }, { amount: 15000000n, symbol: 'vUSDT', decimals: 8 }]);
  assert.match(w, /0\.15% from each side; at most 30 vUSDT or vUSDC a side, no cap on other tokens\): 1\.5 KOIN \+ 0\.15 vUSDT, in the same transaction/);
  assert.match(w, /You also pay your own network fee/);
  assert.match(f.feeWords([{ amount: 1500n, symbol: 'ABC', decimals: 3 }]), /: 1\.5 ABC,/, 'a token\'s own decimals');
  assert.match(f.feeWords([{ amount: 1500n, symbol: 'ABC' }]), /: 1500 smallest units of ABC,/, 'unknown decimals: never shown as if 8');
  assert.match(f.feeWords([]), /No A Few Pools fee[\s\S]*own network fee/);
});
test('pages and Terms: fees named, own network fees, prices loaded', () => {
  for (const page of ['escrow.html', 'cross-chain.html']) {
    const html = read(page);
    assert.match(html, /0\.15%/);
    assert.doesNotMatch(html, /0\.3%<\/strong> of a|takes <strong>0\.3%/);
    assert.match(html, /pays? their own network\s+fee/i);
    assert.match(html, /src="js\/koinprice\.js\?v=\d+"/);
    assert.ok(html.indexOf('js/koinprice.js') < html.indexOf('type="module"'), 'KoinPrice loads before the page module');
  }
  const terms = read('terms.html');
  assert.match(terms, /0\.15% from each side[\s\S]*at most <b>30 tokens<\/b>|0\.15% from each side[\s\S]*capped at <b>30 tokens<\/b>/);
  assert.match(terms, /Network fees are yours/);
});

test('kt escrow signing: Kondor\'s re-encoded operations pass only when the signed id is ours (Koinos Tools PR 113)', async () => {
  const e = await imp('kt/tools/escrow/src/escrow.js');
  const { Transaction } = await imp('kt/koilib-global.js');
  const ESC = '1AtomicxFzn5XbFpSbsW2D1xj4Vo291vE2';
  const operations = [{ call_contract: { contract_id: ESC, entry_point: 1, args: 'AAE' } }];
  const built = await Transaction.prepareTransaction({ header: { chain_id: 'EiBZK_GGVP0H_fXVAM3j6EAuz3-B-l3ejxRSewi7qIBfSA==', rc_limit: '1000', nonce: 'KAE=', payer: ANN }, operations: JSON.parse(JSON.stringify(operations)) });
  const target = { payer: ANN, operations };
  const kondor = { ...built, operations: [{ call_contract: { args: 'AAE=', entry_point: 1, contract_id: ESC } }], signatures: ['sig'] };
  const kept = await e.signedAsBuilt(kondor, target, { header: built.header });
  assert.deepStrictEqual(kept.operations, operations);
  const other = await Transaction.prepareTransaction({ header: { chain_id: built.header.chain_id, rc_limit: '1000', nonce: 'KAE=', payer: ANN }, operations: [{ call_contract: { contract_id: ESC, entry_point: 2, args: 'AAE' } }] });
  await assert.rejects(e.signedAsBuilt({ ...other, operations: kondor.operations, signatures: ['sig'] }, target, {}), /operations were changed/);
  assert.throws(() => e.checkWalletRc('2000', 1000n), /Mana limit/);
  assert.match(read('kt/tools/escrow/src/escrow.js'), /if \(transaction\.transaction\.id !== wantId\) throw/);
});

test('board: post arguments are checked for every kind', async () => {
  const b = await imp('js/p2p-board.js');
  assert.deepStrictEqual(b.KIND, { escrow: 1, crossChain: 2, message: 3 });
  const e = b.postArgs({ lister: ANN, kind: 1, refContract: KOIN, refId: 7n, note: 'hi', days: 30 });
  assert.deepStrictEqual(e, { lister: ANN, kind: 1, ref_contract: KOIN, ref_id: '7', note: 'hi', days: 30, fee: '100000000' });
  assert.throws(() => b.postArgs({ lister: ANN, kind: 1, refContract: '', refId: 7n, days: 3 }), /not an escrow deal/);
  assert.throws(() => b.postArgs({ lister: ANN, kind: 1, refContract: KOIN, refId: 7n, days: 31 }), /1 to 30 days/);
  assert.throws(() => b.postArgs({ lister: ANN, kind: 1, refContract: KOIN, refId: 7n, days: 0 }), /1 to 30 days/);
  assert.throws(() => b.postArgs({ lister: ANN, kind: 2, note: '', days: 3 }), /needs its offer/);
  assert.throws(() => b.postArgs({ lister: ANN, kind: 2, note: 'x'.repeat(1001), days: 3 }), /too long/);
  assert.strictEqual(b.postArgs({ lister: ANN, kind: 2, note: 'ask', days: 3 }).ref_id, '0');
  assert.throws(() => b.postArgs({ lister: ANN, kind: 3, note: 'link', refId: 0n, days: 3 }), /listing it answers/);
  assert.strictEqual(b.postArgs({ lister: ANN, kind: 3, note: 'link', refId: 4n, days: 3 }).ref_id, '4');
  assert.throws(() => b.postArgs({ lister: ANN, kind: 9, note: 'x', days: 3 }), /Unknown/);
  // the stackable fee (Carl 2026-12-08): 1 to 1000 vUSDT on a listing, always 0 on a message
  assert.strictEqual(b.postArgs({ lister: ANN, kind: 2, note: 'ask', days: 3, fee: 250000000n }).fee, '250000000');
  assert.throws(() => b.postArgs({ lister: ANN, kind: 2, note: 'ask', days: 3, fee: 99999999n }), /1 to 1000 vUSDT/);
  assert.throws(() => b.postArgs({ lister: ANN, kind: 1, refContract: KOIN, refId: 7n, days: 3, fee: 100000000001n }), /1 to 1000 vUSDT/);
  assert.throws(() => b.postArgs({ lister: ANN, kind: 2, note: 'ask', days: 3, fee: 'x' }), /1 to 1000 vUSDT/);
  assert.strictEqual(b.postArgs({ lister: ANN, kind: 3, note: 'link', refId: 4n, days: 3, fee: 5n }).fee, '0', 'a message is free');
});

test('board: the typed listing fee and the board order (highest paid first, equal ones oldest first)', async () => {
  const b = await imp('js/p2p-board.js');
  assert.strictEqual(b.parseListingFee(''), 100000000n);
  assert.strictEqual(b.parseListingFee('2'), 200000000n);
  assert.strictEqual(b.parseListingFee(' 1.5 '), 150000000n);
  assert.strictEqual(b.parseListingFee('1000'), 100000000000n);
  for (const bad of ['0.5', '1000.00000001', '-1', '1e3', 'abc', '1.123456789']) assert.throws(() => b.parseListingFee(bad), /listing fee/, bad);
  const L = (id, paid) => b.normalizeListing({ id: String(id), paid: String(paid) });
  const order = b.rankListings([L(1, 1e8), L(2, 1e8), L(3, 2e8), L(4, 1e8), L(5, 3e8), L(6, 2e8)]).map((l) => Number(l.id));
  assert.deepStrictEqual(order, [5, 3, 6, 1, 2, 4], '$3, then the $2 ones oldest first, then the $1 ones oldest first');
  assert.strictEqual(b.normalizeListing({}).paid, 0n);
});

test('board: reads the open list in pages of 20 up to its total, never lists twice, reports closed ones and an unread rest; replies and the inbox', async () => {
  const b = await imp('js/p2p-board.js');
  const DAY = 86_400_000;
  const now = 100 * DAY;
  // the open paid list holds 45 entries; 40 and 41 expired (not swept yet), 42 cancelled
  const L = (id) => ({ id: String(id), kind: id % 2 ? 2 : 1, created: String(now - DAY), expires: String(id === 40 || id === 41 ? now - 1 : now + DAY), cancelled: id === 42 });
  const ids = Array.from({ length: 45 }, (_, i) => i + 1);
  const calls = [];
  const pageRead = async (method, args) => {
    calls.push([method, args]);
    assert.strictEqual(args.limit, 20, 'pages of 20');
    const skip = Number(args.skip);
    return { result: { listings: ids.slice(skip, skip + 20).map(L), total: String(ids.length) } };
  };
  const r = await b.openListings({ now, read: pageRead, details: true });
  assert.deepStrictEqual(calls.map((c) => c[1].skip), ['0', '40', '20', '0'], 'the first page, then the last page down to the first again (AB-217)');
  assert.strictEqual(r.list.length, 42);
  assert.strictEqual(r.complete, true);
  assert.deepStrictEqual([...r.stale].sort(), [40n, 41n, 42n], 'closed ones are reported for prune');
  assert.ok(r.list.every((l) => b.isOpen(l, now)));
  calls.length = 0;
  const part = await b.openListings({ now, read: pageRead, pages: 1, details: true });
  assert.strictEqual(part.complete, false, 'only one page of three read');
  assert.strictEqual(calls.length, 1);
  // a cancel between two reads moves the last entry into the gap: shown once
  let n = 0;
  const shifted = await b.openListings({ now, read: async () => ({ result: { listings: (n++ === 0 ? ids.slice(0, 20) : [20, ...ids.slice(21, 39)]).map(L), total: '39' } }) });
  assert.strictEqual(new Set(shifted.map((l) => l.id)).size, shifted.length, 'nothing twice');
  n = 0;
  const moved = await b.openListings({ now, details: true, read: async (m, a) => ({ result: { listings: (n++ === 0 ? ids.slice(0, 20) : [20, ...ids.slice(21, 39)]).map(L), total: n === 1 ? '40' : '39' } }) });
  assert.strictEqual(moved.complete, false, 'the total changed between pages: maybe one was missed, say so');
  assert.match(read('js/escrow-page.js'), /if \(!state\.listingsComplete \|\| cut\) say\('deal-status', NOT_ALL_SHOWN\);/);
  assert.match(read('js/xchain-page.js'), /say\('board-status', read\.complete \? '' : NOT_ALL_SHOWN\);/);
  assert.strictEqual(shifted.length, 38);
  assert.strictEqual((await b.openListings({ now, kind: 1, read: pageRead })).every((l) => l.kind === 1), true);
  assert.strictEqual((await b.openListings({ now, read: async () => ({ result: {} }) })).length, 0, 'an empty board');
  // replies: only open ones; the inbox asks get_replies for each of my listings AND messages
  const msgs = { 5: [{ id: '30', kind: 3, ref_id: '5', note: 'offer', expires: String(now + DAY) }, { id: '29', kind: 3, ref_id: '5', note: 'old', expires: String(now - 1) }, { id: '28', kind: 3, ref_id: '5', note: 'gone', expires: String(now + DAY), cancelled: true }, { id: '27', kind: 3, ref_id: '6', note: 'not for 5', expires: String(now + DAY) }],
    9: [{ id: '31', kind: 3, ref_id: '9', note: 'reply', expires: String(now + DAY) }] };
  const asked = [];
  const rread = async (method, args) => { asked.push([method, args.id]); return { result: { listings: msgs[args.id] ?? [], total: String((msgs[args.id] ?? []).length) } }; };
  assert.deepStrictEqual((await b.replies({ id: 5n, now, read: rread })).map((m) => m.note), ['offer']);
  asked.length = 0;
  const mine = [{ id: 5n, kind: 2 }, { id: 9n, kind: 3 }];
  const box = await b.inbox({ mine, now, read: rread });
  assert.deepStrictEqual(asked, [['get_replies', '5'], ['get_replies', '9']], 'one read per listing or message of mine');
  assert.deepStrictEqual(box.list.map((m) => m.note), ['offer', 'reply']);
  assert.strictEqual(box.complete, true);
  assert.deepStrictEqual((await b.inbox({ mine, now, read: rread, keep: (m) => m.note === 'reply' })).list.map((m) => m.note), ['reply']);
  assert.match(read('js/xchain-page.js'), /const \{ list: inbox, complete \} = await readInbox\(\{ provider: boardProvider\(\), address, mine, now, keep: \(m\) => LINK_NOTE\.test\(m\.note\) \}\)/);
  // AB-076: free messages flood listing 7 past what is read: the inbox says it is incomplete and the page says so
  const flood = [];
  for (let i = 1; i <= 259; i++) flood.push({ id: String(i + 100), lister: `1Spam${i}`, kind: 3, ref_id: '7', note: '?offer=AAAA', expires: String(now + DAY) });
  flood.push({ id: '1000', lister: '1RealTaker', kind: 3, ref_id: '7', note: '?offer=REAL', expires: String(now + DAY) });
  const fread = async (method, args) => ({ result: { total: String(flood.length), listings: flood.slice(Number(args.skip), Number(args.skip) + Number(args.limit)) } });
  const flooded = await b.inbox({ mine: [{ id: 7n, kind: 2 }], now, read: fread });
  // AB-129: a flooded list is then read in full: the real reply is shown and the inbox is complete
  assert.ok(flooded.list.some((m) => m.id === 1000n), 'the real reply is shown');
  assert.strictEqual(flooded.complete, true);
  // past ALL_REPLY_PAGES pages (10,000 messages) the inbox still says it is incomplete, and the page says so
  for (let i = 260; i <= b.ALL_REPLY_PAGES * 20 + 20; i++) flood.push({ id: String(i + 100000), lister: `1Spam${i}`, kind: 3, ref_id: '7', note: '?offer=AAAA', expires: String(now + DAY) });
  assert.strictEqual((await b.inbox({ mine: [{ id: 7n, kind: 2 }], now, read: fread })).complete, false);
  assert.match(read('js/xchain-page.js'), /say\('board-status', complete \? '' : NOT_ALL_SHOWN, complete \? undefined : 'bad'\)/);
});

test('board view: filter by coin (every typed word), order by listing fee or newest', async () => {
  const b = await imp('js/p2p-board.js');
  const it = (id, paid, text) => ({ l: { id: BigInt(id), paid: BigInt(paid) }, text });
  const items = [it(1, 1, 'Gives 10 KOIN on Koinos → Wants 5 USDC on Base'), it(2, 3, 'Gives 0.01 ETH on Base → Wants 30 KOIN on Koinos'), it(3, 1, 'Gives 100 VHP on Koinos → Wants 0.02 ETH on Ethereum'), it(4, 3, 'Gives 2 vUSDT → Wants 8 KOIN')];
  const ids = (v) => v.map((x) => Number(x.l.id));
  assert.deepStrictEqual(ids(b.boardView(items)), [2, 4, 1, 3], 'highest paid first, equal oldest first');
  assert.deepStrictEqual(ids(b.boardView(items, { sort: 'new' })), [4, 3, 2, 1]);
  assert.deepStrictEqual(ids(b.boardView(items, { filter: 'vhp' })), [3]);
  assert.deepStrictEqual(ids(b.boardView(items, { filter: 'koin' })), [2, 4, 1, 3], 'a word anywhere on the card (Koinos too)');
  assert.deepStrictEqual(ids(b.boardView(items, { filter: 'eth base' })), [2], 'every word must match');
  assert.deepStrictEqual(ids(b.boardView(items, { filter: 'USDC', sort: 'new' })), [1]);
  assert.deepStrictEqual(b.boardView(items, { filter: 'nothing' }), []);
  assert.match(read('cross-chain.html'), /id="board-filter"[\s\S]*id="board-sort"/);
  assert.match(read('escrow.html'), /id="board-sort"/);
});

test('board: the approve before a post is for exactly what the board will take', async () => {
  const b = await imp('js/p2p-board.js');
  const MIN = 100000000n;
  assert.strictEqual(b.feeToPay({ kind: 1, fee: '0' }, MIN), MIN, 'fee 0 = the minimum');
  assert.strictEqual(b.feeToPay({ kind: 2, fee: '250000000' }, MIN), 250000000n, 'the chosen 2.5 vUSDT');
  assert.strictEqual(b.feeToPay({ kind: 2, fee: String(1000n * MIN) }, MIN), 1000n * MIN);
  assert.throws(() => b.feeToPay({ kind: 2, fee: String(MIN - 1n) }, MIN), /outside/);
  assert.throws(() => b.feeToPay({ kind: 1, fee: String(1000n * MIN + 1n) }, MIN), /outside/);
  assert.throws(() => b.feeToPay({ kind: 2, fee: '0' }, 0n), /not set up/);
  assert.strictEqual(b.feeToPay({ kind: 3, fee: '0' }, MIN), 0n);
  assert.throws(() => b.feeToPay({ kind: 3, fee: '1' }, MIN), /free/);
  // sendBoardAction approves exactly feeToPay's amount, and checks messages the same way
  const src = read('js/p2p-board.js');
  assert.match(src, /const pay = feeToPay\(args, feeAmount\);\s*if \(await hasAllowances\(provider, feeToken\)\) ops\.push\(await approveOperation\(feeToken, me, address, pay\)\);/);
  assert.match(src, /\} else feeToPay\(args, 0n\);/);
  // the page's postArgs + feeToPay agree with the contract for every typed fee
  for (const t of ['', '1', '2.5', '1000']) {
    const args = b.postArgs({ lister: ANN, kind: 2, note: 'ask', days: 3, fee: b.parseListingFee(t) });
    assert.strictEqual(b.feeToPay(args, MIN), b.parseListingFee(t), t);
  }
});

test('board: the fee is one token transfer from the payer to the fee wallet', async () => {
  const b = await imp('js/p2p-board.js');
  const ops = await b.feeOperation({ token: VUSDT, amount: 600000n, from: BOB, to: FEE_TO });
  assert.strictEqual(ops.length, 1);
  assert.strictEqual(ops[0].call_contract.contract_id, VUSDT);
  assert.strictEqual(ops[0].call_contract.entry_point, 0x27f576ca);
  assert.deepStrictEqual(await b.feeOperation(null), []);
});

test('board: open means not cancelled and not expired', async () => {
  const b = await imp('js/p2p-board.js');
  const l = b.normalizeListing({ id: '3', lister: ANN, kind: 2, note: 'n', created: '10', expires: '100' });
  assert.strictEqual(l.id, 3n);
  assert.ok(b.isOpen(l, 50n));
  assert.ok(!b.isOpen(l, 100n));
  assert.ok(!b.isOpen({ ...l, cancelled: true }, 50n));
});

test('board: the page ABI and wasm pin match the contract build', async () => {
  const b = await imp('js/p2p-board.js');
  const wasm = fs.readFileSync(path.join(ROOT, 'contracts/offers/build/release/offers.wasm'));
  assert.strictEqual(crypto.createHash('sha256').update(wasm).digest('hex'), b.OFFERS_WASM_SHA256);
  const ctx = { window: {} };
  vm.runInNewContext(read('js/offersabi.js'), ctx);
  assert.deepStrictEqual(JSON.parse(JSON.stringify(ctx.window.OFFERS_ABI)), JSON.parse(read('contracts/offers/build/offers-abi.json')));
  const src = read('contracts/offers/assembly/Offers.ts');
  assert.match(src, /authorize[\s\S]*return new authority\.authorize_result\(false\)|authorize_result\(false\)/, 'nobody can upgrade or spend as the board');
});

test('site config: each contract is on only once Carl uploaded it and a PR filled its address', () => {
  const ctx = { window: {} };
  vm.runInNewContext(read('js/pools-config.js'), ctx);
  const c = ctx.window.POOLS_CONFIG;
  // escrow uploaded 2026-12-06, read back from mainnet: code 00792685...8ad3 (koinos-tools-escrow/1), all three flags on
  assert.strictEqual(c.escrow, '1JdWbd5SrK4rkmqNABubLr4q8JPbpq5vhJ');
  assert.match(read('kt/tools/escrow/src/escrow.js'), /'00792685493a145c3cf2b9362105662f1a64f1a96c417ec0de7599c1f5938ad3'/, 'the page accepts only that code');
  assert.strictEqual(c.offers, '');
  assert.strictEqual(c.crossChain.mainnet, false);
  assert.deepStrictEqual(JSON.parse(JSON.stringify(c.crossChain.deployments)), {});
});

test('kt/: every copied file keeps the MIT notice, and the LICENSE is there', () => {
  assert.match(read('kt/LICENSE'), /MIT License/);
  const walk = (d) => fs.readdirSync(path.join(ROOT, d), { withFileTypes: true })
    .flatMap((e) => e.isDirectory() ? walk(`${d}/${e.name}`) : [`${d}/${e.name}`]);
  const files = walk('kt').filter((f) => f.endsWith('.js'));
  assert.ok(files.length >= 20, `found ${files.length}`);
  for (const f of files) {
    assert.match(read(f), /Copied from Koinos Tools \(github\.com\/bawcejawn\/Koinos-Tools, MIT licence, see kt\/LICENSE\)/, f);
    assert.doesNotMatch(read(f), /^\s*(import|export)[^;\n]*from ['"]koilib['"]/m, `${f}: bare koilib import would not load in a browser`);
  }
});

// Koinos Tools 6c0315f (AB-163/AB-164/AB-189): the A Few Pools fee on an escrow take and on a Koinos swap claim is
// taken INSIDE our contracts (afp-escrow/1 get_take_fees, afp-htlc/1 at the claim). Nothing adds a fee of its own on
// top any more: that would make the taker or receiver pay twice.
test('fees are taken by the contracts, never added by the page (escrow take, Koinos claim)', async () => {
  for (const f of ['kt/tools/escrow/src/escrow.js', 'kt/tools/cross-chain-swap/src/koinos.js', 'kt/tools/cross-chain-swap/src/claim.js', 'js/escrow-page.js', 'js/xchain-page.js']) {
    assert.doesNotMatch(read(f), /extraOperations/, `${f}: no extra fee operations`);
  }
  const esc = read('js/escrow-page.js');
  assert.doesNotMatch(esc, /escrowTakeFees|feeOperation/);
  assert.match(esc, /readTakeFees\(\{ provider: provider\(ctx\.net\), address: ctx\.escrow, id: deal\.id, taker: viewer \}\)/);
  assert.match(esc, /takeFeeLines\(deal, fees, metas\)/);
  assert.match(esc, /expect: action === 'take' && ctx\.takeFees \? \{ \.\.\.deal, feeGive: ctx\.takeFees\.feeGive, feeGet: ctx\.takeFees\.feeGet \} : deal/);
  const xc = read('js/xchain-page.js');
  assert.doesNotMatch(xc, /claimFees|feeOperation/);
  assert.match(xc, /action: 'lock',\n\s*args: \{ sender, receiver, token, amount, hashlock, deadline \}, chain, fees: koinosLockFees\(\),/);
  assert.match(xc, /const koinosLockFees = \(\) => \(\{ feeTo: feeWallet\(\), feeBps: KOINOS_LOCK_FEE_BPS \}\);/);
  assert.match(xc, /const KOINOS_LOCK_FEE_BPS = 15;/);
  // our swap lock is the FIRST known build; Koinos Tools' own build stays TEMPLATE_SHA256 (the last one)
  const k = await imp('kt/tools/cross-chain-swap/src/koinos.js');
  const shas = Object.keys(k.TEMPLATE_CODE);
  assert.strictEqual(shas[0], '5da982e105ecb79e4e36c27ce55a2bcab8e9de171e76bcdb77415095e8b212e3');
  assert.strictEqual(k.TEMPLATE_CODE[shas[0]], 'afp-htlc/1');
  assert.notStrictEqual(k.TEMPLATE_SHA256, shas[0]);
  assert.deepStrictEqual([...k.MAINNET_TEMPLATES], ['afp-htlc/1']);
  assert.match(read('kt/tools/cross-chain-swap/src/chains.js'), /19GYjDBVXU7keLbYvMLazsGQn3GTWHjHkK/);
});

// AB-110 (Koinos Tools 6c0315f): the taker locks only for a maker's lock in a final block on both nodes
test('cross-chain taker: no lock until the maker\'s lock is final on both nodes', () => {
  const xc = read('js/xchain-page.js');
  const take = xc.slice(xc.indexOf('    take: async () => {'), xc.indexOf("    'claim-want': async"));
  const fin = take.indexOf('finalityProblem(fresh, await finalOnBoth(s.give))');
  assert.ok(fin > 0, 'the take checks finality');
  assert.ok(fin < take.indexOf('await lockOn('), 'before anything is locked');
  assert.match(xc, /const finalOn = \(chain\) => \(chain\.kind === 'koinos' \? koinosFinalNow\(kProvider\(chain\.rpc\)\) : evmFinalNow\(chain\.rpc\)\);/);
  assert.match(xc, /return bothFinal\(await finalOn\(chain\), second \? await finalOn\(\{ \.\.\.chain, rpc: second \}\) : undefined\);/);
});

// Koinos Tools 6c0315f (AB-165): our upgradeable escrow is trusted only through UPGRADEABLE_ESCROWS, which kt/ fills
// from POOLS_CONFIG.escrowUpgradeable (empty until Carl uploads it and a reviewed PR lists it)
test('upgradeable escrows come from pools-config, only well-formed entries, empty today', async () => {
  const url = pathToFileURL(path.join(ROOT, 'kt/tools/escrow/src/escrow.js')).href;
  const load = async (escrowUpgradeable, tag) => {
    globalThis.POOLS_CONFIG = { escrowUpgradeable, feeTo: ANN };
    try { return (await import(`${url}?up-${tag}`)).UPGRADEABLE_ESCROWS; } finally { delete globalThis.POOLS_CONFIG; }
  };
  const ctx = { window: {} };
  vm.runInNewContext(read('js/pools-config.js'), ctx);
  const live = ctx.window.POOLS_CONFIG.escrowUpgradeable;
  assert.ok(live === undefined || ((live.mainnet ?? []).length === 0 && (live.test ?? []).length === 0), 'no upgradeable escrow is listed yet');
  assert.deepStrictEqual(JSON.parse(JSON.stringify(await load(undefined, 'none'))), { mainnet: [], test: [] });
  const got = await load({
    // kept: only the first (address, owner, feeTo = the site's fee wallet); no feeTo, another feeTo, no address, a bad address: dropped
    mainnet: [{ address: BOB, owner: ANN, feeTo: ANN }, { address: BOB, owner: ANN }, { address: BOB, owner: ANN, feeTo: BOB }, { owner: ANN, feeTo: ANN }, { address: 'x', owner: ANN, feeTo: ANN }, { address: BOB, owner: ANN, feeTo: 'nope' }, null],
    test: [{ owner: ANN }, { address: BOB, owner: 'bad' }],
  }, 'mixed');
  assert.deepStrictEqual(JSON.parse(JSON.stringify(got)), { mainnet: [{ address: BOB, owner: ANN, feeTo: ANN }], test: [{ owner: ANN }] });
  assert.ok(Object.isFrozen(got) && Object.isFrozen(got.mainnet) && Object.isFrozen(got.mainnet[0]));
});

for (const page of ['escrow.html', 'cross-chain.html']) {
  test(`${page}: pinned libraries, no inline scripts, ignores ?ref=book`, () => {
    const html = read(page);
    for (const v of ['vendor/long-5.3.2.js', 'vendor/koilib-10.0.0.min.js', 'vendor/kondor-js-1.3.0.min.js']) {
      assert.ok(html.includes(`src="${v}"`), `${page} loads ${v}`);
      assert.match(read('vendor/SHA256SUMS'), new RegExp(v.replace('vendor/', '').replace(/\./g, '\\.')));
    }
    assert.doesNotMatch(html, /<script(?![^>]*\bsrc=)[^>]*>/, 'no inline scripts (the CSP blocks them)');
    assert.match(html, /Content-Security-Policy/);
    assert.match(html, /src="js\/terms-gate\.js\?v=\d+"/, 'the Terms of Use gate is loaded');
    const js = read(page === 'escrow.html' ? 'js/escrow-page.js' : 'js/xchain-page.js');
    assert.doesNotMatch(js, /get\(['"]ref['"]\)/, 'the page never reads ?ref');
    // every wallet connect asks for the Terms; every send checks them first
    const connects = page === 'escrow.html' ? 1 : 2;
    assert.strictEqual((js.match(/await termsAgreed\('connect'\)/g) || []).length, connects);
    const sends = (js.match(/await (sendEscrowAction|sendBoardAction|sendKoinosAction|sendEvmTx|claimSwap)\(|return (claimSwap|sendBoardAction)\(/g) || []).length;
    assert.ok(sends > 0);
    assert.ok((js.match(/await termsAgreed\('beforeSend'\)/g) || []).length >= (page === 'escrow.html' ? 3 : 4));
  });
}

test('menus list both pages (site + phone app)', () => {
  for (const f of ['js/site-nav.js', 'js/app.js']) {
    const s = read(f);
    assert.ok(s.includes("'escrow.html'") && s.includes("'cross-chain.html'"), f);
  }
});

test('escrow on mainnet: only the escrow in pools-config, and none yet means nothing is sent', async () => {
  const e = await imp('kt/tools/escrow/src/escrow.js');
  assert.strictEqual(e.DEPLOYMENTS.mainnet, null, 'POOLS_CONFIG.escrow is empty');
  const provider = { getChainId: async () => e.MAINNET_CHAIN_ID };
  const signer = { getAddress: () => ANN };
  await assert.rejects(e.sendEscrowAction({ provider, nodeUrl: 'https://api.koinos.io', signer, escrow: BOB, network: 'mainnet', action: 'cancel', id: 1n }), /not live yet\. Nothing was sent/);
  const page = read('js/escrow-page.js');
  assert.match(page, /if \(\$\('network'\)\.value === 'mainnet'\) \{\s*if \(!DEPLOYMENTS\.mainnet\) throw/);
  assert.match(page, /params\.get\('escrow'\) \?\? ''\) && \$\('network'\)\.value !== 'mainnet'\)/, 'a link can not swap in another escrow on mainnet');
});

test('escrow on mainnet: only the pinned live escrow, even when pools-config names another; checked before the node is asked', async () => {
  const PIN = '1JdWbd5SrK4rkmqNABubLr4q8JPbpq5vhJ';
  const url = pathToFileURL(path.join(ROOT, 'kt/tools/escrow/src/escrow.js')).href;
  const load = async (escrow, tag) => {
    globalThis.POOLS_CONFIG = { escrow };
    try { return await import(`${url}?${tag}`); } finally { delete globalThis.POOLS_CONFIG; }
  };
  const e = await load(PIN, 'pinned');
  assert.strictEqual(e.PINNED_MAINNET_ESCROW, PIN);
  assert.strictEqual(e.DEPLOYMENTS.mainnet, PIN);
  assert.strictEqual((await load(BOB, 'other')).DEPLOYMENTS.mainnet, null, 'a config naming any other escrow switches mainnet off');
  assert.strictEqual(e.escrowNotAllowed('mainnet', PIN), '');
  assert.match(e.escrowNotAllowed('mainnet', BOB), /only the A Few Pools escrow 1JdWbd5SrK4rkmqNABubLr4q8JPbpq5vhJ/);
  assert.strictEqual(e.escrowNotAllowed('test', BOB), '', 'test chains take any address');
  let asked = 0;
  const provider = { getChainId: async () => { asked++; return e.MAINNET_CHAIN_ID; }, call: async () => { asked++; return {}; } };
  const signer = { getAddress: () => ANN };
  const r = await e.readEscrow({ nodeUrl: 'https://api.koinos.io', provider, address: BOB, network: 'mainnet' });
  assert.strictEqual(r.ok, false);
  for (const action of ['create', 'take', 'cancel']) {
    await assert.rejects(e.sendEscrowAction({ provider, nodeUrl: 'https://api.koinos.io', signer, escrow: BOB, network: 'mainnet', action, id: 1n }), /only the A Few Pools escrow.*Nothing was sent/);
  }
  assert.strictEqual(asked, 0, 'nothing is read from a look-alike escrow');
  // AB-146(5): no mainnet escrow upload path at all (Koinos Tools refuses it; our own upload change is gone)
  await assert.rejects(e.deployEscrow({ provider, nodeUrl: 'https://api.koinos.io', signer, bytecode: new Uint8Array([0]), network: 'mainnet' }), /On Koinos mainnet only the shared escrow is used, so this page does not put a new one there\. Nothing was sent/);
  assert.strictEqual(e.readNewMainnetEscrow, undefined, 'the read-back for a new mainnet upload is gone too');
  // the live config names exactly the pinned escrow, and the page passes the network to every escrow read
  const ctx = { window: {} };
  vm.runInNewContext(read('js/pools-config.js'), ctx);
  assert.strictEqual(ctx.window.POOLS_CONFIG.escrow, PIN);
  const page = read('js/escrow-page.js');
  for (const m of page.matchAll(/readEscrow\(\{[^}]*\}/g)) assert.match(m[0], /network: net\.network/, m[0]);
  assert.match(page, /function escrowAddress\(\) \{[\s\S]{0,200}if \(\$\('network'\)\.value === 'mainnet'\) \{\s*if \(!DEPLOYMENTS\.mainnet\) throw[^\n]*\n\s*return DEPLOYMENTS\.mainnet;/);
  assert.match(page, /\$\('escrow'\)\.readOnly = true;/);
  // a test pick on a node that is really mainnet (?rpc=https://api.koinos.io&escrow=<copy>): refused too
  const onMain = { getChainId: async () => e.MAINNET_CHAIN_ID };
  assert.match((await e.readEscrow({ nodeUrl: 'https://api.koinos.io', provider: onMain, address: BOB, network: 'test' })).reason, /This node is Koinos mainnet, but a test network was picked\./);
});

test('board: only the maker\'s own listing counts for an escrow deal; a reply offer must match the listing', () => {
  const page = read('js/escrow-page.js');
  assert.match(page, /state\.listings\[`\$\{ctx\.escrow\}\|\$\{deal\.id\}\|\$\{deal\.maker\}`\]/);
  const x = read('js/xchain-page.js');
  assert.match(x, /state\.expectAsk\.link === \$\('link'\)\.value\) checkAgainstAsk\(/);
  const h = x.slice(x.indexOf("$('open').addEventListener"));
  assert.ok(h.indexOf('checkAgainstAsk(state.expectAsk') > 0 && h.indexOf('checkAgainstAsk(state.expectAsk') < h.indexOf('await openSwap('), 'checked before anything is opened');
});

test('no mainnet fees before the Terms of Use name them', () => {
  const ctx = { window: {} };
  vm.runInNewContext(read('js/pools-config.js'), ctx);
  const c = ctx.window.POOLS_CONFIG;
  const on = !!c.escrow || !!c.offers || c.crossChain.mainnet === true;
  if (!on) return;
  const terms = read('terms.html');
  assert.match(terms, /Escrow swap[\s\S]*0\.15% from each side[\s\S]*30 tokens<\/b> when it is a stablecoin/, 'terms.html must describe the Escrow / Cross-chain swap fee');
  assert.match(terms, /listing[\s\S]*1 vUSDT/i, 'terms.html must describe the 1 vUSDT listing fee');
});

test('kt/ cross-chain code matches the contracts the Koinos Tools page uploads today (AB-115 builds, kt/SOURCE)', () => {
  const evm = read('kt/tools/cross-chain-swap/src/evm.js');
  assert.match(evm, /'5c01cd3fbf6645296c53c90d707a186708a7a385c70e05191dfe67fafa2f1fd3': 'koinos-tools-htlc\/4'/, 'the EVM swap contract fingerprint Koinos Tools deploys now (AB-149 one lock per hashlock, AB-152 PaidShort)');
  assert.doesNotMatch(evm, /826b3c6051225694|c8bfa90574b673ff/, 'the 9 Dec builds are no longer accepted (never deployed)');
  assert.doesNotMatch(evm, /627e951e1e29ba0d|c3388ebc8482d4d1/, 'the builds before AB-115 are no longer accepted (never deployed)');
  assert.doesNotMatch(evm, /b8c3f4890bc62641|adaa370fd2464cfc/, 'the builds without the lock-number bound are no longer accepted (never deployed)');
  assert.match(read('kt/tools/cross-chain-swap/src/koinos.js'), /'7dbb7614a677e1cfc0512f2e876a3d5f4fbf0bbd8f93358e2cedd8ae415a2ee9': TEMPLATE,/, 'Koinos lock contract (AB-113 busy lock, AB-115 refund_to, 11 Dec audit fixes)');
  assert.doesNotMatch(read('kt/tools/cross-chain-swap/src/koinos.js'), /5fe30faa1173f8a8|4d0cd46105e7417d/, 'the build before the 9 Dec fixes is no longer accepted (never deployed)');
  assert.doesNotMatch(evm, /90e1c0ab52c00e47/, 'the old EVM build is no longer accepted');
  assert.match(evm, /export const PAY_CHECK_GAS = PAY_GAS \/ 2n \+ 21_000n;/);
  const k = read('kt/tools/cross-chain-swap/src/koinos.js');
  assert.match(k, /assertListedLockToken\(chain, l\);(?:\s*if \(action === '(?:refund_to|claim_to)'\) \{[^}]*\})*\s*await check\(l/, 'the token is checked before anything else (refund_to and claim_to only add their own checks)');
  assert.match(read('kt/tools/cross-chain-swap/src/claim.js'), /gas: PAY_CHECK_GAS/);
});

test('escrow page: one wallet button (the top one), connects in place, never the escrow\'s own account', () => {
  const html = read('escrow.html');
  assert.doesNotMatch(html, /id="connect"|id="wallet"/, 'no second Connect button or wallet list on the page');
  assert.match(html, /id="who"/);
  assert.match(html, /not professionally audited: start with small amounts/);
  assert.match(html, /You pay your own network fee \(Mana/);
  const js = read('js/escrow-page.js');
  assert.match(js, /window\.AFP_CONNECT = \(kind\) => connectHere\(kind === 'add'\)/);
  assert.match(js, /if \(w === DEPLOYMENTS\.mainnet\) throw new Error\('That is the escrow\\'s own account/);
  assert.match(js, /localStorage\.getItem\('kc-wallet'\)/);
  const nav = read('js/site-nav.js');
  assert.match(nav, /if \(kind && !homeHere && !vhpHere && here_\(kind\)\) return window\.AFP_CONNECT\(kind\)/);
  assert.match(nav, /window\.AFP_CONNECT\.kinds\.includes\(kind\)/, 'a page gets only the kinds it lists');
  assert.match(js, /window\.AFP_CONNECT\.kinds = \['kondor', 'add'\];/, 'the Koinos escrow takes Kondor only (js/escrow-evm.js adds MetaMask for Base and Ethereum)');
});


test('cross-chain page: the top wallet button connects Kondor and MetaMask in place; no own connect buttons', () => {
  const html = read('cross-chain.html');
  assert.doesNotMatch(html, /id="connect-kondor"|id="connect-evm"|id="koinos-wallet"/);
  const js = read('js/xchain-page.js');
  assert.match(js, /window\.AFP_CONNECT = async \(kind\) =>/);
  assert.match(js, /if \(kind === 'mm'\) await connectEvm\(\)/);
  assert.match(js, /new CustomEvent\('afp:eth', \{ detail: \{ address: state\.evm \} \}\)/, 'the top button shows the MetaMask account');
  assert.doesNotMatch(js, /koinos-wallet/);
});

test('cross-chain page: wallet switch and safety check', () => {
  const js = read('js/xchain-page.js');
  assert.match(js, /window\.AFP_CONNECT\.kinds = \['kondor', 'add', 'mm', 'mm-off'\];/);
  // the taker's "the maker's lock pays one of my wallets" check: only accounts Kondor shared in this visit
  assert.match(js, /if \(chain\.kind === 'koinos'\) return state\.shared\.has\(address\);/);
  assert.match(js, /for \(const a of got\) state\.shared\.add\(a\.address\);/);
  assert.doesNotMatch(js.slice(js.indexOf('function isMine'), js.indexOf('function isMine') + 400), /knownAccounts/);
  assert.match(js, /localStorage\.setItem\('kc-wallet', address\)/, 'a connect here is remembered for every page');
  assert.match(js, /accountsChanged', \(\) => \{ state\.evm = ''; ethGone\(\);/, 'a MetaMask switch frees the top button');
  assert.match(js, /state\.kWallet = a; showWallets\(\); formChanged\(\);/, 'a switch hides the old swap backup');
});

test('cross-chain, the other chain: 0.15% to that chain\'s fee wallet, at most $15, mainnet only, USDC/ETH priced', async () => {
  const f = await imp('js/p2p-fee.js');
  const base = { network: 'mainnet', symbol: 'ETH', tokens: { USDC: '0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913' } };
  const USDC = '0x833589fcd6edb6e08f4c7c32d4f71b54bda02913';
  const N = '0x0000000000000000000000000000000000000000';
  assert.strictEqual(f.evmLockFee({ chain: base, token: USDC, amount: 1000n * 10n ** 6n, decimals: 6 }), 1500000n, '0.15% of 1,000 USDC = 1.5 USDC');
  assert.strictEqual(f.evmLockFee({ chain: base, token: USDC, amount: 100000n * 10n ** 6n, decimals: 6 }), 15n * 10n ** 6n, 'capped at $15');
  assert.strictEqual(f.evmLockFee({ chain: base, token: N, amount: 10n ** 18n, decimals: 18 }, { ethUsd: 3000 }), 15n * 10n ** 14n, '0.15% of 1 ETH');
  assert.strictEqual(f.evmLockFee({ chain: base, token: N, amount: 10n ** 20n, decimals: 18 }, { ethUsd: 3000 }), 5n * 10n ** 15n, '$15 of ETH at $3,000');
  assert.strictEqual(f.evmLockFee({ chain: base, token: N, amount: 10n ** 18n, decimals: 18 }, {}), 0n, 'no ETH price: not charged');
  assert.strictEqual(f.evmLockFee({ chain: { ...base, network: 'test' }, token: USDC, amount: 10n ** 9n, decimals: 6 }), 0n, 'test networks: no fee');
  assert.strictEqual(f.evmLockFee({ chain: { ...base, symbol: 'BNB' }, token: N, amount: 10n ** 18n, decimals: 18 }, { ethUsd: 3000 }), 0n, 'a coin with no price here');
  const maxEvm = (a) => (a * 15n) / 10000n;
  for (const a of [1n, 666n, 667n, 10n ** 6n, 12345678901n]) assert.ok(f.evmLockFee({ chain: base, token: USDC, amount: a, decimals: 6 }) <= maxEvm(a), 'never over what the contract allows');
  assert.throws(() => f.evmFeeWallet('evm-8453', { crossChain: { feeTo: {} } }), /fee wallet is not set/);
  assert.strictEqual(f.evmFeeWallet('evm-8453', { crossChain: { feeTo: { 'evm-8453': '0xa7EDEaD00cA59C8Ef6c83Db9A328c5Af985B52Cb' } } }), '0xa7EDEaD00cA59C8Ef6c83Db9A328c5Af985B52Cb');
  const js = read('js/xchain-page.js');
  assert.match(js, /isMainnet\(chain\) && \(!r\.fee \|\| !sameAddress\(r\.feeTo, evmFeeWallet\(chain\.key\)\)\)/, 'mainnet: only our fee contract paying the configured wallet');
  assert.match(js, /buildEvmLock\(contract, \{ receiver, token, amount, hashlock, deadlineMs: deadline, fee \}\)/);
  assert.match(read('terms.html'), /on the other chain the swap contract pays 0\.15% of the coins claimed there, at most \$15, to the operator's fee wallet on that chain/);
  assert.match(js, /function evmFeeProblems/, 'the other person\'s EVM lock fee is checked');
  assert.match(js, /checkMakerLock\(s\.offer, lock, now\)\.concat\(evmFeeProblems\(s\.give, lock, s\.giveMeta, s\.prices\)\)/, 'taker: before locking');
  assert.match(js, /withFeeChecks\(planActions\(\{ \.\.\.s, takerLock: fresh/, 'maker: again right before claiming');
});

test('kt/ fee-contract support: lock carries the fee, 1.3M claim gas, both Locked events, fingerprint matches Koinos Tools', async () => {
  const e = await imp('kt/tools/cross-chain-swap/src/evm.js');
  assert.strictEqual(e.RUNTIME_CODE['1697ec78a6573cdaa758ebeff3266c69414ed3083c2903cf4ca7a4674df43072'], 'afp-htlc-fee/3');
  const C = '0xdbF03B407c01E7cD3CBea99509d93f8DDDC8C6FB';
  const R = '0xfB6916095ca1df60bB79Ce92cE3Ea74c37c5d359';
  const t = e.buildEvmLock(C, { receiver: R, token: e.NATIVE, amount: 10000n, hashlock: 'aa'.repeat(32), deadlineMs: 1_900_000_000_000, fee: 15n });
  assert.ok(t.data.startsWith(e.SEL.lockFee) && t.data.endsWith((15).toString(16).padStart(64, '0')));
  assert.throws(() => e.buildEvmLock(C, { receiver: R, token: e.NATIVE, amount: 10000n, hashlock: 'aa'.repeat(32), deadlineMs: 1_900_000_000_000, fee: 16n }), /at most 0\.15%/);
  assert.strictEqual(BigInt(e.buildEvmClaim(C, 1, 'aa'.repeat(32), { chainId: 8453 }, { fee: true }).gas), 1_300_000n, 'AB-115: the payee balance reads need more gas');
  assert.strictEqual(e.buildEvmClaim(C, 1, 'aa'.repeat(32), { chainId: 42161 }, { fee: true }).gas, '0x7a1200', 'Arbitrum keeps its larger limit');
  assert.strictEqual(e.lockIdFromReceipt({ logs: [{ address: C, topics: [e.LOCKED_FEE_TOPIC, `0x${'7'.padStart(64, '0')}`] }] }, C), 7n);
  const claim = read('kt/tools/cross-chain-swap/src/claim.js');
  assert.match(claim, /const net = lock\.amount - \(lock\.fee \?\? 0n\);/, 'the receiver is checked for what it really gets');  // a fee lock on a mainnet is refused by the library too while the mainnet switch is off (review of Koinos Tools #158)
  const asked = [];
  const wallet = { request: async ({ method }) => { asked.push(method); throw new Error('the wallet must not be asked'); } };
  await assert.rejects(e.sendEvmTx({ wallet, url: 'http://x', chain: { network: 'mainnet', chainId: 8453, label: 'Base', key: 'base' }, from: R, tx: t }), /switched off/);
  assert.deepEqual(asked, []);
  assert.ok(!fs.existsSync(path.join(ROOT, 'kt/tools/cross-chain-swap/src/evm.js.orig')), 'no stray patch leftovers in kt/');
});

test('audit AB-101 (v2 sync): the live pinned escrow is accepted on mainnet without the account-history check; a test-network escrow gets it', async () => {
  const PIN = '1JdWbd5SrK4rkmqNABubLr4q8JPbpq5vhJ';
  const url = pathToFileURL(path.join(ROOT, 'kt/tools/escrow/src/escrow.js')).href;
  globalThis.POOLS_CONFIG = { escrow: PIN };
  let e;
  try { e = await import(`${url}?history`); } finally { delete globalThis.POOLS_CONFIG; }
  // the node says: code 00792685…8ad3 (version 1), all three "authorizes" switches on
  const hash = Buffer.from('00792685493a145c3cf2b9362105662f1a64f1a96c417ec0de7599c1f5938ad3', 'hex');
  const inner = Buffer.concat([Buffer.from([0x0a, 0x22, 0x12, 0x20]), hash, Buffer.from([0x18, 1, 0x20, 1, 0x28, 1])]);
  const value = Buffer.concat([Buffer.from([0x0a, inner.length]), inner]).toString('base64');
  const realFetch = globalThis.fetch;
  globalThis.fetch = async () => new Response(JSON.stringify({ jsonrpc: '2.0', id: 1, result: { value } }), { headers: { 'content-type': 'application/json' } });
  const methods = [];
  const provider = {
    getChainId: async () => e.MAINNET_CHAIN_ID,
    call: async (method) => { methods.push(method); if (method === 'account_history.get_account_history') throw new Error('no history service'); return { result: '' }; },
    readContract: async () => { methods.push('chain.read_contract'); return { result: '' }; },
  };
  try {
    const live = await e.readEscrow({ nodeUrl: 'https://api.koinos.io', provider, address: PIN, network: 'mainnet' });
    assert.strictEqual(live.ok, true, live.reason);
    assert.strictEqual(live.template, 'koinos-tools-escrow/1');
    assert.ok(!methods.includes('account_history.get_account_history'), 'the pinned escrow (checked by hand) needs no history read');
    // the same code anywhere else (a test network) must show its history: here the node has none, so it is refused
    const testProvider = { ...provider, getChainId: async () => 'test-chain' };
    const copy = await e.readEscrow({ nodeUrl: 'http://127.0.0.1:8080', provider: testProvider, address: BOB, network: 'test' });
    assert.strictEqual(copy.ok, false);
    assert.match(copy.reason, /Could not read this escrow's history/);
  } finally {
    globalThis.fetch = realFetch;
  }
  // the page shows the live (version 1) fingerprint, not the newest build's
  assert.match(read('js/escrow-page.js'), /\$\('fingerprint'\)\.textContent = Object\.keys\(TEMPLATE_CODE\)\.find\(\(k\) => TEMPLATE_CODE\[k\] === TEMPLATE_V1\);/);
});

test('audit AB-111 (v2 sync): "My deals" puts the wallet\'s own deals first, reads further back, and lists deals that only name it after', async () => {
  globalThis.POOLS_CONFIG = { escrow: '1JdWbd5SrK4rkmqNABubLr4q8JPbpq5vhJ' };
  let e;
  try { e = await import(`${pathToFileURL(path.join(ROOT, 'kt/tools/escrow/src/escrow.js')).href}?mine`); } finally { delete globalThis.POOLS_CONFIG; }
  const deal = (id, maker, extra = {}) => ({ id: BigInt(id), maker, taker: '', takenBy: '', state: 'open', ...extra });
  const all = [];
  for (let id = 130; id > 10; id--) all.push(deal(id, BOB, { taker: ANN }));
  for (let id = 10; id >= 1; id--) all.push(deal(id, ANN));
  const list = async ({ start, limit }) => { const from = start === 0n ? 0 : all.findIndex((d) => d.id <= start); return from < 0 ? [] : all.slice(from, from + limit); };
  const { own, named } = await e.listMyDeals({ account: ANN, want: 5, list });
  assert.deepStrictEqual(own.map((d) => d.id), [10n, 9n, 8n, 7n, 6n]);
  assert.strictEqual(named.length, 5);
  assert.match(read('js/escrow-page.js'), /const \{ own, named \} = await listMyDeals\(\{ provider: provider\(net\), address: escrow, account: me \}\);\s*await showDeals\(\[\.\.\.own, \.\.\.named\]\.slice\(0, 30\), net, escrow\);/);
});

test('AB-074: the escrow fee no longer depends on any pool price, so pumping a pool can\'t cut it', async () => {
  const f = await imp('js/p2p-fee.js');
  const deal = { giveToken: VUSDT, giveAmount: 10000n * E8, getToken: UP, getAmount: 10000000n * E8 };
  const a = f.escrowTakeFees(deal, BOB, FEE_TO);
  assert.deepStrictEqual(a.map((x) => [x.token, x.amount]), [[VUSDT, 15n * E8], [UP, 15000n * E8]]);
  // the page no longer reads prices for an escrow take
  const page = read('js/escrow-page.js');
  assert.doesNotMatch(page, /readFeePrices/);
  // Koinos Tools 6c0315f: the fee is the escrow's own quote for this taker (get_take_fees), never a price
  assert.doesNotMatch(page, /escrowTakeFees/);
  assert.match(page, /readTakeFees\(/);
});
test('AB-074: the Terms describe the one fee rule (no dollar cap on the escrow, no pricing of UP or VHP)', () => {
  const terms = read('terms.html');
  assert.doesNotMatch(terms, /UP and VHP are valued at no more than the price the deal itself gives them/);
  assert.match(terms, /capped at <b>30 tokens<\/b> when it is a stablecoin \(vUSDT or vUSDC on Koinos; USDC or USDT on Base and Ethereum\) and <b>not capped<\/b> for every other token/);
});
test('AB-076: escrow.html filters listed deals (maker + open) before it cuts to 30, and says when it cut', () => {
  const src = read('js/escrow-page.js');
  const start = src.indexOf("$('listed-deals').addEventListener");
  const body = src.slice(start, src.indexOf("$('my-listings')", start));
  assert.doesNotMatch(body, /list\.slice\(0,\s*\d+\)/, 'no cut before the filter');
  assert.match(body, /for \(const l of list\) \{\s*if \(deals\.length >= SHOW_LISTED \|\| checked >= CHECK_LISTED\) break;/);
  assert.match(body, /if \(d\.maker === l\.lister && d\.state === 'open'\) deals\.push\(d\)/);
  assert.match(body, /const cut = checked < list\.length;/);
  assert.match(src, /const SHOW_LISTED = 30;/);
});

test('cross-chain page (c716484 sync): claims and takes use a second node (AB-148), one lock per offer (AB-149), every second node is allowed by the CSP', async () => {
  const x = read('js/xchain-page.js');
  const { SECOND_RPC } = await imp('kt/tools/cross-chain-swap/src/second-node.js');
  // claims: Koinos passes secondNodeUrl + secondProvider, EVM passes secondUrl; the Koinos fee is kept by the lock
  // contract itself (afp-htlc/1, Koinos Tools 6c0315f), so the page adds none
  assert.match(x, /signer: window\.kondor\.getSigner\(payer\), koinos,\s*\.\.\.\(second \? \{ secondNodeUrl: second, secondProvider: kProvider\(second\) \} : \{\}\),/);
  assert.match(x, /from: evmWallet\(\), \.\.\.\(second \? \{ secondUrl: second \} : \{\}\) \}\);/);
  assert.match(x, /const secondRpc = \(chain\) => SECOND_RPC\[chain\.key\] \?\? '';/);
  // the take: second-node check of the maker's lock, then the own-lock search, both before anything is sent
  const take = x.slice(x.indexOf('    take: async () => {'), x.indexOf("    'claim-want': async"));
  const at = (t) => { const i = take.indexOf(t); assert.ok(i > 0, t); return i; };
  assert.ok(at('confirmOnSecondNode(s.give') < at('takerProblems(s, fresh, giveNow)'));
  assert.ok(at('findMyLock(s.want') < at('await lockOn('));
  assert.ok(at('lockSentNote(offer.hashlock, s.want)') < at('await lockOn('));
  assert.match(take, /\(hash\) => noteLockSent\(offer\.hashlock, hash\)\);/);
  // the note is written for the lock transaction only, never for the approval
  assert.match(x, /tx: buildEvmApprove\(token, contract, amount\), onStep \}\);/);
  assert.match(x, /deadlineMs: deadline, fee \}\), onStep: \(x, info\) => \{ if \(x === 'wait'\) onLockSent\(info\?\.hash\); onStep\(x\); \} \}\);/);
  assert.match(x, /const SENT_PREFIX = 'afp:cross-chain-swap:taker-sent:';/, 'our own storage name, no secret in it');
  assert.match(x, /takerLock: takerLockFound, takerLockSent, role,/, 'a reopened offer shows the taker\'s own lock');
  assert.doesNotMatch(x, /afp-htlc-fee\/2/);
  const csp = read('cross-chain.html').match(/connect-src ([^;"]+)/)[1].split(/\s+/);
  for (const u of Object.values(SECOND_RPC)) assert.ok(csp.includes(u), `${u} in connect-src`);
  // the library refuses a mainnet claim with no second node, before any wallet is asked
  const { claimSwap } = await imp('kt/tools/cross-chain-swap/src/claim.js');
  const { CHAINS } = await imp('kt/tools/cross-chain-swap/src/chains.js');
  const asked = [];
  const wallet = { request: async ({ method }) => { asked.push(method); throw new Error('the wallet must not be asked'); } };
  await assert.rejects(claimSwap({ chain: CHAINS['evm-8453'], contract: '0xdbF03B407c01E7cD3CBea99509d93f8DDDC8C6FB', id: 1n, secret: 'aa'.repeat(32), url: 'https://mainnet.base.org', wallet, from: '0xfB6916095ca1df60bB79Ce92cE3Ea74c37c5d359', onStep: () => {} }), /second node/i);
  assert.deepStrictEqual(asked, []);
});
