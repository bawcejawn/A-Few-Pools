'use strict';
// Audit Bot fix check (area site), A Few Pools commit b8b3564. Candidate SITE-N1 (Medium), filed as AB-045.
// Added with the AB-045 fix (audit round 3); ROOT adjusted for tests/site/, nothing else changed.
// The AB-003 exception (owner decision "site routing only"): an unlisted token that runs the KoinCity/UP template code
// (js/token-safety.js KNOWN_CODE) may be a MIDDLE hop of a swap-box route. js/swap.js:436-444 re-reads its code
// (recheckMiddles) so a token whose creator replaced the code never runs inside the user's transaction. But doSwap
// builds the operations, and so does that re-read, at js/swap.js:589, BEFORE the review modal (js/swap.js:597) and
// sends at js/swap.js:604 without reading the code again. The modal stays open as long as the user likes.
// Attack: the token's creator (who holds its contract key) uploads new code (a transfer that, inside the user's
// signed transaction, calls KOIN.transfer(from = user): the user's signature satisfies check_authority, as in AB-003)
// while the review modal is open. The user presses Confirm and signs a transaction whose middle hop now runs the
// creator's code.
// Asserts the SAFE behaviour: if the middle token's code changes while the review modal is open, nothing is sent
// (the code is read again AFTER the user confirms and before the wallet is asked). Fails on b8b3564.
// Harness: the same vm set-up as tests/site/token-known-code.test.js, driving the real swap button (doSwap).
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const ROOT = path.join(__dirname, '..', '..');
const src = f => fs.readFileSync(path.join(ROOT, f), 'utf8');
const UPCODE = '0x1220ad3776a10baeca82b244292daef4217fc09071e1faa920838f1d979c9ea223dc';
const EVIL = '0x1220' + 'ee'.repeat(32);
const tick = () => new Promise(r => setImmediate(r));

function page(hashes, onReview) {
  const els = new Map();
  const el = () => ({
    value: '', textContent: '', innerHTML: '', hidden: false, disabled: false, readOnly: false, dataset: {}, style: {}, onclick: null,
    addEventListener() {}, setAttribute() {}, getAttribute() { return null; }, closest() { return el(); }, scrollIntoView() {}, focus() {},
  });
  const $ = id => { if (!els.has(id)) els.set(id, el()); return els.get(id); };
  let onReady = null;
  const quiet = { log() {}, warn() {}, error() {}, info() {} };
  const ctx = {
    AFP_TEST: true, console: quiet, URLSearchParams, setTimeout: () => 0, clearTimeout() {},
    localStorage: { getItem: () => null, setItem() {} },
    location: { search: '', hash: '', pathname: '/', origin: 'https://afewpools.com', hostname: 'afewpools.com' },
    document: { getElementById: $, addEventListener: (t, f) => { if (t === 'DOMContentLoaded') onReady = f; }, activeElement: null },
    fetch: async () => { throw new Error('offline'); },
  };
  ctx.window = ctx; ctx.globalThis = ctx;
  vm.createContext(ctx);
  vm.runInContext(src('js/loopcore.js'), ctx, { filename: 'loopcore.js' });
  vm.runInContext(src('js/token-safety.js'), ctx, { filename: 'token-safety.js' });
  ctx.POOLS_CONFIG = { tokens: [{ sym: 'KOIN', id: 'KOIN', dec: 8 }], feeTo: 'FEEWALLET' };
  ctx.OFFICIAL_TOKENS = { koinos: [{ sym: 'KOIN', id: 'KOIN' }, { sym: 'vUSDT', id: 'USDT' }], isOfficial: (n, id) => id === 'KOIN' || id === 'USDT' };
  const log = [];
  const R = 10n ** 14n;
  const kdx = (id, a, b) => ({ id, token0: { id: a, symbol: a === '1rle' ? 'RLE' : a, decimals: 8 }, token1: { id: b, symbol: b === '1rle' ? 'RLE' : b, decimals: 8 }, reserve0: 1e6, reserve1: 1e6, reserveUSD: 50000 });
  ctx.AFP = {
    T: { KOIN: { id: 'KOIN', sym: 'KOIN', dec: 8 }, vUSDT: { id: 'USDT', sym: 'vUSDT', dec: 8 } },
    pools: [], KDX_RAW: [kdx('pa', 'KOIN', '1rle'), kdx('pb', '1rle', 'USDT')], KDX_DONE: true,
    W: { address: 'ME', busy: false, bal: {}, mana: 100 }, wallet: 'ME', onRefresh: [],
    CONTRACT: 'POOL', pool: { id: 'POOL' }, PERIPHERY: 'PERI', periphery: { id: 'PERI' }, MANA_KEEP: 5,
    addAbi() {}, slipBps: () => 50n,
    toRaw: (x, d = 8) => { const [i, f = ''] = String(x).split('.'); return BigInt(i || '0') * 10n ** BigInt(d) + BigInt((f + '0'.repeat(d)).slice(0, d) || '0'); },
    fromRaw: (x, d = 8) => Number(x) / 10 ** d, rawStr: x => String(x), fmt: x => String(x),
    // reserves, or (AB-072) the pair's own tokens as the chain names them
    pb: x => { if (String(x)[0] !== 'T') return { 2: R, 3: R }; const p = ctx.AFP.KDX_RAW.find(q => q.id === String(x).slice(1)); return { 1: p.token0.id, 2: p.token1.id }; }, b64: x => x,
    ensureConnected: async () => true, loadPools: async () => {},
    op: async (c, name, args) => ({ name, id: c && c.id, args }),
    guarded: fn => async (...a) => { try { await fn(...a); } catch (e) { log.push('error: ' + (e && e.message)); } },
    review: async () => { log.push('review'); if (onReview) onReview(); return true; },
    send: async () => { log.push('send'); return { id: 'tx', confirmed: true }; },
    provider: {
      call: async (m, a) => ({ result: a && a.entry_point === 0x7d5b5ed7 ? 'T' + a.contract_id : 'x' }),
      invokeGetContractMetadata: async id => { log.push('read ' + id); return { value: { hash: hashes[id] } }; },
    },
  };
  ctx.Contract = function (o) { this.id = o.id; };
  ctx.TOKEN_ABI = {};
  ctx.utils = { encodeBase58: x => x };
  vm.runInContext(src('js/swap.js'), ctx, { filename: 'swap.js' });
  return { ctx, $, log, ready: () => onReady && onReady() };
}

async function pressSwap(p) {
  p.ready();
  for (let i = 0; i < 40; i++) await tick();
  await p.ctx.AFPSwapTest.checkCodes();
  for (let i = 0; i < 10; i++) await tick();
  assert.strictEqual(p.ctx.AFPSwapTest.codeOk('1rle'), true, 'harness: RLE (template code) must open the middle step');
  p.$('sIn').value = '1';
  await p.$('sGo').onclick();
}

test('baseline: a KOIN to vUSDT swap through a known-code middle token is reviewed and sent', async () => {
  const p = page({ '1rle': UPCODE });
  await pressSwap(p);
  assert.ok(p.log.includes('review'), 'harness: the review modal opened (route via the known-code middle). Log: ' + p.log.join(' | '));
  assert.ok(p.log.includes('send'), 'legitimate use: an unchanged token is still sent. Log: ' + p.log.join(' | '));
});

test('attack: the middle token code replaced while the review modal is open must stop the send', async () => {
  const hashes = { '1rle': UPCODE };
  const p = page(hashes, () => { hashes['1rle'] = EVIL; }); // the token creator uploads new code during the review
  await pressSwap(p);
  assert.ok(p.log.includes('review'), 'harness: the review modal opened. Log: ' + p.log.join(' | '));
  const afterReview = p.log.slice(p.log.indexOf('review') + 1);
  assert.ok(!afterReview.includes('send'),
    'ATTACK SUCCEEDED (known-code TOCTOU): the middle token\'s code changed while the review modal was open and the swap was still sent; ' +
    'the code is only re-read before the modal (js/swap.js:589), not after Confirm. Log: ' + p.log.join(' | '));
});
