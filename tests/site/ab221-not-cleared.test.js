// AB-221: a build in this repository that is not cleared for upload is neither announced, signed nor sent.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const root = path.join(__dirname, '..', '..');
const read = f => fs.readFileSync(path.join(root, f), 'utf8');
const U = require('../../js/prepared-upload.js');
require('../../js/code-pin.js');
const PINS = globalThis.AFPCodePin.PINS;
const JS = read('js/pools.js');
const built = c => crypto.createHash('sha256').update(fs.readFileSync(path.join(root, 'contracts', c, 'build', 'release', c + '.wasm'))).digest('hex');
const cut = (a, b) => { const i = JS.indexOf(a), j = JS.indexOf(b, i); assert.ok(i >= 0 && j > i, a); return JS.slice(i, j); };

test('mayUpload: only a full fingerprint that is not on the list', () => {
  for (const x of U.NOT_CLEARED) assert.equal(U.mayUpload(x), false);
  for (const x of ['', null, undefined, 'ab', 'z'.repeat(64)]) assert.equal(U.mayUpload(x), false, String(x));
  for (const c of ['pool', 'sharelock']) assert.equal(U.mayUpload(built(c)), true, c);
});
test('no build on the list is known to the site\'s code check', () => {
  for (const list of Object.values(PINS)) for (const h of list) assert.ok(!U.NOT_CLEARED.includes(h), h);
});

// the Owner page's own code: the announce functions, and every file button's handler, cut out of js/pools.js
function owner(P) {
  const calls = [];
  const env = { window: { AFPPrepared: P }, W: { address: 'O' }, CFG: { baskets: 'B', votes: 'V' }, BASKETS_WASM_SHA256: built('baskets'), VOTES_WASM_SHA256: built('votes'), OFFERS_WASM_SHA256: built('offers'),
    bkC: () => ({ functions: { get_settings: async () => ({ result: { owner: 'O' } }) } }), vtOwnerCheck: async () => {}, vtC: () => 'V', review: async () => true, b64url: x => x,
    op: async (c, m) => m, send: async ops => { calls.push(...ops); }, paintBk: async () => {}, paintVt: async () => {},
    doSendPrepared: () => calls.push('prepared'), doSendBaskets: () => calls.push('baskets'), doSendVotes: () => calls.push('votes'), doSendOffers: () => calls.push('offers'), BASKETS_TARGET: () => 1, VOTES_TARGET: () => 1 };
  const handlers = ['bkUpFile', 'vtUpFile', 'bkFile', 'vtFile', 'obFile'].map(id => { const m = JS.match(new RegExp(`\\$\\('${id}'\\)\\.onchange = e => \\{[^\\n]*if \\(f\\) guarded\\((.*)\\)\\(f\\); \\};`)); assert.ok(m, id); return `${id}: ${m[1]}`; });
  const f = new Function(...Object.keys(env), `${cut('  const cleared = sha =>', '  // Baskets contract upgrade window')}${cut('  async function doBkAnnounce', '  async function doBkCancel')}${cut('  async function doVtAnnounce', '  async function doVtCancel')}
    return { bkAnnounce: doBkAnnounce, vtAnnounce: doVtAnnounce, ${handlers.join(', ')} };`)(...Object.values(env));
  return { f, calls };
}
test('Owner page: announcing or sending a build that is not cleared stops before anything is sent', async () => {
  const blocked = { mayUpload: () => false };
  for (const P of [blocked, undefined, {}]) {
    const { f, calls } = owner(P);
    for (const [k, fn] of Object.entries(f)) await assert.rejects((async () => fn({}))(), /not cleared for upload/, k);
    assert.deepEqual(calls, []);
  }
  const ok = owner({ mayUpload: () => true });
  for (const fn of Object.values(ok.f)) await fn({});
  assert.deepEqual(ok.calls.sort(), ['announce_upgrade', 'announce_upgrade', 'baskets', 'offers', 'prepared', 'prepared', 'votes'], 'a cleared build works as before');
});
test('Owner page: the builds of today', async () => {
  const { f, calls } = owner(U);
  const of = { bkAnnounce: 'baskets', bkUpFile: 'baskets', bkFile: 'baskets', vtAnnounce: 'votes', vtUpFile: 'votes', vtFile: 'votes', obFile: 'offers' };
  for (const [k, fn] of Object.entries(f)) if (!U.mayUpload(built(of[k]))) await assert.rejects((async () => fn({}))(), /not cleared/, k);
  if (U.NOT_CLEARED.includes(built('baskets'))) assert.ok(!calls.includes('baskets'));
});

// contracts/*/deploy.js: refused on the main network and when the network can't be told; a local chain goes on
const MAINNET = 'EiBZK_GGVP0H_fXVAM3j6EAuz3-B-l3ejxRSewi7qIBfSA==', LOCAL = 'EiCUjhs5s7c6JhIaJW3H5YMWjXdzpzQ0byOUqQc4mcBxWQ==';
for (const c of ['baskets', 'votes', 'offers']) test(`contracts/${c}/deploy.js asks before it prepares or sends`, async () => {
  const src = read(`contracts/${c}/deploy.js`);
  const a = src.indexOf('const MAINNET ='), b = src.indexOf('\nasync function', src.indexOf('async function mustBeCleared') + 5);
  const make = may => new Function('require', 'retry', `${src.slice(a, b)}\nreturn mustBeCleared;`)(() => ({ mayUpload: () => may }), fn => fn());
  const node = id => ({ getChainId: async () => { if (id instanceof Error) throw id; return id; } });
  for (const id of [MAINNET, MAINNET.replace(/=+$/, ''), '', undefined, new Error('down')]) await assert.rejects(make(false)(node(id), 'a'.repeat(64)), /not cleared/, String(id));
  await make(false)(node(LOCAL), 'a'.repeat(64));
  await make(true)(node(MAINNET), 'a'.repeat(64));
  // every place that reads the build to upload it asks first
  const uses = [...src.matchAll(/(?:wasm|local) = sha256\((?:bytecode|fs\.readFileSync\(WASM\))\)[^\n]*\n([^\n]*)/g)].filter(m => !/live = hashHex/.test(m[0]));
  assert.ok(uses.length >= 2);
  for (const m of uses) assert.match(m[1], /await mustBeCleared\(provider, (wasm|local)\);/, m[0]);
});
