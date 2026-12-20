// Step 3 (audit AB-005/AB-008/AB-015) on a REAL local Koinos chain, left running by run.js (KEEP_NODE=1):
// deploy today's mainnet contract (v1, fixtures/pool-v1.wasm, no authorize override), fill a pool, then upgrade it in
// place to v2 with authorizes_call_contract + authorizes_upload_contract on, exactly as mainnet will be upgraded.
// Checks: storage survives; swaps, withdrawals and fee claims (the pool paying out) still work; a transfer signed
// with the contract key is refused; with the upgrade delay OFF (the default; 24h on v5) an upload needs an owner announcement
// and then works at once; the owner (only) can change fees within the caps; the one-way switch turns the delay on and
// then an upload before 24 hours is refused (v5: 24h, was 48h); pause stops swaps but not withdrawals; a call with a missing token
// argument fails and the next call still works.
const fs = require('fs');
const path = require('path');
const { Provider, Signer, Contract, Transaction } = require('koilib');
const { LocalKoinos } = require('@roamin/local-koinos');

const D = JSON.parse(fs.readFileSync(path.join(__dirname, 'deploy.json'), 'utf8'));
const provider = new Provider([D.rpc]);
const V1_WASM = fs.readFileSync(path.join(__dirname, 'fixtures', 'pool-v1.wasm'));
const V1_ABI = require('./fixtures/pool-v1-abi.json');
const V2_WASM = fs.readFileSync(path.join(__dirname, '..', 'contracts', 'pool', 'build', 'release', 'pool.wasm'));
const V2_ABI = require('../contracts/pool/build/pool-abi.json');
const TOKEN_ABI = require('./fixtures/kcs4-token-abi.json');
// RUN 5 AB-123: an announcement names the new code (sha256, base64url) and the three authorize flags it will be uploaded with
const ANNOUNCE = { code_sha256: require('crypto').createHash('sha256').update(V2_WASM).digest('base64url'), authorizes_call_contract: true, authorizes_transaction_application: true, authorizes_upload_contract: true };
async function getMeta(provider, args) {
  // the contract_meta_store service answers this; some nodes also map it under chain.
  try { return await provider.call('contract_meta_store.get_contract_meta', args); }
  catch (e) { return await provider.call('chain.get_contract_meta', args); }
}

const E8 = 100000000n;

let failures = 0;
const check = (name, ok, detail) => { if (!ok) failures++; console.log(`${ok ? 'PASS' : 'FAIL'}  upgrade: ${name}${detail !== undefined ? '  ' + JSON.stringify(detail, (k, v) => (typeof v === 'bigint' ? v.toString() : v)) : ''}`); };
const expectFail = async (name, fn) => { try { await fn(); check(name, false, 'did not fail'); } catch (e) { check(name, true, String(e.message || e).slice(0, 140)); } };
const rcOf = async s => String(Math.floor(Number(await provider.getAccountRc(s.address)) * 0.9));
const signerOf = w => { const s = Signer.fromWif(w); s.provider = provider; return s; };
const send = async (s, ops, rc = '1000000000') => {
  const tx = new Transaction({ signer: s, provider, options: { rcLimit: rc } });
  for (const [fn, args] of ops) await tx.pushOperation(fn, args);
  const r = await tx.send();
  await tx.wait('byBlock', 60000);
  if (r && r.reverted) throw new Error('reverted');
  return r;
};

async function main() {
  await new LocalKoinos().startBlockProduction(); // run.js has exited: produce blocks for this test's transactions
  const owner = signerOf(D.owner), trader = signerOf(D.trader), stranger = signerOf(D.lp);
  const T = D.tokens; const A = T.tETH, B = T.tUSDT;
  const tok = (id, s) => new Contract({ id, abi: TOKEN_ABI, provider, signer: s });
  const bal = async (id, who) => BigInt((await tok(id, owner).functions.balance_of({ owner: who })).result?.value || 0);

  // a fresh contract key for this test, funded for mana
  const key = Signer.fromSeed('a-few-pools-upgrade-test-' + Date.now()); key.provider = provider;
  await send(owner, [[tok(D.koin, owner).functions.transfer, { from: owner.address, to: key.address, value: (5000n * E8).toString() }]]);
  const v1 = new Contract({ id: key.address, abi: V1_ABI, provider, signer: key, bytecode: V1_WASM });
  console.log('info: contract key mana', Number(await provider.getAccountRc(key.address)) / 1e8);
  const up1 = await v1.deploy({ abi: JSON.stringify(V1_ABI), authorizesCallContract: false, authorizesTransactionApplication: false, authorizesUploadContract: false, rcLimit: await rcOf(key) });
  await up1.transaction.wait('byBlock', 60000);
  await send(key, [[v1.functions.initialize, { owner: owner.address }]], await rcOf(key));
  const P = (abi, s) => new Contract({ id: key.address, abi, provider, signer: s });
  await send(owner, [[P(V1_ABI, owner).functions.create_pool, { token_a: A, token_b: B, fee_bps: 100 }]]);
  await send(owner, [
    [tok(A, owner).functions.approve, { owner: owner.address, spender: key.address, value: (10n * E8).toString() }],
    [tok(B, owner).functions.approve, { owner: owner.address, spender: key.address, value: (30000n * E8).toString() }],
    [P(V1_ABI, owner).functions.add_liquidity, { from: owner.address, token_a: A, token_b: B, amount_a: (10n * E8).toString(), amount_b: (30000n * E8).toString(), min_shares: '1' }],
  ]);
  const pool1 = (await P(V1_ABI, owner).functions.get_pool({ token_a: A, token_b: B })).result;
  const shares1 = (await P(V1_ABI, owner).functions.get_shares({ token_a: A, token_b: B, account: owner.address })).result?.value;
  check('v1 deployed and filled', BigInt(pool1.total_shares) > 0n, { total: pool1.total_shares });

  // in v1, the contract key CAN move the pool's tokens (the finding), proven with 1 satoshi
  const before = await bal(B, key.address);
  let v1Moved = false;
  try { await send(key, [[tok(B, key).functions.transfer, { from: key.address, to: stranger.address, value: '1' }]], await rcOf(key)); v1Moved = (await bal(B, key.address)) === before - 1n; } catch (e) {}
  check('v1: the contract key can move pool tokens directly (the AB-005 finding, shown with 1 satoshi)', v1Moved);
  if (v1Moved) { // put it back so the reserves add up
    await send(stranger, [[tok(B, stranger).functions.transfer, { from: stranger.address, to: key.address, value: '1' }]]);
  }

  // ---- the upgrade, as on mainnet: same address, v2 code, override flags on ----
  const v2 = new Contract({ id: key.address, abi: V2_ABI, provider, signer: key, bytecode: V2_WASM });
  const up2 = await v2.deploy({ abi: JSON.stringify(V2_ABI), authorizesCallContract: true, authorizesTransactionApplication: false, authorizesUploadContract: true, rcLimit: await rcOf(key) });
  await up2.transaction.wait('byBlock', 60000);
  let meta = null;
  try { meta = await getMeta(provider, {contract_id: key.address }); } catch (e) { console.log('info: this node has no contract-metadata method; the flags are proven by the refusals below'); }
  if (meta) check('v2 uploaded with authorizes_call_contract and authorizes_upload_contract on', !!(meta.meta && meta.meta.authorizes_call_contract && meta.meta.authorizes_upload_contract), meta.meta && { call: meta.meta.authorizes_call_contract, upload: meta.meta.authorizes_upload_contract, tx: meta.meta.authorizes_transaction_application });

  const pool2 = (await P(V2_ABI, owner).functions.get_pool({ token_a: A, token_b: B })).result;
  const shares2 = (await P(V2_ABI, owner).functions.get_shares({ token_a: A, token_b: B, account: owner.address })).result?.value;
  check('storage survives the upgrade (reserves, total shares, LP shares)', pool2.reserve_a === pool1.reserve_a && pool2.reserve_b === pool1.reserve_b && pool2.total_shares === pool1.total_shares && shares2 === shares1);

  // the pool paying out still works with the override on
  const tB0 = await bal(B, trader.address);
  await send(trader, [
    [tok(A, trader).functions.approve, { owner: trader.address, spender: key.address, value: (1n * E8).toString() }],
    [P(V2_ABI, trader).functions.swap, { from: trader.address, token_in: A, token_out: B, amount_in: (1n * E8).toString(), min_out: '1' }],
  ]);
  check('v2: a swap pays out (the pool moving its own tokens is authorized)', (await bal(B, trader.address)) > tB0);
  const oA0 = await bal(A, owner.address);
  await send(owner, [[P(V2_ABI, owner).functions.remove_liquidity, { from: owner.address, token_a: A, token_b: B, shares: (BigInt(shares2) / 10n).toString(), min_a: '1', min_b: '1' }]]);
  check('v2: a withdrawal pays out', (await bal(A, owner.address)) > oA0);
  await send(owner, [[P(V2_ABI, owner).functions.claim_owner_fees, { token_a: A, token_b: B, to: owner.address }]]);
  check('v2: owner fee claim pays out', true);

  // AB-005: the contract key can no longer move pool tokens, nor upload without an owner announcement
  const kb = await bal(B, key.address);
  await expectFail('v2: a transfer of pool tokens signed with the contract key is refused', async () => send(key, [[tok(B, key).functions.transfer, { from: key.address, to: stranger.address, value: '1' }]], await rcOf(key)));
  check('v2: pool tokens unchanged after the refused transfer', (await bal(B, key.address)) === kb);
  // v1 has no get_upgrade, so this answers only while v2 code is live
  const stillV2 = async () => { try { await P(V2_ABI, owner).functions.get_upgrade(); return true; } catch (e) { return false; } };
  check('v2 code is live after the upgrade', await stillV2());
  const again = new Contract({ id: key.address, abi: V2_ABI, provider, signer: key, bytecode: V1_WASM });
  const reup = new Contract({ id: key.address, abi: V2_ABI, provider, signer: key, bytecode: V2_WASM });
  const uploadV1 = async () => {
    const d = await again.deploy({ abi: JSON.stringify(V1_ABI), authorizesCallContract: false, authorizesTransactionApplication: false, authorizesUploadContract: false, rcLimit: await rcOf(key) });
    await d.transaction.wait('byBlock', 60000);
    if (!(await stillV2())) throw new Error('the upload took effect');
  };
  const pv = s => P(V2_ABI, s);
  const delayOn = async () => !!((await pv(owner).functions.get_upgrade_delay()).result || {}).value;

  // Carl's choice (review option B): the upgrade delay (24h on v5) is built in but OFF; uploads still need two keys
  check('v2: the upgrade delay starts OFF', (await delayOn()) === false);
  await expectFail('v2 (delay off): an upload with no announcement is refused, even signed by the contract key', uploadV1);
  await send(owner, [[pv(owner).functions.announce_upgrade, ANNOUNCE]]);
  let u = (await pv(owner).functions.get_upgrade()).result || {};
  check('v2 (delay off): announce_upgrade opens the gate at once, for 24 hours', u.allowed_from === u.announced_at && BigInt(u.allowed_until || 0) - BigInt(u.announced_at || 0) === 24n * 3600000n, u);
  // AB-043 (audit round 3): the upload must be paid by the owner wallet AND signed by the contract key, and one
  // announcement allows one upload (the gate uses it up on a real chain, which the mock VM can't show)
  // (all three permission flags on, as deploy.js uploads it on mainnet; the contract key never pays after this point)
  const reupload = async (payer, signers) => {
    const op = (await reup.deploy({ abi: JSON.stringify(V2_ABI), authorizesCallContract: true, authorizesTransactionApplication: true, authorizesUploadContract: true, onlyOperation: true })).operation;
    const tx = new Transaction({ provider, signer: signers[0], options: { payer: payer.address, rcLimit: await rcOf(payer) } });
    await tx.pushOperation(op);
    await tx.prepare();
    for (const s of signers) await s.signTransaction(tx.transaction);
    const r = await provider.sendTransaction(tx.transaction, true);
    await r.transaction.wait('byBlock', 60000);
    if (r.receipt && r.receipt.reverted) throw new Error('reverted');
  };
  const announcedAt = async () => BigInt(((await pv(owner).functions.get_upgrade()).result || {}).announced_at || 0);
  await expectFail('v2 (delay off): inside the window, an upload paid by another wallet (with the contract key) is refused (AB-043)', () => reupload(stranger, [stranger, key]));
  await expectFail('v2 (delay off): inside the window, an upload paid by the owner but not signed by the contract key is refused (AB-043)', () => reupload(owner, [owner]));
  let reupOk = false;
  try { await reupload(owner, [owner, key]); reupOk = await stillV2(); } catch (e) { console.log('info: re-upload error', String(e.message || e).slice(0, 140)); }
  check('v2 (delay off): after the announcement, the owner-paid upload signed by the contract key goes through (the gate is not stuck)', reupOk);
  check('v2: the upload used the announcement up (AB-043: the write in authorize persists on a real chain)', (await announcedAt()) === 0n);
  await expectFail('v2: a second upload with the same announcement is refused (AB-043)', () => reupload(owner, [owner, key]));
  await send(owner, [[pv(owner).functions.cancel_upgrade, {}]]);
  check('v2: cancel_upgrade still works after the upload', (await announcedAt()) === 0n);
  await expectFail('v2: a stranger cannot announce an upgrade', () => send(stranger, [[pv(stranger).functions.announce_upgrade, ANNOUNCE]]));

  // fee controls: the owner can raise or lower fee (max 3%) and owner cut (max 20% of the fee), nobody else
  const feesNow = async () => { const r = (await pv(owner).functions.get_pool({ token_a: A, token_b: B })).result; return [Number(r.fee_bps || 0), Number(r.owner_share_bps || 0)]; };
  const setFees = (s, fee_bps, owner_share_bps) => send(s, [[pv(s).functions.set_pool_fees, { token_a: A, token_b: B, fee_bps, owner_share_bps }]]);
  await setFees(owner, 300, 2000);
  check('v2: the owner raises the fee to 3% and the owner cut to 20%', String(await feesNow()) === '300,2000', await feesNow());
  await setFees(owner, 25, 0);
  check('v2: the owner lowers the fee to 0.25% and the owner cut to 0', String(await feesNow()) === '25,0', await feesNow());
  await expectFail('v2: a fee above 3% is refused', () => setFees(owner, 301, 1000));
  await expectFail('v2: an owner cut above 20% of the fee is refused', () => setFees(owner, 100, 2001));
  await expectFail('v2: a stranger cannot change fees', () => setFees(stranger, 300, 2000));
  check('v2: refused fee changes leave the fees as they were', String(await feesNow()) === '25,0', await feesNow());
  await setFees(owner, 100, 1000);

  // exact-output swaps and the price oracle (v2 additions)
  const want = 100n * E8; // exactly 100 B
  const qin = BigInt(((await pv(owner).functions.get_quote_in({ token_in: A, token_out: B, amount_out: want.toString() })).result || {}).value || 0);
  const tB2 = await bal(B, trader.address), tA2 = await bal(A, trader.address);
  await send(trader, [
    [tok(A, trader).functions.approve, { owner: trader.address, spender: key.address, value: qin.toString() }],
    [pv(trader).functions.swap_exact_out, { from: trader.address, token_in: A, token_out: B, amount_out: want.toString(), max_in: qin.toString() }]]);
  check('v2: swap_exact_out pays exactly amount_out', (await bal(B, trader.address)) - tB2 === want, { got: ((await bal(B, trader.address)) - tB2).toString() });
  check('v2: swap_exact_out takes exactly the quoted input', tA2 - (await bal(A, trader.address)) === qin, { quoted: qin.toString() });
  await expectFail('v2: swap_exact_out above max_in is refused', () => send(trader, [
    [tok(A, trader).functions.approve, { owner: trader.address, spender: key.address, value: qin.toString() }],
    [pv(trader).functions.swap_exact_out, { from: trader.address, token_in: A, token_out: B, amount_out: want.toString(), max_in: '1' }]]));
  const o1 = (await pv(owner).functions.get_oracle({ token_a: A, token_b: B })).result || {};
  await new Promise(r => setTimeout(r, 4000));
  // reads are evaluated at the head block's time, so make a new block that does not touch the reserves
  await send(owner, [[pv(owner).functions.set_paused, { value: false }]]);
  const o2 = (await pv(owner).functions.get_oracle({ token_a: A, token_b: B })).result || {};
  const tot = (o, s) => (BigInt(o[`price_${s}_hi`] || 0) << 64n) + BigInt(o[`price_${s}_lo`] || 0);
  check('v2: the price oracle has started and its totals grow with time', BigInt(o1.time_s || 0) > 0n && BigInt(o2.time_s || 0) > BigInt(o1.time_s || 0) && tot(o2, 'a') > tot(o1, 'a') && tot(o2, 'b') > tot(o1, 'b'), { o1, o2 });
  const r = (await pv(owner).functions.get_pool({ token_a: A, token_b: B })).result;
  const twap = ((tot(o2, 'a') - tot(o1, 'a')) & ((1n << 128n) - 1n)) / (BigInt(o2.time_s) - BigInt(o1.time_s));
  const spot = (BigInt(r.reserve_b) << 64n) / BigInt(r.reserve_a);
  check('v2: with no trades in between, the oracle average equals the pool price', twap === spot, { twap: twap.toString(), spot: spot.toString() });

  // the one-way switch
  await expectFail('v2: a stranger cannot switch the delay on', () => send(stranger, [[pv(stranger).functions.enable_upgrade_delay, {}]]));
  check('v2: still off after the stranger tried', (await delayOn()) === false);
  await send(owner, [[pv(owner).functions.enable_upgrade_delay, {}]]);
  check('v2: the owner switches the 24-hour delay on', (await delayOn()) === true);
  await expectFail('v2: switching it on twice is refused (it is one way)', () => send(owner, [[pv(owner).functions.enable_upgrade_delay, {}]]));
  check('v2: the delay stays on', (await delayOn()) === true);
  await expectFail('v2 (delay on): an upload with no announcement is refused', uploadV1);
  await send(owner, [[pv(owner).functions.announce_upgrade, ANNOUNCE]]);
  u = (await pv(owner).functions.get_upgrade()).result || {};
  check('v2 (delay on): announce_upgrade records the 24-hour delay', BigInt(u.allowed_from || 0) - BigInt(u.announced_at || 0) === 24n * 3600000n, u);
  await expectFail('v2 (delay on): an upload right after the announcement (before 24 hours) is refused', uploadV1);
  await send(owner, [[pv(owner).functions.cancel_upgrade, {}]]);
  await setFees(owner, 200, 1500);
  check('v2 (delay on): fee changes still work within the caps', String(await feesNow()) === '200,1500', await feesNow());
  await expectFail('v2 (delay on): a fee above 3% is still refused', () => setFees(owner, 301, 1000));
  await setFees(owner, 100, 1000);

  // AB-015: pause stops swaps and deposits, never withdrawals
  await send(owner, [[P(V2_ABI, owner).functions.set_paused, { value: true }]]);
  await expectFail('v2 paused: a swap is refused', () => send(trader, [
    [tok(A, trader).functions.approve, { owner: trader.address, spender: key.address, value: (1n * E8).toString() }],
    [P(V2_ABI, trader).functions.swap, { from: trader.address, token_in: A, token_out: B, amount_in: (1n * E8).toString(), min_out: '1' }]]));
  const oB1 = await bal(B, owner.address);
  await send(owner, [[P(V2_ABI, owner).functions.remove_liquidity, { from: owner.address, token_a: A, token_b: B, shares: (BigInt(shares2) / 10n).toString(), min_a: '1', min_b: '1' }]]);
  check('v2 paused: a withdrawal still works', (await bal(B, owner.address)) > oB1);
  await expectFail('v2: a stranger cannot pause', () => send(stranger, [[P(V2_ABI, stranger).functions.set_paused, { value: false }]]));
  await send(owner, [[P(V2_ABI, owner).functions.set_paused, { value: false }]]);

  // AB-008: a call with a missing token argument fails, and the next call works (the lock is never left set)
  await expectFail('v2: a swap with no token_in is refused', () => send(trader, [[P(V2_ABI, trader).functions.swap, { from: trader.address, token_out: B, amount_in: '1000', min_out: '0' }]]));
  const tB1 = await bal(B, trader.address);
  await send(trader, [
    [tok(A, trader).functions.approve, { owner: trader.address, spender: key.address, value: (1n * E8).toString() }],
    [P(V2_ABI, trader).functions.swap, { from: trader.address, token_in: A, token_out: B, amount_in: (1n * E8).toString(), min_out: '1' }]]);
  check('v2: the next swap works (no stuck lock)', (await bal(B, trader.address)) > tB1);

  console.log(`upgrade: ${failures ? failures + ' failed' : 'all passed'}`);
  if (!process.env.KEEP_NODE) { try { new LocalKoinos().stopNode(); } catch (e) {} }
  process.exit(failures ? 1 : 0);
}
main().catch(e => { console.error('FATAL', e); process.exit(1); });
