// AB-114: build paths the owner decided not to use are gone, not just switched off by a flag.
// - escrow.html / js/escrow-page.js: no upload of the sealed escrow version 2 (the upgradeable escrow replaces it),
//   no copy of its build in kt/, no kt-sync entry for it. Reading deals of older escrows stays.
// - js/xchain-page.js: on Koinos mainnet the Koinos Tools lock template (koinos-tools-htlc/3) is refused; only
//   A Few Pools' own swap lock may be listed there later.
// Run: node --test tests/site/ab114-no-old-uploads.test.js
'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const { pathToFileURL } = require('node:url');

const ROOT = path.join(__dirname, '..', '..');
const read = (p) => fs.readFileSync(path.join(ROOT, p), 'utf8');
globalThis.window = globalThis;
globalThis.self = globalThis;
for (const f of ['vendor/long-5.3.2.js', 'vendor/koilib-10.0.0.min.js']) require('node:vm').runInThisContext(read(f));

test('the escrow page has no upload button, handler or build for escrow version 2', () => {
  const html = read('escrow.html');
  const page = read('js/escrow-page.js');
  assert.doesNotMatch(html, /upload-v2|upload escrow version 2/i);
  assert.doesNotMatch(page, /upload-v2|V2_WASM|escrow-v2\.wasm|deployEscrow|UPLOAD_ON_HOLD/);
  assert.strictEqual(fs.existsSync(path.join(ROOT, 'kt/tools/escrow/contract/escrow-v2.wasm')), false);
  // reading older escrows' deals is kept
  assert.match(page, /readDeal/);
  assert.match(page, /isRetiredEscrow/);
});

test('kt-sync no longer keeps the version 2 build as one of our own kt/ files', async () => {
  const sync = await import(pathToFileURL(path.join(ROOT, 'scripts/kt-sync.mjs')).href);
  assert.ok(Array.isArray(sync.OWN));
  assert.ok(!sync.OWN.some((f) => /escrow-v2/.test(f)), JSON.stringify(sync.OWN));
  assert.doesNotMatch(read('scripts/kt-sync.mjs'), /escrow-v2\.wasm/);
});

test('the cross-chain page refuses the Koinos Tools lock template on Koinos mainnet', async () => {
  const page = read('js/xchain-page.js');
  // the name it compares with is the Koinos Tools template the library recognises
  const lib = read('kt/tools/cross-chain-swap/src/koinos.js');
  const tpl = lib.match(/export const TEMPLATE = '([^']+)';/);
  assert.ok(tpl, 'koinos.js still names its template');
  assert.strictEqual(tpl[1], 'koinos-tools-htlc/3');
  assert.match(page, /TEMPLATE: KT_HTLC_TEMPLATE \} = koinos;/);
  // inside checkContract, right after the Koinos read: mainnet + that template = refused
  const fn = page.slice(page.indexOf('async function checkContract('), page.indexOf('async function tokenMeta('));
  assert.match(fn, /const r = await readKoinosHtlc\([^\n]*\n\s*if \(!r\.ok\) throw[^\n]*\n(\s*\/\/[^\n]*\n)*\s*if \(isMainnet\(chain\) && r\.template === KT_HTLC_TEMPLATE\) throw new Error\(/);
  // both sides of a new lock and both sides of an opened offer (its claim and refund too) go through checkContract
  assert.match(page, /\[await checkContract\(give, contractFor\(give\.key\)\), await checkContract\(want, contractFor\(want\.key\)\)\]/);
  assert.match(page, /await checkContract\(give, offer\.give\.contract, \{ opening: true \}\);\s*await checkContract\(want, offer\.want\.contract, \{ opening: true \}\);/);
});

// Kept from the removed escrow-v2-upload test (its one check that was not about the upload).
test('audit AB-114 (v2 sync): a new deal and a take on mainnet are checked on a second node, with the tokens as shown', async () => {
  const js = read('js/escrow-page.js');
  assert.strictEqual((js.match(/\.\.\.secondNode\(net\), shown: shownTokens\(/g) || []).length, 2, 'create and take both pass the second node and what was shown');
  assert.match(js, /action: 'create'[^\n]*\n\s*\.\.\.secondNode\(net\), shown: shownTokens\(metas\),/);
  assert.match(js, /\.\.\.secondNode\(net\), shown: shownTokens\(ctx\.metas\),/);
  assert.match(js, /\$\{feeLine\}`, \{ \.\.\.ctx, metas, takeFees: fees \}/, 'the take button carries the metas (and fees) its card showed');
  // the library refuses a mainnet take or create without them, before any node is asked
  const e = await import(pathToFileURL(path.join(ROOT, 'kt/tools/escrow/src/escrow.js')).href);
  let asked = 0;
  const provider = { getChainId: async () => { asked++; return e.MAINNET_CHAIN_ID; }, call: async () => { asked++; return {}; } };
  const signer = { getAddress: () => '1JdWbd5SrK4rkmqNABubLr4q8JPbpq5vhJ' };
  for (const action of ['take', 'create']) {
    await assert.rejects(e.sendEscrowAction({ provider, nodeUrl: 'https://api.koinos.io', signer, escrow: e.DEPLOYMENTS.mainnet ?? 'x', network: 'mainnet', action, id: 1n }), /Nothing was sent/);
  }
  assert.strictEqual(asked, 0);
});

