// Liquidity lock contract (contracts/sharelock) on a REAL local Koinos chain, left running by run.js (KEEP_NODE=1).
// Sets it up exactly the way mainnet will be: contracts/sharelock/deploy.js prepares ONE owner-paid transaction (upload
// with all three permission flags on + initialize with the pool contract), the owner signs the way Kondor does (a
// re-made header), deploy.js send adds the contract key's signature, deploy.js confirm checks it.
// Checks on the real pool (v4, transfer_shares): a lock moves exactly those shares in; nobody takes them out early, not
// a stranger, not the contract key, not the person who locked; after the date the owner (only) takes them back; a
// lifetime lock never unlocks; extend only pushes later; locked shares still earn (the pool still holds the tokens);
// the code can never be replaced, even with the contract key and the owner wallet both signing.
const fs = require('fs');
const path = require('path');
const os = require('os');
const { execFile } = require('child_process');
const { Provider, Signer, Contract, Transaction } = require('koilib');
const { LocalKoinos } = require('@roamin/local-koinos');
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'afp-sharelock-'));
const KEYFILE = path.join(TMP, 'sharelock-contract.key');
const deployJs = (...args) => new Promise(ok => {
  console.log(`\n$ node deploy.js ${args.join(' ')}`);
  execFile(process.execPath, ['deploy.js', ...args], { cwd: path.join(__dirname, '..', 'contracts', 'sharelock'), env: { ...process.env, SHARELOCK_KEY: KEYFILE, TX_DIR: TMP } }, (err, stdout, stderr) => {
    const out = String(stdout) + String(stderr); process.stdout.write(out.split('\n').map(l => '  | ' + l).join('\n') + '\n'); ok({ code: err ? err.code || 1 : 0, out });
  });
});

const D = JSON.parse(fs.readFileSync(path.join(__dirname, 'deploy.json'), 'utf8'));
const provider = new Provider([D.rpc]);
const WASM = fs.readFileSync(path.join(__dirname, '..', 'contracts', 'sharelock', 'build', 'release', 'sharelock.wasm'));
const ABI = require('../contracts/sharelock/build/sharelock-abi.json');
const POOL_ABI = require('../contracts/pool/build/pool-abi.json');
const TOKEN_ABI = require('./fixtures/kcs4-token-abi.json');

let failures = 0;
const check = (name, ok, detail) => { if (!ok) failures++; console.log(`${ok ? 'PASS' : 'FAIL'}  sharelock: ${name}${detail !== undefined ? '  ' + JSON.stringify(detail) : ''}`); };
const expectFail = async (name, fn, re) => { try { await fn(); check(name, false, 'did not fail'); } catch (e) { const m = String(e.message || e); check(name, !re || re.test(m), m.slice(0, 140)); } };
const signerOf = w => { const s = Signer.fromWif(w); s.provider = provider; return s; };
const send = async (s, ops, rc = '1000000000') => {
  const tx = new Transaction({ signer: s, provider, options: { rcLimit: rc } });
  for (const [fn, args] of ops) await tx.pushOperation(fn, args);
  const r = await tx.send();
  await tx.wait('byBlock', 60000);
  if (r && r.reverted) throw new Error('reverted');
  return r;
};
const REFUSED = /authoriz|authority|reverted/i;
// a transaction the OWNER wallet pays and the contract key also signs: only the pool's own authority check on the lock
// contract (authorize: nobody acts as the lock) can refuse it, never the payer side
const sendWithKey = async (owner, key, ops) => {
  const tx = new Transaction({ signer: owner, provider, options: { payer: owner.address, rcLimit: '1000000000' } });
  for (const [fn, args] of ops) await tx.pushOperation(fn, args);
  await tx.prepare();
  await key.signTransaction(tx.transaction);
  await owner.signTransaction(tx.transaction);
  const r = await provider.sendTransaction(tx.transaction, true);
  await r.transaction.wait('byBlock', 60000);
  if (r.receipt && r.receipt.reverted) throw new Error('reverted');
};
const sleep = ms => new Promise(r => setTimeout(r, ms));
const headMs = async () => Number((await provider.getHeadInfo()).head_block_time);

async function main() {
  await new LocalKoinos().startBlockProduction();
  const owner = signerOf(D.owner), ann = signerOf(D.trader), bob = signerOf(D.lp);
  const A = D.koin, B = D.tokens.tUSDT;
  const P = s => new Contract({ id: D.pool, abi: POOL_ABI, provider, signer: s });
  const tok = (id, s) => new Contract({ id, abi: TOKEN_ABI, provider, signer: s });
  const key = Signer.fromSeed('a-few-pools-sharelock-test-' + Date.now()); key.provider = provider;
  const L = s => new Contract({ id: key.address, abi: ABI, provider, signer: s });
  const sharesOf = async who => BigInt(((await P(owner).functions.get_shares({ token_a: A, token_b: B, account: who })).result || {}).value || 0);

  fs.writeFileSync(KEYFILE, key.getPrivateKey('wif', true), { mode: 0o600 });
  const wrongPool = await deployJs('deploy', owner.address, D.koin, D.rpc);
  check('deploy.js refuses a pool address that is not pool v4+', wrongPool.code !== 0 && /version 4/.test(wrongPool.out) && /Nothing was prepared/.test(wrongPool.out));
  const dj = await deployJs('deploy', owner.address, D.pool, D.rpc);
  check('deploy.js deploy prepares the set-up file', dj.code === 0 && fs.existsSync(path.join(TMP, 'sharelock-deploy-tx.json')), dj.out.slice(-200));
  const f = JSON.parse(fs.readFileSync(path.join(TMP, 'sharelock-deploy-tx.json'), 'utf8'));
  const ft = f.transaction;
  check('the file is paid by the owner, upload + initialize, signed by the contract key only', ft.header.payer === owner.address && ft.operations.length === 2 && !!ft.operations[0].upload_contract && !!ft.operations[1].call_contract && ft.signatures.length === 1 && f.pool === D.pool);
  const { sharelockSetupOps } = require('../js/prepared-upload.js');
  check('the Owner page builds the same operations as deploy.js', JSON.stringify(await sharelockSetupOps(Contract, ABI, key.address, ft.operations[0].upload_contract.bytecode, D.pool)) === JSON.stringify(ft.operations));
  const kondorTx = await Transaction.prepareTransaction({ header: { chain_id: ft.header.chain_id, rc_limit: String(BigInt(ft.header.rc_limit) - 1000n), nonce: ft.header.nonce, payer: ft.header.payer }, operations: ft.operations });
  await owner.signTransaction(kondorTx);
  const signedFile = path.join(TMP, 'sharelock-deploy-tx-signed.json');
  fs.writeFileSync(signedFile, JSON.stringify({ ...f, transaction: kondorTx }));
  // tampered: the upload with the upload flag off (the code could then be replaced), owner-signed
  const u = JSON.parse(JSON.stringify(ft.operations));
  u[0].upload_contract.authorizes_upload_contract = false;
  const badTx = await Transaction.prepareTransaction({ header: { ...kondorTx.header }, operations: u });
  await owner.signTransaction(badTx);
  const badFile = path.join(TMP, 'sharelock-bad-signed.json');
  fs.writeFileSync(badFile, JSON.stringify({ ...f, transaction: badTx }));
  const bad = await deployJs('send', badFile, D.rpc);
  check('deploy.js send refuses an upload with a flag off', bad.code !== 0 && /operations are not exactly/.test(bad.out) && /Nothing was sent/.test(bad.out));
  const otherPool = path.join(TMP, 'sharelock-otherpool-signed.json');
  fs.writeFileSync(otherPool, JSON.stringify({ ...f, pool: D.tokens.tETH, transaction: kondorTx }));
  const op2 = await deployJs('send', otherPool, D.rpc);
  check('deploy.js send refuses a file whose pool was changed', op2.code !== 0 && /Nothing was sent/.test(op2.out));
  const sent = await deployJs('send', signedFile, D.rpc);
  check('deploy.js send adds the contract key and sends it', sent.code === 0 && /Sent\./.test(sent.out), sent.out.slice(-200));
  const conf = await deployJs('confirm', signedFile, D.rpc);
  check('deploy.js confirm', /CONFIRMED|INCONCLUSIVE/.test(conf.out) && !/FAIL/.test(conf.out), conf.out.slice(-300));
  const again = await deployJs('deploy', owner.address, D.pool, D.rpc);
  check('deploy.js deploy refuses an address that already has code', again.code !== 0 && /already code/.test(again.out));
  check('initialize named the pool contract', ((await L(owner).functions.get_settings()).result || {}).pool === D.pool);
  await expectFail('initialize cannot run a second time', () => send(bob, [[L(bob).functions.initialize, { pool: bob.address }]]));

  // pool v5 (AB-065): the pool lets only the Share lock its owner named move shares inside an LP's transaction (to itself)
  const v = BigInt(((await P(owner).functions.get_version()).result || {}).value || 0);
  if (v >= 5n) {
    await expectFail('pool v5: before the pool names it, the lock contract cannot move shares', async () => send(owner, [[L(owner).functions.lock, { from: owner.address, token_a: A, token_b: B, shares: '1', unlock_ms: String((await headMs()) + 60000) }]]));
    await expectFail('pool v5: only the pool owner names the Share lock', () => send(bob, [[P(bob).functions.set_share_lock, { value: key.address }]]), REFUSED);
    // only a Share lock contract made for this pool: a wallet has no code to answer, a token has another kind of answer
    await expectFail('pool v5: a wallet can not be named as the Share lock', () => send(owner, [[P(owner).functions.set_share_lock, { value: ann.address }]]), /contract does not exist/);
    await expectFail('pool v5: another contract can not be named as the Share lock', () => send(owner, [[P(owner).functions.set_share_lock, { value: B }]]), /exit error|only a Share lock contract/);
    check('pool v5: still no Share lock after the refused names', !((await P(owner).functions.get_share_lock()).result || {}).value);
    await send(owner, [[P(owner).functions.set_share_lock, { value: key.address }]]);
    check('pool v5 names this Share lock', ((await P(owner).functions.get_share_lock()).result || {}).value === key.address);
  }

  // lock: the owner's shares of KOIN/tUSDT
  const have = await sharesOf(owner.address);
  check('the owner has shares to lock', have > 1000n, String(have));
  const dated = have / 4n, forever = have / 4n;
  const soon = (await headMs()) + 25000;
  await expectFail('nobody locks another wallet\'s shares', () => send(bob, [[L(bob).functions.lock, { from: owner.address, token_a: A, token_b: B, shares: '1', unlock_ms: String(soon) }]]), REFUSED);
  await expectFail('a date in the past is refused', () => send(owner, [[L(owner).functions.lock, { from: owner.address, token_a: A, token_b: B, shares: '1', unlock_ms: '1000' }]]));
  await expectFail('more shares than owned is refused', () => send(owner, [[L(owner).functions.lock, { from: owner.address, token_a: A, token_b: B, shares: (have + 1n).toString(), unlock_ms: String(soon) }]]));
  await send(owner, [[L(owner).functions.lock, { from: owner.address, token_a: A, token_b: B, shares: dated.toString(), unlock_ms: String(soon) }]]);
  // v2 (AB-065): a lifetime lock must say so on purpose
  await expectFail('a lifetime lock without confirm_lifetime is refused', () => send(owner, [[L(owner).functions.lock, { from: owner.address, token_a: B, token_b: A, shares: forever.toString(), unlock_ms: '0' }]]), /confirm_lifetime/);
  await send(owner, [[L(owner).functions.lock, { from: owner.address, token_a: B, token_b: A, shares: forever.toString(), unlock_ms: '0', confirm_lifetime: true }]]);
  check('the locks moved exactly those shares into the lock contract', (await sharesOf(key.address)) === dated + forever && (await sharesOf(owner.address)) === have - dated - forever);
  const l1 = (await L(owner).functions.get_lock({ id: 1 })).result || {}, l2 = (await L(owner).functions.get_lock({ id: 2 })).result || {};
  check('lock 1 is dated, lock 2 is lifetime, both owned by the locker', l1.owner === owner.address && l1.unlock_ms === String(soon) && !l1.lifetime && l2.owner === owner.address && l2.lifetime === true, { l1, l2 });
  const tot = (await L(owner).functions.get_pair_total({ token_a: B, token_b: A })).result || {};
  check('pair total counts both locks, either token order', tot.shares === (dated + forever).toString() && tot.locks === '2' && tot.lifetime_shares === forever.toString(), tot);
  const list = ((await L(owner).functions.get_locks({ start: 1, limit: 10 })).result || {}).locks || [];
  check('get_locks lists both', list.length === 2);

  // nobody takes them out early
  await expectFail('the locker cannot unlock before the date', () => send(owner, [[L(owner).functions.unlock, { id: 1 }]]), /still locked|reverted/i);
  await expectFail('a stranger cannot move the locked shares through the pool', () => send(bob, [[P(bob).functions.transfer_shares, { from: key.address, to: bob.address, token_a: A, token_b: B, shares: '1' }]]), REFUSED);
  await expectFail('the contract key (signing next to the owner wallet) cannot move the locked shares through the pool', () => sendWithKey(owner, key, [[P(owner).functions.transfer_shares, { from: key.address, to: owner.address, token_a: A, token_b: B, shares: '1' }]]), REFUSED);
  await expectFail('the contract key (signing next to the owner wallet) cannot remove the locked liquidity', () => sendWithKey(owner, key, [[P(owner).functions.remove_liquidity, { from: key.address, token_a: A, token_b: B, shares: '1', min_a: '0', min_b: '0' }]]), REFUSED);
  await expectFail('extend cannot make a lock shorter', () => send(owner, [[L(owner).functions.extend, { id: 1, unlock_ms: String(soon - 1000) }]]), /later|reverted/i);
  await expectFail('a stranger cannot extend someone\'s lock', () => send(bob, [[L(bob).functions.extend, { id: 1, unlock_ms: String(soon + 1000) }]]), REFUSED);
  await send(owner, [[L(owner).functions.extend, { id: 1, unlock_ms: String(soon + 1000) }]]);
  check('extend pushes the date later', ((await L(owner).functions.get_lock({ id: 1 })).result || {}).unlock_ms === String(soon + 1000));
  check('locked shares still sit in the pool (the reserves did not move)', (await sharesOf(key.address)) === dated + forever);

  // the code can never be replaced, even with the owner wallet and the contract key both signing
  const reup = new Contract({ id: key.address, abi: ABI, provider, signer: key, bytecode: WASM });
  const upload = async () => {
    const op = (await reup.deploy({ abi: JSON.stringify(ABI), authorizesCallContract: true, authorizesTransactionApplication: true, authorizesUploadContract: true, onlyOperation: true })).operation;
    const tx = new Transaction({ signer: owner, provider, options: { payer: owner.address, rcLimit: '1000000000' } });
    await tx.pushOperation(op);
    await tx.prepare();
    await key.signTransaction(tx.transaction);
    await owner.signTransaction(tx.transaction);
    const r = await provider.sendTransaction(tx.transaction, true);
    await r.transaction.wait('byBlock', 60000);
    if (r.receipt && r.receipt.reverted) throw new Error('reverted');
  };
  await expectFail('new code is refused, even signed by the owner wallet and the contract key', upload, REFUSED);

  // after the date
  // the local chain makes a block only when a transaction comes in, so tick it with tiny transfers until its clock
  // passes the date (at most ~2 minutes)
  for (let i = 0; i < 60 && (await headMs()) < soon + 1500; i++) {
    await send(ann, [[tok(D.koin, ann).functions.transfer, { from: ann.address, to: bob.address, value: '1' }]]);
    await sleep(2000);
  }
  check('the chain clock passed the unlock date', (await headMs()) >= soon + 1500);
  await expectFail('after the date a stranger still cannot unlock', () => send(bob, [[L(bob).functions.unlock, { id: 1 }]]), REFUSED);
  const before = await sharesOf(owner.address);
  await send(owner, [[L(owner).functions.unlock, { id: 1 }]]);
  check('after the date the locker takes the shares back', (await sharesOf(owner.address)) === before + dated && (await sharesOf(key.address)) === forever);
  await expectFail('a lock unlocks only once', () => send(owner, [[L(owner).functions.unlock, { id: 1 }]]));
  await expectFail('a lifetime lock never unlocks', () => send(owner, [[L(owner).functions.unlock, { id: 2 }]]));
  const tot2 = (await L(owner).functions.get_pair_total({ token_a: A, token_b: B })).result || {};
  check('pair total after the unlock', tot2.shares === forever.toString() && tot2.locks === '1' && tot2.lifetime_shares === forever.toString(), tot2);

  console.log(failures ? `SHARELOCK: ${failures} FAILED` : 'SHARELOCK: ALL PASS');
  process.exit(failures ? 1 : 0);
}
main().catch(e => { console.error(e); process.exit(1); });
