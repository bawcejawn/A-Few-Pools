// AB-189: once the sealed A Few Pools swap lock (afp-htlc/1, which keeps its own fee inside claim) is the Koinos side,
// the cross-chain page must not add its own fee claim on top: the receiver would pay twice. The lock is known by its
// code fingerprint, and the page skips its fee only when that lock pays the fee to our wallet. A read that fails on
// mainnet stops the claim (nothing sent) instead of guessing.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const js = fs.readFileSync(path.join(__dirname, '..', '..', 'js', 'xchain-page.js'), 'utf8');

const start = js.indexOf('export const AFP_HTLC_CODE');
const end = js.indexOf('\n}\n', js.indexOf('export async function claimFeeMode')) + 3;
const claimFeeMode = new Function(js.slice(start, end).replace(/export /g, '') + '\nreturn claimFeeMode;')();

const AFP = '5da982e105ecb79e4e36c27ce55a2bcab8e9de171e76bcdb77415095e8b212e3';
const KT3 = '7dbb7614a677e1cfc0512f2e876a3d5f4fbf0bbd8f93358e2cedd8ae415a2ee9';
const OURS = '17sSArs9dkLDbDjt9Vj3vjKz3Uw3o7pvQJ';
const ALL = { upload: true, call: true, transaction: true };
const st = (codeSha256, flags = ALL) => async () => ({ exists: true, codeSha256, flags });
const info = (fee_to = OURS, fee_bps = 15, template = 'afp-htlc/1') => async () => ({ template, lock_count: '3', settings: { fee_to, fee_bps } });
const run = (readState, readInfo = info()) => claimFeeMode({ rpc: 'r', contract: 'c', wallet: OURS, readState, readInfo });

test('AB-189: an afp-htlc/1 lock that pays our fee wallet: the page adds no fee', async () => {
  assert.strictEqual(await run(st(AFP)), 'contract');
  assert.strictEqual(await run(st('0x' + AFP.toUpperCase())), 'contract');
});

test('AB-189: a Koinos Tools lock (or any other code) keeps the page fee', async () => {
  assert.strictEqual(await run(st(KT3), async () => { throw new Error('must not be read'); }), 'page');
});

test('AB-189: an afp-htlc/1 copy that pays its fee elsewhere, or takes none, keeps the page fee', async () => {
  assert.strictEqual(await run(st(AFP), info('1KoxeNMCRjwYTmigXYrmmpXr7Gt3z7L4dL')), 'page');
  assert.strictEqual(await run(st(AFP), info(OURS, 0)), 'page');
});

test('AB-189: anything unread on mainnet stops the claim instead of guessing', async () => {
  await assert.rejects(run(async () => { throw new Error('node down'); }), /Nothing was sent/);
  await assert.rejects(run(async () => ({ exists: false })), /no lock contract/);
  await assert.rejects(run(st(AFP), async () => { throw new Error('timeout'); }), /Nothing was sent/);
  await assert.rejects(run(st(AFP), info(OURS, 15, 'something else')), /Nothing was sent/);
  await assert.rejects(run(st(AFP, { upload: true, call: true, transaction: false })), /safe way/);
});

test('AB-189: the claim uses claimFeeMode on mainnet and adds the page fee only in page mode', () => {
  const fn = js.slice(js.indexOf('async function claim('), js.indexOf('// The maker\'s offer for a first claim'));
  assert.match(fn, /const mode = isMainnet\(chain\) \? await claimFeeMode\(\{ rpc: chain\.rpc, contract, wallet: feeWallet\(\), readState: readContractState,/);
  assert.match(fn, /abi: SWAPLOCK_ABI/);
  assert.match(fn, /const fee = mode === 'page' \? claimFees\(/);
  assert.doesNotMatch(fn, /\.catch\(\(\) => null\)/, 'a failed read must not fall back to a fee');
});

test('AB-189: the pinned fingerprint is the swap lock build named in js/swaplock-abi.js', () => {
  const abi = fs.readFileSync(path.join(__dirname, '..', '..', 'js', 'swaplock-abi.js'), 'utf8');
  assert.ok(abi.startsWith('// Generated from contracts/swaplock/build/swaplock-abi.json (afp-htlc/1, wasm ' + AFP + ')'));
  assert.match(abi, /"get_info":\{"argument":"","return":"swaplock\.info"/);
  const wasm = path.join(__dirname, '..', '..', 'contracts', 'swaplock', 'build', 'release', 'swaplock.wasm');
  if (fs.existsSync(wasm)) assert.strictEqual(crypto.createHash('sha256').update(fs.readFileSync(wasm)).digest('hex'), AFP);
});
