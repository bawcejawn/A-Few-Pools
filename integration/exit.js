// AB-031 on a REAL local Koinos chain, left running by run.js (KEEP_NODE=1): the emergency single-sided exit.
// A pool of tETH and FRZ, where FRZ is a test token whose transfers can be switched to refuse (like a bridged token
// whose admin froze it). FRZ moves the balances first and only then refuses (mode 1: System.revert, mode 2:
// System.fail), the worst case for the caller.
// Found here (not in mock-vm): a refused token transfer can't be caught safely. A token that reverts reverts the whole
// transaction; a token that fails (System.fail) hands the pool an error code but KEEPS its own writes, so "catch and
// credit" would pay twice. So the provider names the frozen token (exit_liquidity hold_token) and it is never called.
// Checks: a frozen token (either way) makes remove_liquidity refuse as a whole with nothing moved; exit_liquidity pays
// tETH, burns the shares and keeps the FRZ claimable; a claim while frozen is refused and changes nothing; after
// unfreezing only the provider can claim, to any address, once; the pool still holds what it owes.
const fs = require('fs');
const path = require('path');
const { Provider, Signer, Contract, Transaction } = require('koilib');
const { LocalKoinos } = require('@roamin/local-koinos');

const D = JSON.parse(fs.readFileSync(path.join(__dirname, 'deploy.json'), 'utf8'));
const provider = new Provider([D.rpc]);
const POOL_WASM = fs.readFileSync(path.join(__dirname, '..', 'contracts', 'pool', 'build', 'release', 'pool.wasm'));
const POOL_ABI = require('../contracts/pool/build/pool-abi.json');
const FRZ_WASM = fs.readFileSync(path.join(__dirname, 'fixtures', 'freeze-token.wasm'));
const FRZ_ABI = require('./fixtures/freeze-token-abi.json');
const TOKEN_ABI = require('./fixtures/kcs4-token-abi.json');
const E8 = 100000000n;

let failures = 0;
const check = (name, ok, detail) => { if (!ok) failures++; console.log(`${ok ? 'PASS' : 'FAIL'}  exit: ${name}${detail !== undefined ? '  ' + JSON.stringify(detail, (k, v) => (typeof v === 'bigint' ? v.toString() : v)) : ''}`); };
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
const refused = async fn => { try { await fn(); return false; } catch (e) { return true; } };

async function main() {
  await new LocalKoinos().startBlockProduction();
  const owner = signerOf(D.owner), lp = signerOf(D.lp), stranger = signerOf(D.trader);
  const A = D.tokens.tETH;
  const fund = async who => send(owner, [[new Contract({ id: D.koin, abi: TOKEN_ABI, provider, signer: owner }).functions.transfer, { from: owner.address, to: who.address, value: (3000n * E8).toString() }]]);

  // the freezable token and a fresh v3 pool, each under its own throwaway key
  const fk = Signer.fromSeed('a-few-pools-freeze-token-' + Date.now()); fk.provider = provider; await fund(fk);
  const frz = new Contract({ id: fk.address, abi: FRZ_ABI, provider, signer: fk, bytecode: FRZ_WASM });
  await (await frz.deploy({ abi: JSON.stringify(FRZ_ABI), authorizesCallContract: false, authorizesTransactionApplication: false, authorizesUploadContract: false, rcLimit: await rcOf(fk) })).transaction.wait('byBlock', 60000);
  const F = fk.address;
  const pk = Signer.fromSeed('a-few-pools-exit-pool-' + Date.now()); pk.provider = provider; await fund(pk);
  const pool = new Contract({ id: pk.address, abi: POOL_ABI, provider, signer: pk, bytecode: POOL_WASM });
  // as deploy.js does it: upload with the flags off, initialize (signed by the contract key), then upload again with
  // all three flags on (AB-025)
  const up = async on => (await pool.deploy({ abi: JSON.stringify(POOL_ABI), authorizesCallContract: on, authorizesTransactionApplication: on, authorizesUploadContract: on, rcLimit: await rcOf(pk) })).transaction.wait('byBlock', 60000);
  await up(false);
  await send(pk, [[pool.functions.initialize, { owner: owner.address }]], await rcOf(pk));
  await up(true);
  const P = s => new Contract({ id: pk.address, abi: POOL_ABI, provider, signer: s }).functions;
  const tokA = s => new Contract({ id: A, abi: TOKEN_ABI, provider, signer: s }).functions;
  const tokF = s => new Contract({ id: F, abi: FRZ_ABI, provider, signer: s }).functions;
  const bal = async (fns, who) => BigInt((await fns.balance_of({ owner: who })).result?.value || 0);
  const mode = async m => send(fk, [[tokF(fk).set_mode, { mode: String(m) }]], await rcOf(fk));
  const claimable = async who => BigInt((await P(owner).get_claimable({ token: F, account: who })).result?.value || 0);
  const shares = async who => BigInt((await P(owner).get_shares({ token_a: A, token_b: F, account: who })).result?.value || 0);
  const getPool = async () => (await P(owner).get_pool({ token_a: A, token_b: F })).result;

  await send(fk, [[tokF(fk).mint, { to: lp.address, value: (100000n * E8).toString() }]], await rcOf(fk));
  await send(owner, [[P(owner).create_pool, { token_a: A, token_b: F, fee_bps: 100 }]]);
  await send(lp, [
    [tokA(lp).approve, { owner: lp.address, spender: pk.address, value: (10n * E8).toString() }],
    [tokF(lp).approve, { owner: lp.address, spender: pk.address, value: (30000n * E8).toString() }],
    [P(lp).add_liquidity, { from: lp.address, token_a: A, token_b: F, amount_a: (10n * E8).toString(), amount_b: (30000n * E8).toString(), min_shares: '1' }],
  ]);
  const s0 = await shares(lp.address);
  check('pool filled', s0 > 0n, { shares: s0 });

  const lpF = () => bal(tokF(owner), lp.address), poolF = () => bal(tokF(owner), pk.address);
  const removeAll = (n) => send(lp, [[P(lp).remove_liquidity, { from: lp.address, token_a: A, token_b: F, shares: n.toString(), min_a: '1', min_b: '1' }]]);

  // a frozen token makes a plain withdrawal fail as a whole, whichever way the token refuses; nothing moves
  for (const m of [1, 2]) {
    await mode(m);
    const f0 = await lpF(), pf0 = await poolF();
    check(`frozen FRZ (mode ${m}): remove_liquidity is refused as a whole`, await refused(() => removeAll(s0 / 2n)));
    check(`frozen FRZ (mode ${m}): shares, FRZ balances and claimable unchanged`, (await shares(lp.address)) === s0 && (await lpF()) === f0 && (await poolF()) === pf0 && (await claimable(lp.address)) === 0n);
  }

  // the emergency exit: hold FRZ back, take the tETH now (FRZ is not called, so it works however FRZ refuses)
  await mode(1);
  const a0 = await bal(tokA(owner), lp.address), f0 = await lpF(), pf0 = await poolF();
  const before = await getPool();
  const half = s0 / 2n;
  let ok = true; try { await send(lp, [[P(lp).exit_liquidity, { from: lp.address, token_a: A, token_b: F, shares: half.toString(), min_a: '1', min_b: '1', hold_token: F }]]); } catch (e) { ok = false; console.log('info:', String(e.message || e).slice(0, 200)); }
  check('exit_liquidity holding frozen FRZ goes through', ok);
  const after = await getPool();
  const gotA = (await bal(tokA(owner), lp.address)) - a0;
  const owedF = await claimable(lp.address);
  const tA = after.token_a === A;
  const dA = BigInt(tA ? before.reserve_a : before.reserve_b) - BigInt(tA ? after.reserve_a : after.reserve_b);
  const dF = BigInt(tA ? before.reserve_b : before.reserve_a) - BigInt(tA ? after.reserve_b : after.reserve_a);
  check('exit: tETH paid out in full', gotA > 0n && gotA === dA, { gotA, dA });
  check('exit: shares burned', (await shares(lp.address)) === s0 - half);
  check('exit: the FRZ share is claimable', owedF > 0n && owedF === dF, { owedF, dF });
  check('exit: no FRZ moved yet', (await lpF()) === f0 && (await poolF()) === pf0);

  // a claim while still frozen is refused (either way) and changes nothing
  for (const m of [1, 2]) {
    await mode(m);
    check(`frozen FRZ (mode ${m}): claim refused`, await refused(() => send(lp, [[P(lp).claim_balance, { token: F, account: lp.address, to: lp.address }]])));
    check(`frozen FRZ (mode ${m}): still claimable, no FRZ moved`, (await claimable(lp.address)) === owedF && (await lpF()) === f0 && (await poolF()) === pf0);
  }

  // unfrozen: only the provider can claim, to any address, once
  await mode(0);
  check('unfrozen: a stranger cannot claim the provider\'s balance', await refused(() => send(stranger, [[P(stranger).claim_balance, { token: F, account: lp.address, to: stranger.address }]])));
  const sf0 = await bal(tokF(owner), stranger.address);
  await send(lp, [[P(lp).claim_balance, { token: F, account: lp.address, to: stranger.address }]]);
  check('unfrozen: the provider claims to an address of its choice', (await bal(tokF(owner), stranger.address)) === sf0 + owedF);
  check('unfrozen: nothing left to claim', (await claimable(lp.address)) === 0n);
  check('unfrozen: a second claim is refused', await refused(() => send(lp, [[P(lp).claim_balance, { token: F, account: lp.address, to: lp.address }]])));
  await removeAll(await shares(lp.address));
  check('unfrozen: the rest withdraws normally', (await shares(lp.address)) === 0n);

  // the pool still holds what it owes
  const p = await getPool();
  const fees = BigInt(tA ? p.owner_fees_b : p.owner_fees_a), rF = BigInt(tA ? p.reserve_b : p.reserve_a);
  check('pool FRZ balance covers reserves + owner fees', (await bal(tokF(owner), pk.address)) >= rF + fees, { held: await bal(tokF(owner), pk.address), rF, fees });

  console.log(failures ? `EXIT TEST: ${failures} FAILED` : 'EXIT TEST: PASS');
  if (!process.env.KEEP_NODE) await new LocalKoinos().stopNode();
  process.exit(failures ? 1 : 0);
}
main().catch(e => { console.error('FATAL', e); process.exit(1); });
