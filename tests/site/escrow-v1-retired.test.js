// Audit AB-113 and AB-114 (2026-12-09), page side, on escrow.html: no new deal is ever made on a version 1 escrow (its
// busy flag can be left set for good and its code is sealed), the live one is retired (take and cancel only, never put
// on the offer board), its open deals can be listed read-only, and on mainnet every take is read again from a second,
// independent node before Kondor opens. Run: node --test tests/site/escrow-v1-retired.test.js
'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { pathToFileURL } = require('node:url');

const ROOT = path.join(__dirname, '..', '..');
const read = (p) => fs.readFileSync(path.join(ROOT, p), 'utf8');
globalThis.window = globalThis;
globalThis.self = globalThis;
for (const f of ['vendor/long-5.3.2.js', 'vendor/koilib-10.0.0.min.js']) vm.runInThisContext(read(f));
const LIVE = '1JdWbd5SrK4rkmqNABubLr4q8JPbpq5vhJ';
const A = '1NsQbH5AhQXgtSNg1ejpFqTi2hmCWz1eQS';
const KOIN = '19GYjDBVXU7keLbYvMLazsGQn3GTWHjHkK';
const lib = read('kt/tools/escrow/src/escrow.js');
const app = read('js/escrow-page.js');
const page = read('escrow.html');
const sendBody = lib.slice(lib.indexOf('export async function sendEscrowAction'), lib.indexOf('export async function deployEscrow'));
const deal = { id: 7n, maker: A, taker: '', giveToken: KOIN, giveAmount: 100n, getToken: KOIN, getAmount: 5n, deadline: 1, note: '', state: 'open' };
const ok = async () => 'chain';

async function escrowLib() {
  globalThis.POOLS_CONFIG = { escrow: LIVE };
  try { return await import(`${pathToFileURL(path.join(ROOT, 'kt/tools/escrow/src/escrow.js')).href}?retired`); } finally { delete globalThis.POOLS_CONFIG; }
}

test('AB-113: version 1 takes no new deals on any network; the live mainnet escrow is retired', async () => {
  const e = await escrowLib();
  assert.strictEqual(e.takesNewDeals(e.TEMPLATE_V1), false);
  assert.strictEqual(e.takesNewDeals(e.TEMPLATE), true);
  assert.deepStrictEqual([...e.RETIRED_ESCROWS], [LIVE]);
  assert.strictEqual(e.DEPLOYMENTS.mainnet, LIVE);
  assert.strictEqual(e.isRetiredEscrow(e.DEPLOYMENTS.mainnet), true, 'until a fixed version 2 is pinned, mainnet makes no new deals');
  assert.strictEqual(e.isRetiredEscrow(A), false);
});

test('AB-113: a create is refused for a version 1 escrow (template read on chain) before anything is built or signed', () => {
  const refuse = sendBody.indexOf('if (!takesNewDeals(e.template)) throw');
  assert.ok(refuse > sendBody.indexOf('const e = await readEscrow('));
  assert.ok(refuse < sendBody.indexOf('buildCreateOperations') && refuse < sendBody.indexOf('await signAndSend('));
});

test('AB-113: the page locks Make a deal on the retired escrow, says why, never lists it on the board, and lists open deals read-only', () => {
  assert.match(page, /id="retired-note"[^>]*hidden/);
  assert.match(app, /function retiredNow\(\) \{\s*return \$\('network'\)\.value === 'mainnet' && isRetiredEscrow\(DEPLOYMENTS\.mainnet\);/);
  assert.match(app, /if \(retiredNow\(\)\) \$\('create'\)\.disabled = true;/, 'setBusy(false) never unlocks it');
  assert.match(app, /\$\('create'\)\.disabled = retired \|\| state\.busy;/);
  assert.match(app, /Cancel it now to get your tokens back/);
  assert.match(app, /&& !isRetiredEscrow\(ctx\.escrow\)\) row\.append\(listButton\(deal, ctx\)\)/);
  assert.match(app, /listOpenDeals\(\{ provider: provider\(net\), address: escrow \}\)/);
});

test('AB-113: listOpenDeals pages to the end and keeps only open deals', async () => {
  const { listOpenDeals } = await escrowLib();
  const all = Array.from({ length: 120 }, (_, i) => ({ id: BigInt(120 - i), state: i % 3 ? 'done' : 'open' }));
  const list = async ({ start, limit }) => {
    const from = start === 0n ? 0 : all.findIndex((d) => d.id === start);
    return all.slice(from, from + limit);
  };
  const r = await listOpenDeals({ provider: {}, address: A, list });
  assert.strictEqual(r.complete, true);
  assert.strictEqual(r.deals.length, 40);
  assert.strictEqual((await listOpenDeals({ provider: {}, address: A, list: async () => all.slice(0, 50) })).complete, false);
  assert.strictEqual((await listOpenDeals({ provider: {}, address: A, list, maxPages: 1 })).complete, false);
});

test('AB-114: a mainnet take is refused when a second, independent node shows anything else or cannot answer', async () => {
  const { confirmOnSecondNode, secondNodeFor, SECOND_NODES } = await escrowLib();
  assert.strictEqual(secondNodeFor('https://api.koinos.io', 'mainnet'), 'https://api.koinosblocks.com');
  assert.strictEqual(secondNodeFor('https://api.koinosblocks.com', 'mainnet'), 'https://api.koinos.io');
  const csp = page.match(/http-equiv="Content-Security-Policy" content="([^"]+)"/)[1];
  for (const u of SECOND_NODES.mainnet) assert.ok(csp.includes(u), u);
  await confirmOnSecondNode({ provider: {}, network: 'mainnet', escrow: LIVE, deal, check: ok, read: async () => ({ ...deal }) });
  await assert.rejects(confirmOnSecondNode({ provider: {}, network: 'mainnet', escrow: LIVE, deal, check: ok, read: async () => ({ ...deal, getAmount: 10_000n }) }),
    /Two nodes disagree about this deal \(getAmount\)\. Don't take it\. Nothing was sent\.$/);
  await assert.rejects(confirmOnSecondNode({ provider: {}, network: 'mainnet', escrow: LIVE, deal, check: ok, read: async () => { throw new Error('Failed to fetch'); } }),
    /could not confirm this deal \(Failed to fetch\)\. Try again in a minute\. Nothing was sent\.$/);
  await assert.rejects(confirmOnSecondNode({ provider: null, network: 'mainnet', escrow: LIVE, deal }), /No second node/);
  const confirm = sendBody.indexOf("if (network === 'mainnet' || secondProvider) await confirmOnSecondNode({ provider: secondProvider, network, escrow, deal });");
  assert.ok(confirm > sendBody.indexOf('buildTakeOperations') && confirm < sendBody.indexOf('await signAndSend('));
  assert.match(app, /function secondNode\(net\) \{\s*const url = secondNodeFor\(net\.rpc, net\.network\);\s*return url \? \{ secondProvider: new TimeoutProvider\(\[url\]\), secondNodeUrl: url \} : \{\};/);
  assert.match(app, /verified: verifiedList\(\), allowUnverified: riskOk,\s*\.\.\.secondNode\(net\), shown: shownTokens\(ctx\.metas\),/, 'the take passes the second node');
});

test('AB-114: a mainnet take with no second node is refused before any node is asked anything (behaviour)', async () => {
  const e = await escrowLib();
  let asked = 0;
  const provider = { getChainId: async () => { asked++; return e.MAINNET_CHAIN_ID; }, call: async () => { asked++; return {}; }, readContract: async () => { asked++; return {}; } };
  const signer = { getAddress: () => A };
  await assert.rejects(e.sendEscrowAction({ provider, nodeUrl: 'https://api.koinos.io', signer, escrow: LIVE, network: 'mainnet', action: 'take', id: 1n }),
    /No second node to check this deal with\. Nothing was sent\./);
  assert.strictEqual(asked, 0);
});

test('AB-113: the offer board refuses a listing of a deal in the retired escrow', async () => {
  globalThis.POOLS_CONFIG = { escrow: LIVE };
  let b;
  try { b = await import(`${pathToFileURL(path.join(ROOT, 'js/p2p-board.js')).href}?retired`); } finally { delete globalThis.POOLS_CONFIG; }
  assert.throws(() => b.postArgs({ lister: A, kind: b.KIND.escrow, refContract: LIVE, refId: 1n, days: 7 }), /old escrow can not be listed.*Nothing was sent/);
  assert.strictEqual(b.postArgs({ lister: A, kind: b.KIND.escrow, refContract: KOIN, refId: 1n, days: 7 }).ref_contract, KOIN);
});
