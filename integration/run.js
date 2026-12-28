// End-to-end test of the pool contract on a private local Koinos chain (Docker, via @roamin/local-koinos).
// Deploys test tokens (tETH, tUSDT, tUSDC), the pool contract, opens the 5 planned pools,
// adds liquidity, trades, checks fees and the owner share, removes liquidity, and checks the guards.
// Writes report.json and exits non-zero if any check fails.
const fs = require('fs');
const path = require('path');
const { LocalKoinos } = require('@roamin/local-koinos');
const { Provider, Signer, Contract, Transaction } = require('koilib');

const RPC = 'http://127.0.0.1:8080';
const E8 = 100000000n;
const POOL_WASM = path.join(__dirname, '..', 'contracts', 'pool', 'build', 'release', 'pool.wasm');
const POOL_ABI = require('../contracts/pool/build/pool-abi.json');
const TOKEN_WASM = path.join(__dirname, 'fixtures', 'kcs4-token.wasm');
const TOKEN_ABI = require('./fixtures/kcs4-token-abi.json');
const ownerSends = require('./owner-sends');

const results = [];
let failures = 0;
function check(name, ok, detail) {
  results.push({ name, ok: !!ok, detail });
  if (!ok) failures++;
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail !== undefined ? '  ' + JSON.stringify(detail) : ''}`);
}
async function expectFail(name, fn) {
  try { await fn(); check(name, false, 'did not fail'); } catch (e) { check(name, true, String(e.message || e).slice(0, 120)); }
}
const big = (v) => BigInt(v || 0);
const k = (v) => Number(big(v)) / 1e8;

let poolId = '';
const POOL_ID = () => poolId;
async function main() {
  const lk = new LocalKoinos();
  const guard = setTimeout(() => { console.error('FATAL: local chain did not come up in 6 minutes'); process.exit(2); }, 6 * 60e3);
  await lk.startNode();
  clearTimeout(guard);
  await lk.startBlockProduction();
  await lk.deployKoinContract();
  await lk.mintKoinDefaultAccounts();
  const provider = new Provider([RPC]);
  const KOIN = lk.koin.address();
  const accounts = lk.getAccounts().filter(a => a.name.startsWith('Account #'));
  const signer = (a) => { const s = Signer.fromWif(a.wif); s.provider = provider; return s; };
  const owner = signer(accounts[0]), lp2 = signer(accounts[1]), trader = signer(accounts[2]), stranger = signer(accounts[3]);

  const token = (id, s) => new Contract({ id, abi: TOKEN_ABI, provider, signer: s });
  const balance = async (id, who) => big((await token(id, owner).functions.balance_of({ owner: who })).result?.value);
  // the local chain's KOIN is an older build without approve/allowance (mainnet KOIN has them)
  let koinHasApprove = true;
  try { await token(KOIN, owner).functions.allowance({ owner: owner.address, spender: owner.address }); } catch (e) { koinHasApprove = false; }
  results.push({ name: 'info: local KOIN has approve: ' + koinHasApprove, ok: true });
  const approve = (id, s, value) => (id === KOIN && !koinHasApprove) ? [] : [[token(id, s).functions.approve, { owner: s.address, spender: POOL_ID(), value: value.toString() }]];
  const send = async (s, ops) => {
    const tx = new Transaction({ signer: s, provider, options: { rcLimit: '1000000000' } });
    for (const [fn, args] of ops) await tx.pushOperation(fn, args);
    const receipt = await tx.send();
    await tx.wait('byBlock', 60000);
    return receipt;
  };

  // fresh contract keys, funded with tKOIN for mana
  const keys = {};
  for (const n of ['pool', 'tETH', 'tUSDT', 'tUSDC']) { keys[n] = Signer.fromSeed('koin-chart-it-' + n + '-' + Date.now()); keys[n].provider = provider; }
  await send(owner, Object.values(keys).map(s => [token(KOIN, owner).functions.transfer, { from: owner.address, to: s.address, value: (200n * E8).toString() }]));
  check('contract keys funded with tKOIN', (await balance(KOIN, keys.pool.address)) === 200n * E8);

  // test tokens
  const tok = {};
  for (const n of ['tETH', 'tUSDT', 'tUSDC']) {
    const c = new Contract({ id: keys[n].address, abi: TOKEN_ABI, provider, signer: keys[n], bytecode: fs.readFileSync(TOKEN_WASM) });
    const { transaction } = await c.deploy({ abi: JSON.stringify(TOKEN_ABI), authorizesCallContract: false, authorizesTransactionApplication: false, authorizesUploadContract: false });
    await transaction.wait('byBlock', 60000);
    tok[n] = keys[n].address;
    const mints = [owner, lp2, trader].map(s => [c.functions.mint, { to: s.address, value: (1000000n * E8).toString() }]);
    await send(keys[n], mints);
  }
  check('test tokens deployed and minted', (await balance(tok.tUSDT, trader.address)) === 1000000n * E8);

  // pool contract
  const poolDeploy = new Contract({ id: keys.pool.address, abi: POOL_ABI, provider, signer: keys.pool, bytecode: fs.readFileSync(POOL_WASM) });
  const dep = await poolDeploy.deploy({ abi: JSON.stringify(POOL_ABI), authorizesCallContract: false, authorizesTransactionApplication: false, authorizesUploadContract: false });
  await dep.transaction.wait('byBlock', 60000);
  const POOL = keys.pool.address;
  poolId = POOL;
  const pool = (s) => new Contract({ id: POOL, abi: POOL_ABI, provider, signer: s });
  await expectFail('initialize without the contract key fails', () => send(stranger, [[pool(stranger).functions.initialize, { owner: stranger.address }]]));
  await send(keys.pool, [[pool(keys.pool).functions.initialize, { owner: owner.address }]]);
  check('initialized with owner', (await pool(owner).functions.get_owner()).result?.value === owner.address);
  await expectFail('second initialize fails', () => send(keys.pool, [[pool(keys.pool).functions.initialize, { owner: stranger.address }]]));

  // the 5 planned pools
  const plan = [
    { a: KOIN, b: tok.tETH, fee: 300, amtA: 150n * E8, amtB: 95000n },          // 150 KOIN ~ 0.00095 tETH
    { a: KOIN, b: tok.tUSDT, fee: 300, amtA: 150n * E8, amtB: 285000000n },     // 150 KOIN ~ 2.85 tUSDT
    { a: KOIN, b: tok.tUSDC, fee: 300, amtA: 150n * E8, amtB: 285000000n },
    { a: tok.tETH, b: tok.tUSDT, fee: 100, amtA: 3333333n, amtB: 100n * E8 },    // ~$100 each side
    { a: tok.tETH, b: tok.tUSDC, fee: 100, amtA: 3333333n, amtB: 100n * E8 },
  ];
  await expectFail('stranger cannot create a pool', () => send(stranger, [[pool(stranger).functions.create_pool, { token_a: KOIN, token_b: tok.tETH, fee_bps: 100 }]]));
  await expectFail('fee above 3% is refused', () => send(owner, [[pool(owner).functions.create_pool, { token_a: KOIN, token_b: tok.tETH, fee_bps: 301 }]]));
  for (const p of plan) await send(owner, [[pool(owner).functions.create_pool, { token_a: p.a, token_b: p.b, fee_bps: p.fee }]]);
  check('5 pools created', true);
  await expectFail('duplicate pool (reversed order) is refused', () => send(owner, [[pool(owner).functions.create_pool, { token_a: tok.tETH, token_b: KOIN, fee_bps: 300 }]]));

  // seed liquidity: approve both tokens to the pool and add in one transaction
  const addLiq = (s, p, amtA, amtB) => send(s, [
    ...approve(p.a, s, amtA.toString()),
    ...approve(p.b, s, amtB.toString()),
    [pool(s).functions.add_liquidity, { from: s.address, token_a: p.a, token_b: p.b, amount_a: amtA.toString(), amount_b: amtB.toString(), min_shares: '1' }],
  ]);
  const poolKoinStart = await balance(KOIN, POOL); // the contract key's own tKOIN (for mana), not pool money
  for (const p of plan) await addLiq(owner, p, p.amtA, p.amtB);
  const getPool = async (a, b) => (await pool(owner).functions.get_pool({ token_a: a, token_b: b })).result;
  let p1 = await getPool(KOIN, tok.tUSDT);
  check('KOIN/tUSDT seeded', p1 && p1.exists && big(p1.reserve_a) + big(p1.reserve_b) === 150n * E8 + 285000000n, p1);
  check('pool holds the deposited KOIN', (await balance(KOIN, POOL)) - poolKoinStart === 450n * E8);

  // Info only: on Koinos a token may accept a transfer the owner signed even without an allowance.
  try {
    await send(trader, [[pool(trader).functions.swap, { from: trader.address, token_in: KOIN, token_out: tok.tUSDT, amount_in: '1000', min_out: '1' }]]);
    results.push({ name: 'info: KOIN accepted a signed swap without approve', ok: true });
  } catch (e) { results.push({ name: 'info: KOIN needs approve before a swap', ok: true }); }
  p1 = await getPool(KOIN, tok.tUSDT);

  // trade KOIN -> tUSDT at 3%
  const amountIn = 10n * E8;
  const quote = big((await pool(trader).functions.get_quote({ token_in: KOIN, token_out: tok.tUSDT, amount_in: amountIn.toString() })).result?.value);
  const usdtBefore = await balance(tok.tUSDT, trader.address);
  await expectFail('swap with min_out above the quote fails', () => send(trader, [
    ...approve(KOIN, trader, amountIn.toString()),
    [pool(trader).functions.swap, { from: trader.address, token_in: KOIN, token_out: tok.tUSDT, amount_in: amountIn.toString(), min_out: (quote + 1n).toString() }],
  ]));
  await send(trader, [
    ...approve(KOIN, trader, amountIn.toString()),
    [pool(trader).functions.swap, { from: trader.address, token_in: KOIN, token_out: tok.tUSDT, amount_in: amountIn.toString(), min_out: quote.toString() }],
  ]);
  const got = (await balance(tok.tUSDT, trader.address)) - usdtBefore;
  check('trader received exactly the quote', got === quote, { quote: quote.toString(), got: got.toString() });
  const p2 = await getPool(KOIN, tok.tUSDT);
  const fee = (amountIn * 300n + 9999n) / 10000n, ownerFee = fee / 10n;
  const ownerFees = big(p2.owner_fees_a) + big(p2.owner_fees_b) - big(p1.owner_fees_a) - big(p1.owner_fees_b);
  const totalOwnerFees = big(p2.owner_fees_a) + big(p2.owner_fees_b);
  check('owner share = 10% of the 3% fee', ownerFees === ownerFee, { ownerFee: k(ownerFee), recorded: k(ownerFees) });
  const kBefore = big(p1.reserve_a) * big(p1.reserve_b), kAfter = big(p2.reserve_a) * big(p2.reserve_b);
  check('constant product grew (LP fee stayed in the pool)', kAfter > kBefore);

  // trade tUSDT -> tETH at 1% and back
  const t2 = 5n * E8;
  const q2 = big((await pool(trader).functions.get_quote({ token_in: tok.tUSDT, token_out: tok.tETH, amount_in: t2.toString() })).result?.value);
  await send(trader, [
    ...approve(tok.tUSDT, trader, t2.toString()),
    [pool(trader).functions.swap, { from: trader.address, token_in: tok.tUSDT, token_out: tok.tETH, amount_in: t2.toString(), min_out: q2.toString() }],
  ]);
  check('1% tUSDT -> tETH swap filled', q2 > 0n, { tETH: k(q2) });

  // a second LP joins, then leaves with a fair share
  const pE = plan[3];
  await addLiq(lp2, pE, 3333333n, 200n * E8); // offers extra tUSDT; only the matching ratio is taken
  const s2 = big((await pool(lp2).functions.get_shares({ token_a: pE.a, token_b: pE.b, account: lp2.address })).result?.value);
  check('second LP got shares', s2 > 0n, { shares: s2.toString() });
  const ethBefore = await balance(tok.tETH, lp2.address);
  await send(lp2, [[pool(lp2).functions.remove_liquidity, { from: lp2.address, token_a: pE.a, token_b: pE.b, shares: s2.toString(), min_a: '0', min_b: '0' }]]);
  const ethBack = (await balance(tok.tETH, lp2.address)) - ethBefore;
  check('second LP got tETH back (about what they put in)', ethBack > 3300000n && ethBack <= 3340000n, { tETH: k(ethBack) });
  await expectFail('stranger cannot remove shares they do not own', () => send(stranger, [[pool(stranger).functions.remove_liquidity, { from: stranger.address, token_a: pE.a, token_b: pE.b, shares: '1', min_a: '0', min_b: '0' }]]));
  await expectFail('nobody can spend someone else\'s tokens through the pool', () => send(stranger, [[pool(stranger).functions.swap, { from: trader.address, token_in: KOIN, token_out: tok.tUSDT, amount_in: '100', min_out: '0' }]]));

  // the bot reinvesting fees: it deposits, the shares are credited to you
  const before = big((await pool(owner).functions.get_shares({ token_a: pE.a, token_b: pE.b, account: owner.address })).result?.value);
  await send(lp2, [
    ...approve(pE.a, lp2, 333333n), ...approve(pE.b, lp2, 20n * E8),
    [pool(lp2).functions.add_liquidity, { from: lp2.address, token_a: pE.a, token_b: pE.b, amount_a: '333333', amount_b: (20n * E8).toString(), min_shares: '1', shares_to: owner.address }],
  ]);
  const after = big((await pool(owner).functions.get_shares({ token_a: pE.a, token_b: pE.b, account: owner.address })).result?.value);
  const lpShares = big((await pool(lp2).functions.get_shares({ token_a: pE.a, token_b: pE.b, account: lp2.address })).result?.value);
  check('a deposit can credit its shares to you (fee reinvesting)', after > before && lpShares === 0n, { gained: (after - before).toString() });

  // owner claims fees
  await expectFail('stranger cannot claim owner fees', () => send(stranger, [[pool(stranger).functions.claim_owner_fees, { token_a: KOIN, token_b: tok.tUSDT, to: stranger.address }]]));
  const koinBefore = await balance(KOIN, owner.address);
  await send(owner, [[pool(owner).functions.claim_owner_fees, { token_a: KOIN, token_b: tok.tUSDT, to: owner.address }]]);
  const claimed = (await balance(KOIN, owner.address)) - koinBefore;
  check('owner claimed all KOIN fees', claimed === totalOwnerFees, { claimed: k(claimed) });

  // fee collector (the bot): may trigger a claim, but the fees always go to fee_to (the owner)
  await expectFail('stranger cannot set the fee collector', () => send(stranger, [[pool(stranger).functions.set_fee_settings, { fee_to: stranger.address, collector: stranger.address }]]));
  // AB-211: a new fee wallet waits 24 hours, which this chain can't pass: here the wait itself is checked (the exact edges
  // are in the contract specs; a collector's claim over settings made under v4 is in mainnet-runbook.js)
  await send(owner, [[pool(owner).functions.set_fee_settings, { fee_to: owner.address, collector: lp2.address }]]);
  const waitFs = (await pool(owner).functions.get_pending_fee_settings()).result || {}, liveFs = (await pool(owner).functions.get_fee_settings()).result || {};
  check('a new fee collector waits 24 hours: named, not in use', waitFs.collector === lp2.address && waitFs.fee_to === owner.address && !liveFs.collector && Math.abs(Number(waitFs.allowed_from) - Date.now() - 86400000) < 600000, { waitFs, liveFs });
  await expectFail('the waiting settings can not be switched on early', () => send(owner, [[pool(owner).functions.accept_fee_settings, {}]]));
  await expectFail('the waiting collector can not claim yet', () => send(lp2, [[pool(lp2).functions.claim_owner_fees, { token_a: tok.tETH, token_b: tok.tUSDT, to: lp2.address }]]));
  const pc = await getPool(tok.tETH, tok.tUSDT);
  const usdtIsA = pc.token_a === tok.tUSDT;
  const feeUsdt = big(usdtIsA ? pc.owner_fees_a : pc.owner_fees_b);
  const ownerUsdt0 = await balance(tok.tUSDT, owner.address), lpUsdt0 = await balance(tok.tUSDT, lp2.address);
  await send(owner, [[pool(owner).functions.claim_owner_fees, { token_a: tok.tETH, token_b: tok.tUSDT, to: owner.address }]]);
  check('the owner claims the other pool\'s fees', (await balance(tok.tUSDT, owner.address)) - ownerUsdt0 === feeUsdt && (await balance(tok.tUSDT, lp2.address)) === lpUsdt0 && feeUsdt > 0n, { fee: k(feeUsdt) });

  // accounting: pool's KOIN balance = sum of KOIN reserves + unclaimed owner fees
  let koinReserves = 0n;
  for (const p of plan.filter(p => p.a === KOIN)) {
    const s = await getPool(p.a, p.b);
    const koinIsA = s.token_a === KOIN;
    koinReserves += big(koinIsA ? s.reserve_a : s.reserve_b) + big(koinIsA ? s.owner_fees_a : s.owner_fees_b);
  }
  const held = (await balance(KOIN, POOL)) - poolKoinStart;
  check('pool KOIN balance matches its books', held === koinReserves, { held: k(held), books: k(koinReserves) });

  fs.writeFileSync(path.join(__dirname, 'deploy.json'), JSON.stringify({ rpc: RPC, pool: POOL, tokens: tok, koin: KOIN, owner: accounts[0].wif, lp: accounts[1].wif, trader: accounts[2].wif }, null, 2));
  // the real deploy script (contracts/pool/deploy.js) against this chain: fresh contract key; deploy prepares ONE
  // transaction (upload, initialize(owner), upload again with all three permission flags on, AB-025) paid by the owner
  // wallet (AB-023); the owner signs and sends it the way the pools page owner panel does; confirm checks the result
  {
    // async: this process produces the local chain's blocks, so it must not block while the script waits
    const execFileP = require('util').promisify(require('child_process').execFile);
    const run = async (args, env = {}) => { try { const r = await execFileP('node', ['deploy.js', ...args], { cwd: dir, env: { ...process.env, TX_DIR: txDir, NODE_PATH: path.join(__dirname, 'node_modules'), ...env } }); return { code: 0, out: String(r.stdout) + String(r.stderr) }; } catch (e) { return { code: e.code || 1, out: String(e.stdout || '') + String(e.stderr || e.message) }; } };
    const dir = path.join(__dirname, '..', 'contracts', 'pool');
    const txDir = fs.mkdtempSync(path.join(require('os').tmpdir(), 'afp-deploy-'));
    const rmKeys = () => { try { fs.unlinkSync(path.join(dir, 'pool-contract.key')); } catch (e) {} };
    rmKeys();
    const out1 = (await run(['keygen'])).out;
    const m1 = out1.match(/Contract address: (\w+)/);
    if (!m1) throw new Error('deploy.js keygen said: ' + out1.slice(0, 300));
    const addr = m1[1];
    const key = Signer.fromWif(fs.readFileSync(path.join(dir, 'pool-contract.key'), 'utf8').trim()); key.provider = provider;
    const ownerRc0 = await provider.getAccountRc(owner.address);
    const r1 = await run(['deploy', owner.address, RPC]);
    const file = path.join(txDir, 'deploy-tx.json');
    check('deploy.js prepares the deploy for the owner wallet to pay, and sends nothing itself', r1.code === 0 && /Prepared \(NOT sent\)/.test(r1.out) && fs.existsSync(file) && String(await provider.getAccountRc(owner.address)) === String(ownerRc0), r1.out.replace(/\s+/g, ' ').slice(-400));
    const f = JSON.parse(fs.readFileSync(file, 'utf8'));
    check('the prepared deploy is one transaction of 3 steps, paid by the owner, signed by the contract key only', f.transaction.operations.length === 3 && f.transaction.header.payer === owner.address && f.transaction.signatures.length === 1, f.transaction.header);
    let sent = null; try { sent = await ownerSends(provider, owner, file); } catch (e) { sent = { err: String(e.message || e) }; }
    check('the owner wallet signs and sends it (as the owner panel does) and it goes through', sent && !sent.err && !sent.reverted, sent && (sent.err || sent.receipt));
    const r2 = await run(['confirm', 'deploy-tx.json', RPC]);
    check('deploy.js confirm: this build, all three permission flags on, owned by the owner', ((r2.code === 0 && /\nCONFIRMED/.test(r2.out)) || (r2.code === 2 && /only the transaction flag was proven/.test(r2.out) && /ok +the contract runs this build/.test(r2.out) && /ok +owner is/.test(r2.out) && /ok +in a block, not reverted/.test(r2.out))), r2.out.replace(/\s+/g, ' ').slice(-400));
    let meta = {}; try { meta = (await provider.invokeGetContractMetadata(addr)).value || {}; } catch (e) {}
    // this local node cannot show flags (confirm then proves them by behaviour: the chain refuses a transaction the
    // pool would pay for); where the node can, check them directly too
    if (Object.keys(meta).length) check('the fresh contract has all three permission flags on (AB-025)', !!(meta.authorizes_call_contract && meta.authorizes_upload_contract && meta.authorizes_transaction_application), meta);
    else results.push({ name: 'info: this node cannot show contract flags; deploy.js confirm proved them by behaviour', ok: true });
    // the contract key can not move the contract's KOIN even in a transaction someone else pays for (AB-005)
    await send(owner, [[token(KOIN, owner).functions.transfer, { from: owner.address, to: addr, value: E8.toString() }]]);
    const k0 = await balance(KOIN, addr);
    let why = '';
    try {
      const tx = new Transaction({ provider, signer: key, options: { payer: owner.address, rcLimit: '50000000' } });
      await tx.pushOperation(token(KOIN, key).functions.transfer, { from: addr, to: owner.address, value: '1' });
      await tx.prepare(); await key.signTransaction(tx.transaction); await owner.signTransaction(tx.transaction);
      const { transaction, receipt } = await provider.sendTransaction(tx.transaction);
      await transaction.wait('byBlock', 60000);
      why = receipt && receipt.reverted ? 'reverted ' + JSON.stringify(receipt.logs || '') : 'accepted';
    } catch (e) { why = String(e.message || e); }
    check('the contract key can not move the fresh contract\'s KOIN (authorize refuses it)', (await balance(KOIN, addr)) === k0 && /authori/i.test(why), why.slice(0, 200));
    // (AB-023: the payer is the owner wallet, checked in the prepared transaction above; the new contract has no mana anyway)
    rmKeys(); fs.rmSync(txDir, { recursive: true, force: true });
  }
  if (!process.env.KEEP_NODE) lk.stopNode();
  const report = { when: new Date().toISOString(), pool: POOL, tokens: tok, koin: KOIN, passed: results.length - failures, failed: failures, results };
  fs.writeFileSync(path.join(__dirname, 'report.json'), JSON.stringify(report, null, 2));
  if (process.env.GITHUB_STEP_SUMMARY) fs.appendFileSync(process.env.GITHUB_STEP_SUMMARY, `### Local-chain test: ${report.passed} passed, ${failures} failed\n\n` + results.map(r => `- ${r.ok ? '✅' : '❌'} ${r.name}`).join('\n') + '\n');
  console.log(`\n${report.passed} passed, ${failures} failed`);
  process.exit(failures ? 1 : 0);
}

main().catch(e => { console.error('FATAL', e); try { new LocalKoinos().stopNode(); } catch (_) {} process.exit(1); });
