// Audit AB-262: the upgradeable escrow (afp-escrow/1) is trusted by address, owner and the name it reports; after an
// announced upgrade other code could report the same. So js/escrow-page.js shows and sends to the one reviewed build
// only, and reads the code again after Kondor signed, right before anything is sent. The parts run here are cut out of
// the page itself.
'use strict';
const test = require('node:test');
const assert = require('node:assert');
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const ROOT = path.join(__dirname, '..', '..');
const read = (p) => fs.readFileSync(path.join(ROOT, p), 'utf8');
require('../../js/code-pin.js');
const REAL = globalThis.AFPCodePin;
// as on upload day: the same pull request that lists the escrow for the page also names its address in js/code-pin.js
const PIN = { ...REAL, check: (provider, ops, cfg) => REAL.check(provider, ops, cfg, REAL.PINS, { ...REAL.ADDRESSES, escrowUpgradeable: [ESC] }) };
const app = read('js/escrow-page.js');
const cut = (from, to) => { const i = app.indexOf(from), j = app.indexOf(to, i); assert.ok(i >= 0 && j > i, from); return app.slice(i, j); };
const SHA = app.match(/^const ESCROW_WASM_SHA256 = '([0-9a-f]{64})';$/m)[1];
const ESC = '1BoatSLRHtKNngkdXEeobR76b53LETtpyT', ME = '1AWBxG97KSXZmeYKRTX8LnCRY9g3R8wjSU';
const net = { rpc: 'https://node.test', network: 'mainnet' };
const TX = { id: '0x1', operations: [{ call_contract: { contract_id: '1Tok', entry_point: 1, args: '' } }, { call_contract: { contract_id: ESC, entry_point: 2, args: '' } }] };

// e: what the escrow library says about the escrow; live: the code the node reports while Kondor is open
function page({ e, live, pin = PIN, listed }) {
  const log = [];
  const window = { AFPCodePin: pin, POOLS_CONFIG: { escrowUpgradeable: { mainnet: listed ? [{ address: listed }] : [], test: [] } }, kondor: { getSigner: () => ({ signTransaction: async (t) => { log.push('signed'); return { ...t, signatures: ['s'] }; } }) } };
  class TimeoutProvider { constructor(nodes) { this.rpcNodes = nodes; } async invokeGetContractMetadata(id) { const at = this.rpcNodes[0], code = typeof live === 'function' ? live(at) : live; log.push(`code of ${id} on ${at}`); if (code instanceof Error) throw code; return { value: { hash: `0x1220${code}`, authorizes_call_contract: true, authorizes_transaction_application: true, authorizes_upload_contract: true } }; } }
  const secondNodeFor = (url, network) => (network === 'mainnet' ? 'https://second.test' : null), provider = (n) => new TimeoutProvider([n.rpc]);
  const body = `const state = { escrows: {} };
${cut('const ESCROW_WASM_SHA256', 'const state =')}
${cut('async function verifiedEscrow(', '// Everything shown or armed')}
${cut('function fromWallet(', 'function setBusy(')}
${cut('async function sameCodeNow(', '// ---------- wallet: the one')}
return { verifiedEscrow, kondorSigner };`;
  // eslint-disable-next-line no-new-func
  const fns = new Function('window', 'provider', 'TimeoutProvider', 'secondNodeFor', 'readEscrow', 'ESCROW_ABI', body)(window, provider, TimeoutProvider, secondNodeFor, async () => e, {});
  return { ...fns, log };
}
const good = { ok: true, upgradeable: true, template: 'afp-escrow/1', codeSha256: SHA };

test('the page, the Owner page, js/code-pin.js and the committed build name the same code', () => {
  const built = crypto.createHash('sha256').update(fs.readFileSync(path.join(ROOT, 'contracts/escrow/build/release/escrow.wasm'))).digest('hex');
  assert.strictEqual(SHA, built);
  assert.match(read('js/pools.js'), new RegExp(`const ESCROW_WASM_SHA256 = '${built}';`));
  // during an announced upgrade the old build stands next to the new one, never more than these two
  assert.ok(PIN.PINS.escrowUpgradeable.includes(built) && PIN.PINS.escrowUpgradeable.length <= 2);
});
test('an escrow running other code is not shown and gets nothing, even with the right address, owner and name', async () => {
  await assert.doesNotReject(page({ e: good, live: SHA }).verifiedEscrow(net, ESC));
  for (const codeSha256 of ['ab'.repeat(32), '', undefined]) await assert.rejects(page({ e: { ...good, codeSha256 }, live: SHA }).verifiedEscrow(net, ESC), /code this page has not checked/);
});
test('the code is read again after Kondor signed; other code, no answer or a missing check stops the send', async () => {
  const p = page({ e: good, live: SHA });
  assert.deepStrictEqual((await p.kondorSigner(ME, ESC, net).signTransaction(TX)).signatures, ['s']);
  assert.deepStrictEqual(p.log, ['signed', `code of ${ESC} on https://node.test`, `code of ${ESC} on https://second.test`], 'AB-322: two nodes');
  // one node that hides an upload is not enough
  await assert.rejects(page({ e: good, live: (u) => (u === 'https://second.test' ? 'cd'.repeat(32) : SHA) }).kondorSigner(ME, ESC, net).signTransaction(TX), /contract code changed/i);
  const t = page({ e: good, live: SHA }); await t.kondorSigner(ME, ESC, { ...net, network: 'test' }).signTransaction(TX);
  assert.deepStrictEqual(t.log, ['signed', `code of ${ESC} on https://node.test`]);
  await assert.rejects(page({ e: good, live: 'cd'.repeat(32) }).kondorSigner(ME, ESC, net).signTransaction(TX), /contract code changed[\s\S]*Nothing was sent/i);
  await assert.rejects(page({ e: good, live: new Error('timeout') }).kondorSigner(ME, ESC, net).signTransaction(TX), /Could not read the code fingerprint[\s\S]*not sent/);
  await assert.rejects(page({ e: good, live: SHA, pin: null }).kondorSigner(ME, ESC, net).signTransaction(TX), /could not load its code check/);
});
test('an escrow whose address js/code-pin.js does not name yet gets nothing, also with the reviewed code', async () => {
  assert.deepStrictEqual([...REAL.ADDRESSES.escrowUpgradeable], [], 'filled in by the pull request of the upload');
  await assert.rejects(page({ e: good, live: SHA, pin: REAL }).kondorSigner(ME, ESC, net).signTransaction(TX), /not the address A Few Pools has checked[\s\S]*Nothing was sent/);
});
test('a sealed escrow (its code can never change) works as before', async () => {
  const p = page({ e: { ok: true, template: 'koinos-tools-escrow/1', codeSha256: 'ee'.repeat(32) }, live: 'ee'.repeat(32) });
  await p.kondorSigner(ME, ESC, net).signTransaction(TX);
  assert.deepStrictEqual(p.log, ['signed']);
});
test('an address A Few Pools lists as upgradeable is checked even when the library does not call it upgradeable', async () => {
  const plain = { ok: true, template: 'koinos-tools-escrow/1', codeSha256: 'ee'.repeat(32) };
  await assert.rejects(page({ e: plain, live: SHA, listed: ESC }).verifiedEscrow(net, ESC), /code this page has not checked/);
  const p = page({ e: { ...plain, codeSha256: SHA }, live: 'cd'.repeat(32), listed: ESC });
  await assert.rejects(p.kondorSigner(ME, ESC, net).signTransaction(TX), /contract code changed/i);
  await assert.doesNotReject(page({ e: plain, live: SHA, listed: '1Other' }).verifiedEscrow(net, ESC));
});
test('both escrow sends (make a deal; take or cancel) hand the network to the signer; the page loads the check and shows the fingerprint', () => {
  assert.strictEqual((app.match(/await sendEscrowAction\(\{/g) || []).length, 2);
  assert.strictEqual((app.match(/signer: kondorSigner\((?:maker|me), escrow, net\), escrow,/g) || []).length, 2);
  const html = read('escrow.html');
  assert.ok(html.indexOf('js/code-pin.js?v=') > 0 && html.indexOf('js/code-pin.js?v=') < html.indexOf('js/escrow-page.js?v='));
  assert.match(app, /Code fingerprint \(sha256\): \$\{e\.codeSha256\}/);
});
