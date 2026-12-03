// Rehearses the MAINNET v2 -> v3 upgrade runbook command by command on the private chain left running by run.js
// (KEEP_NODE=1): a v2 contract set up like today's mainnet one (contracts/pool code as of 2 Dec 2026, with the call and
// upload flags on), then exactly the deploy.js commands the owner will type (keygen-payer, preflight, status, upgrade,
// verify, lockout-test, reupload), with the owner's announce and cancel sent the way the pools page owner panel sends
// them. Uses its own temporary key files, never pool-contract.key or upload-payer.key.
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFile } = require('child_process');
const { Provider, Signer, Contract, Transaction } = require('koilib');
const { LocalKoinos } = require('@roamin/local-koinos');

const D = JSON.parse(fs.readFileSync(path.join(__dirname, 'deploy.json'), 'utf8'));
const provider = new Provider([D.rpc]);
const POOL_DIR = path.join(__dirname, '..', 'contracts', 'pool');
const V2_WASM = fs.readFileSync(path.join(__dirname, 'fixtures', 'pool-v2.wasm'));
const V2_ABI = require('./fixtures/pool-v2-abi.json');
const V3_ABI = require('../contracts/pool/build/pool-abi.json');
const TOKEN_ABI = require('./fixtures/kcs4-token-abi.json');
const E8 = 100000000n;
let failures = 0;
const check = (name, ok, detail) => { if (!ok) failures++; console.log(`${ok ? 'PASS' : 'FAIL'}  runbook: ${name}${detail ? '  ' + String(detail).replace(/\s+/g, ' ').slice(0, 300) : ''}`); };
const signerOf = w => { const s = Signer.fromWif(w); s.provider = provider; return s; };
const send = async (s, ops, rc = '1000000000') => {
  const tx = new Transaction({ signer: s, provider, options: { rcLimit: rc } });
  for (const [fn, args] of ops) await tx.pushOperation(fn, args);
  const r = await tx.send(); await tx.wait('byBlock', 60000);
  if (r && r.reverted) throw new Error('reverted');
};
// async on purpose: this process produces the chain's blocks, so it must never block while deploy.js waits
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'afp-runbook-'));
const KEYFILE = path.join(tmp, 'pool-contract.key');
const PAYERFILE = path.join(tmp, 'upload-payer.key');
const deployJsWith = (keyfile, ...args) => new Promise(ok => {
  console.log(`\n$ node deploy.js ${args.join(' ')}`);
  execFile(process.execPath, ['deploy.js', ...args], { cwd: POOL_DIR, env: { ...process.env, POOL_KEY: keyfile, UPLOAD_PAYER_KEY: PAYERFILE, KOIN_ID: D.koin, POOL_TOKENS: [D.koin, D.tokens.tETH, D.tokens.tUSDT].join(',') } }, (err, stdout, stderr) => {
    const out = String(stdout) + String(stderr); process.stdout.write(out.split('\n').map(l => '  | ' + l).join('\n') + '\n'); ok({ code: err ? err.code || 1 : 0, out });
  });
});
const deployJs = (...args) => deployJsWith(KEYFILE, ...args);

(async () => {
  await new LocalKoinos().startBlockProduction();
  const owner = signerOf(D.owner), trader = signerOf(D.trader);
  const A = D.tokens.tETH, B = D.tokens.tUSDT;
  const tok = (id, s) => new Contract({ id, abi: TOKEN_ABI, provider, signer: s });
  const rcOf = async a => String(Math.floor(Number(await provider.getAccountRc(a)) * 0.9));

  // today's mainnet situation: a v2 contract made with deploy.js keygen, owned by the owner wallet, call + upload flags
  // on, transaction-application flag off, with a filled pool and a KOIN pool
  const kg = await deployJs('keygen');
  const contract = (kg.out.match(/Contract address: (\w+)/) || [])[1];
  if (!contract) throw new Error('keygen failed');
  const key = signerOf(fs.readFileSync(KEYFILE, 'utf8').trim()); // the test's own throwaway key
  await send(owner, [[tok(D.koin, owner).functions.transfer, { from: owner.address, to: contract, value: (5000n * E8).toString() }]]);
  const v2 = new Contract({ id: contract, abi: V2_ABI, provider, signer: key, bytecode: V2_WASM });
  const upV2 = async on => (await v2.deploy({ abi: JSON.stringify(V2_ABI), authorizesCallContract: on, authorizesTransactionApplication: false, authorizesUploadContract: on, rcLimit: await rcOf(contract) })).transaction.wait('byBlock', 60000);
  await upV2(false);
  await send(key, [[v2.functions.initialize, { owner: owner.address }]], '100000000');
  await upV2(true);
  const P = (abi, s) => new Contract({ id: contract, abi, provider, signer: s });
  await send(owner, [[P(V2_ABI, owner).functions.create_pool, { token_a: A, token_b: B, fee_bps: 100 }]]);
  await send(owner, [
    [tok(A, owner).functions.approve, { owner: owner.address, spender: contract, value: (10n * E8).toString() }],
    [tok(B, owner).functions.approve, { owner: owner.address, spender: contract, value: (30000n * E8).toString() }],
    [P(V2_ABI, owner).functions.add_liquidity, { from: owner.address, token_a: A, token_b: B, amount_a: (10n * E8).toString(), amount_b: (30000n * E8).toString(), min_shares: '1' }],
  ]);
  // a KOIN pool too, so the KOIN on the contract is part pool money, part leftover mana funding (like mainnet)
  await send(owner, [[P(V2_ABI, owner).functions.create_pool, { token_a: D.koin, token_b: A, fee_bps: 300 }]]);
  await send(owner, [
    [tok(A, owner).functions.approve, { owner: owner.address, spender: contract, value: (1n * E8).toString() }],
    [P(V2_ABI, owner).functions.add_liquidity, { from: owner.address, token_a: D.koin, token_b: A, amount_a: (300n * E8).toString(), amount_b: (1n * E8).toString(), min_shares: '1' }],
  ]);
  const poolBefore = (await P(V2_ABI, owner).functions.get_pool({ token_a: A, token_b: B })).result;
  const upgradeInfo = async () => (await P(V3_ABI, owner).functions.get_upgrade()).result || {};

  // the runbook, in order
  let r = await deployJs('upgrade', contract, D.rpc, '--yes');
  check('upgrade without an upload wallet sends nothing and says how to make one', r.code !== 0 && /keygen-payer/.test(r.out) && /Nothing was sent/.test(r.out));
  r = await deployJs('keygen-payer');
  const payerAddr = (r.out.match(/Upload wallet address: (\w+)/) || [])[1];
  check('keygen-payer makes the upload wallet', !!payerAddr && fs.existsSync(PAYERFILE));
  r = await deployJs('preflight', contract, D.rpc);
  check('preflight shows the upload wallet and its mana', r.code === 0 && new RegExp('Upload wallet ' + payerAddr + ' +mana').test(r.out), r.out.slice(-400));
  await send(owner, [[tok(D.koin, owner).functions.transfer, { from: owner.address, to: payerAddr, value: (500n * E8).toString() }]]);
  r = await deployJs('status', contract, D.rpc);
  check('status (read-only) runs on v2', r.code === 0 && /upgrade delay: OFF/.test(r.out), r.out.slice(-300));
  r = await deployJs('lockout-test', contract, D.rpc);
  check('lockout-test refuses to run while v2 is live (it would really move a satoshi)', r.code !== 0 && /new code is not live/.test(r.out));
  r = await deployJs('preflight', contract, D.rpc);
  check('preflight (read-only) says OK on a healthy v2 contract with a funded upload wallet', r.code === 0 && /Live code: v2/.test(r.out) && /PREFLIGHT OK/.test(r.out), r.out.slice(-400));
  check('preflight lists the pools and their books', /pool .*fee 100 bps/.test(r.out) && /held 5300 +pools' books 300 +extra 5000\b/.test(r.out), r.out.slice(0, 900));
  r = await deployJs('upgrade', contract, D.rpc);
  check('upgrade without --yes sends nothing', r.code !== 0 && /--yes/.test(r.out));
  r = await deployJs('upgrade', contract, D.rpc, '--yes');
  check('upgrade with no announcement sends nothing', r.code !== 0 && /No upgrade is announced/.test(r.out));
  // owner panel: Announce upgrade (delay off: the 24-hour window opens at once)
  await send(owner, [[P(V2_ABI, owner).functions.announce_upgrade, {}]]);
  const contractRc = String(await provider.getAccountRc(contract));
  r = await deployJs('upgrade', contract, D.rpc, '--yes');
  check('upgrade --yes puts the new code live, owner unchanged, all three flags on', r.code === 0 && /Done: the new code is live/.test(r.out), r.out.slice(-300));
  check('the upload wallet paid: the pool spent none of its own mana (AB-023)', String(await provider.getAccountRc(contract)) === contractRc);
  r = await deployJs('upgrade', contract, D.rpc, '--yes');
  check('running upgrade a second time does nothing', r.code === 0 && /already runs this build/.test(r.out));
  // owner panel: Cancel upgrade
  await send(owner, [[P(V3_ABI, owner).functions.cancel_upgrade, {}]]);
  check('cancel closes the window', !Number((await upgradeInfo()).announced_at || 0));
  const poolAfter = (await P(V3_ABI, owner).functions.get_pool({ token_a: A, token_b: B })).result;
  check('pool reserves and shares unchanged by the upgrade', poolAfter.reserve_a === poolBefore.reserve_a && poolAfter.reserve_b === poolBefore.reserve_b && poolAfter.total_shares === poolBefore.total_shares);
  r = await deployJs('verify', contract, D.rpc);
  // this local node cannot show flags (mainnet nodes can); lockout-test below proves them by behaviour here
  check('verify runs and shows all three flags on (or says this node cannot show them)', r.code === 0 && (/cannot show code fingerprints or flags/.test(r.out) || (/authorizes_call_contract +true/.test(r.out) && /authorizes_upload_contract +true/.test(r.out) && /authorizes_transaction_application true/.test(r.out))), r.out);
  r = await deployJs('lockout-test', contract, D.rpc);
  check('lockout-test: the contract key can neither move pool funds nor make the pool pay mana', r.code === 0 && (r.out.match(/PASS/g) || []).length === 2, r.out.slice(-300));
  r = await deployJs('reupload', contract, D.rpc, '--yes');
  check('reupload with no announcement sends nothing', r.code !== 0 && /No upgrade is announced/.test(r.out));
  r = await deployJs('status', contract, D.rpc);
  check('status after the upgrade: not paused, delay OFF, no announcement open', r.code === 0 && /Paused: no/.test(r.out) && /upgrade delay: OFF/.test(r.out) && /Upgrade announcement: none open/.test(r.out) , r.out.slice(0, 900));
  check('status shows the pool fees and a checked exact-output quote', /fee 1\.00%  owner cut 10% of the fee/.test(r.out) && /exact-output quote: .*\(checked/.test(r.out) && !/send Claude/.test(r.out), r.out.slice(-900));
  // owner panel: Announce upgrade (delay off: the 24-hour window opens at once)
  await send(owner, [[P(V3_ABI, owner).functions.announce_upgrade, {}]]);
  r = await deployJs('status', contract, D.rpc);
  check('status shows the open announcement and says to cancel it', r.code === 0 && /Upgrade announcement: OPEN since/.test(r.out) && /Cancel upgrade/.test(r.out), r.out.slice(0, 600));
  r = await deployJs('reupload', contract, D.rpc, '--yes');
  check('reupload inside the window goes through the new gate', r.code === 0 && /PASS/.test(r.out), r.out.slice(-300));
  // owner panel: Cancel upgrade
  await send(owner, [[P(V3_ABI, owner).functions.cancel_upgrade, {}]]);
  check('cancel closes the window', !Number(((await P(V3_ABI, owner).functions.get_upgrade()).result || {}).announced_at || 0));
  r = await deployJs('reupload', contract, D.rpc, '--yes');
  check('after cancel, reupload sends nothing', r.code !== 0 && /No upgrade is announced/.test(r.out));
  check('the delay switch is still OFF', !((await P(V3_ABI, owner).functions.get_upgrade_delay()).result || {}).value);
  // the pool still trades after all of it
  const x = BigInt((await tok(B, trader).functions.balance_of({ owner: trader.address })).result?.value || 0);
  await send(trader, [
    [tok(A, trader).functions.approve, { owner: trader.address, spender: contract, value: (E8 / 10n).toString() }],
    [P(V3_ABI, trader).functions.swap, { from: trader.address, token_in: A, token_out: B, amount_in: (E8 / 10n).toString(), min_out: '1' }]]);
  check('a swap still pays out afterwards', BigInt((await tok(B, trader).functions.balance_of({ owner: trader.address })).result?.value || 0) > x);
  r = await deployJs('status', contract, D.rpc);
  check('status after a swap on the new code: the oracle has a reading', r.code === 0 && /oracle: running/.test(r.out), r.out.slice(-900));
  // deploy refuses an address that already has a contract (it would switch the protections off for a moment)
  r = await deployJs('deploy', owner.address, D.rpc);
  check('deploy refuses an existing contract and sends nothing', r.code !== 0 && /already a contract at this address/.test(r.out) && /Nothing was sent/.test(r.out));
  // lockout-test must FAIL on a contract whose transaction-application flag is off (call flag on), not print PASS
  const bad = Signer.fromSeed('a-few-pools-bad-flags-' + Date.now()); bad.provider = provider;
  const BADKEY = path.join(tmp, 'bad.key');
  fs.writeFileSync(BADKEY, bad.getPrivateKey('wif'));
  await send(owner, [[tok(D.koin, owner).functions.transfer, { from: owner.address, to: bad.address, value: (300n * E8).toString() }]]);
  const V3_WASM = fs.readFileSync(path.join(POOL_DIR, 'build', 'release', 'pool.wasm'));
  const b3 = new Contract({ id: bad.address, abi: V3_ABI, provider, signer: bad, bytecode: V3_WASM });
  const upB = async on => (await b3.deploy({ abi: JSON.stringify(V3_ABI), authorizesCallContract: on, authorizesTransactionApplication: false, authorizesUploadContract: on, rcLimit: await rcOf(bad.address) })).transaction.wait('byBlock', 60000);
  await upB(false);
  await send(bad, [[b3.functions.initialize, { owner: owner.address }]], '100000000');
  await upB(true);
  r = await deployJsWith(BADKEY, 'lockout-test', bad.address, D.rpc);
  check('lockout-test FAILS when the pool can still be made to pay mana (no false PASS)', r.code !== 0 && /FAIL +the chain accepted a transaction paid with the pool's own mana/.test(r.out) && (r.out.match(/PASS/g) || []).length === 1, r.out.slice(-300));
  fs.rmSync(tmp, { recursive: true, force: true });
  console.log(`\nmainnet runbook rehearsal: ${failures ? failures + ' FAILED' : 'all steps passed'}`);
  if (!process.env.KEEP_NODE) { try { new LocalKoinos().stopNode(); } catch (e) {} }
  process.exit(failures ? 1 : 0);
})().catch(e => { console.error('runbook rehearsal FAILED:', e.message || e); process.exit(1); });
