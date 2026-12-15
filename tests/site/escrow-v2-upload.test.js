// Escrow version 2, one-time owner upload on escrow.html (Advanced): only the newest escrow build can be uploaded on
// Koinos mainnet, the page serves exactly that build, the new escrow is read back without the mainnet pin (it is not
// pinned until a reviewed pull request does it), and nothing is ever signed for an older build.
// Run: node --test tests/site/escrow-v2-upload.test.js
'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const crypto = require('node:crypto');
const { pathToFileURL } = require('node:url');

const ROOT = path.join(__dirname, '..', '..');
const read = (p) => fs.readFileSync(path.join(ROOT, p), 'utf8');
globalThis.window = globalThis;
globalThis.self = globalThis;
for (const f of ['vendor/long-5.3.2.js', 'vendor/koilib-10.0.0.min.js']) vm.runInThisContext(read(f));
const LIVE = '1JdWbd5SrK4rkmqNABubLr4q8JPbpq5vhJ';
const NEW = '1NsQbH5AhQXgtSNg1ejpFqTi2hmCWz1eQS';
const WASM = 'kt/tools/escrow/contract/escrow-v2.wasm';
const V2_SHA = '63e46048d61e2b4760acac0bc758f070706003f86477a777ea2a3d1925d56acd';

async function escrowLib() {
  globalThis.POOLS_CONFIG = { escrow: LIVE };
  try { return await import(`${pathToFileURL(path.join(ROOT, 'kt/tools/escrow/src/escrow.js')).href}?v2upload`); } finally { delete globalThis.POOLS_CONFIG; }
}

const mainnet = (e) => ({ getChainId: async () => e.MAINNET_CHAIN_ID });
function signer() {
  const s = { signed: 0, getAddress: () => NEW, async signTransaction() { s.signed += 1; throw new Error('must not sign'); }, async sendTransaction() { throw new Error('no'); } };
  return s;
}

test('the served build is exactly escrow version 2 (the newest template in the library)', async () => {
  const e = await escrowLib();
  const sha = crypto.createHash('sha256').update(fs.readFileSync(path.join(ROOT, WASM))).digest('hex');
  assert.strictEqual(sha, V2_SHA);
  assert.strictEqual(e.TEMPLATE_CODE[sha], e.TEMPLATE);
  assert.strictEqual(e.TEMPLATE, 'koinos-tools-escrow/2');
  assert.notStrictEqual(e.TEMPLATE_CODE[sha], e.TEMPLATE_V1);
});

test('mainnet: any build but the newest is refused before anything is read, built or signed', async () => {
  const e = await escrowLib();
  const s = signer();
  let fetched = 0;
  const realFetch = globalThis.fetch;
  globalThis.fetch = async () => { fetched += 1; throw new Error('no fetch expected'); };
  try {
    await assert.rejects(e.deployEscrow({ provider: mainnet(e), nodeUrl: 'https://api.koinos.io', signer: s, bytecode: new Uint8Array([0, 97, 115, 109, 1]), network: 'mainnet' }),
      /only the newest escrow version \(koinos-tools-escrow\/2\) can be uploaded\. Nothing was sent\./);
  } finally { globalThis.fetch = realFetch; }
  assert.strictEqual(s.signed, 0);
  assert.strictEqual(fetched, 0);
});

test('mainnet: the version 2 build passes that guard and goes on to the account checks (still nothing signed)', async () => {
  const e = await escrowLib();
  const s = signer();
  const realFetch = globalThis.fetch;
  let fetched = 0;
  globalThis.fetch = async () => { fetched += 1; throw new Error('STOP: account check reached'); };
  try {
    await assert.rejects(e.deployEscrow({ provider: mainnet(e), nodeUrl: 'https://api.koinos.io', signer: s, bytecode: fs.readFileSync(path.join(ROOT, WASM)), network: 'mainnet' }),
      (err) => !/newest escrow version/.test(err.message));
  } finally { globalThis.fetch = realFetch; }
  assert.ok(fetched > 0, 'it went on to read the new account from the node');
  assert.strictEqual(s.signed, 0);
});

test('after the upload, the mainnet escrow is read back without the pin: deployEscrow uses readNewMainnetEscrow', () => {
  const lib = read('kt/tools/escrow/src/escrow.js');
  const body = lib.slice(lib.indexOf('export async function deployEscrow'), lib.indexOf('export async function readNewMainnetEscrow'));
  assert.match(body, /checkSetupAccount\(provider, escrow, \{ network \}\)/, 'a NEW account only (no transactions, no allowances)');
  assert.match(body, /network === 'mainnet' \? await readNewMainnetEscrow\(nodeUrl, provider, escrow\) : await readEscrow\(/);
  assert.ok(body.indexOf('!== TEMPLATE) {') < body.indexOf('signAndSend('), 'the version guard runs before signing');
});

test('readNewMainnetEscrow: ok only for the newest build, all three switches on, and an honest set-up history', async () => {
  const e = await escrowLib();
  const good = { exists: true, codeSha256: V2_SHA, flags: { upload: true, call: true, transaction: true } };
  const v1 = Object.keys(e.TEMPLATE_CODE).find((k) => e.TEMPLATE_CODE[k] === e.TEMPLATE_V1);
  const histOk = async () => ({ ok: true });
  const run = (st, history = histOk) => e.readNewMainnetEscrow('https://api.koinos.io', {}, NEW, { readState: async () => st, history });
  assert.deepStrictEqual(await run(good), { ok: true });
  assert.strictEqual((await run({ exists: false })).ok, false);
  assert.strictEqual((await run({ ...good, codeSha256: v1 })).ok, false, 'version 1 code');
  assert.strictEqual((await run({ ...good, codeSha256: 'ab'.repeat(32) })).ok, false, 'unknown code');
  for (const f of ['upload', 'call', 'transaction']) {
    assert.strictEqual((await run({ ...good, flags: { ...good.flags, [f]: false } })).ok, false, `${f} switch off`);
    assert.strictEqual((await run({ ...good, flags: { ...good.flags, [f]: undefined } })).ok, false, `${f} switch missing`);
  }
  const bad = await run(good, async () => ({ ok: false, reason: 'other code came first' }));
  assert.deepStrictEqual(bad, { ok: false, reason: 'other code came first' });
  assert.strictEqual((await run(good, async () => ({}))).ok, false, 'a history answer without ok is not ok');
});

test('the upload changes nothing that is live: mainnet still uses only the pinned escrow until a reviewed PR', async () => {
  const e = await escrowLib();
  assert.strictEqual(e.DEPLOYMENTS.mainnet, LIVE);
  assert.strictEqual(e.PINNED_MAINNET_ESCROW, LIVE);
  assert.match(e.escrowNotAllowed('mainnet', NEW), /only the A Few Pools escrow/);
});

test('escrow.html: the owner button is in Advanced, needs two presses, mainnet, and a wallet that is not the old escrow', () => {
  const page = read('escrow.html');
  const adv = page.slice(page.indexOf('Advanced: network and escrow address'), page.indexOf('</details>', page.indexOf('Advanced: network and escrow address')));
  assert.match(adv, /id="upload-v2"/);
  assert.match(adv, /id="upload-v2-status"[^>]*role="status"/);
  const app = read('js/escrow-page.js');
  const h = app.slice(app.indexOf("$('upload-v2').addEventListener"), app.indexOf('// ---------- make a deal ----------'));
  assert.match(h, /net\.network !== 'mainnet'/);
  assert.match(h, /account === DEPLOYMENTS\.mainnet \|\| isRetiredEscrow\(account\)/);
  assert.match(h, /if \(uploadArmed\.account !== account \|\| Date\.now\(\) - uploadArmed\.at > 60_000\) \{[\s\S]*?return;\s*\}/, 'first press only explains');
  assert.ok(h.indexOf('return;') < h.indexOf('fetch(V2_WASM') && h.indexOf('return;') < h.indexOf('deployEscrow('), 'the first press never loads or sends');
  assert.match(h, /fetch\(V2_WASM/);
  assert.match(h, /deployEscrow\(\{/);
  assert.match(h, /textContent|say\(/);
  assert.ok(!/innerHTML/.test(h));
  assert.match(app, /const V2_WASM = 'kt\/tools\/escrow\/contract\/escrow-v2\.wasm';/);
  assert.match(app, /for \(const id of \['create', 'upload-v2',/, 'disabled while busy');
});

test('audit AB-114 (v2 sync): a new deal and a take on mainnet are checked on a second node, with the tokens as shown', async () => {
  const js = read('js/escrow-page.js');
  assert.strictEqual((js.match(/\.\.\.secondNode\(net\), shown: shownTokens\(/g) || []).length, 2, 'create and take both pass the second node and what was shown');
  assert.match(js, /action: 'create'[^\n]*\n\s*\.\.\.secondNode\(net\), shown: shownTokens\(metas\),/);
  assert.match(js, /\.\.\.secondNode\(net\), shown: shownTokens\(ctx\.metas\),/);
  assert.match(js, /\$\{feeLine\}`, \{ \.\.\.ctx, metas \}/, 'the take button carries the metas its card showed');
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

test('upload ON HOLD (Carl 2026-12-15: escrow must be upgradeable): the button refuses before anything is read or sent', () => {
  const app = read('js/escrow-page.js');
  const h = app.slice(app.indexOf("$('upload-v2').addEventListener"), app.indexOf('// ---------- make a deal ----------'));
  const hold = h.indexOf('if (UPLOAD_ON_HOLD) throw new Error(UPLOAD_ON_HOLD);');
  assert.ok(hold > 0, 'the hold is checked in the click handler');
  for (const t of ['pickNetwork()', 'fetch(V2_WASM', 'deployEscrow(']) assert.ok(hold < h.indexOf(t), `hold before ${t}`);
  assert.match(app, /export const UPLOAD_ON_HOLD = 'On hold: [^']+Nothing was sent\.';/);
  assert.match(read('escrow.html'), /<strong>On hold:<\/strong> the escrow is being rebuilt/);
});
