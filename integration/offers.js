// Offer board contract (contracts/offers, Escrow swap + Cross-chain swap pages) on a REAL local Koinos chain, left
// running by run.js (KEEP_NODE=1).
// 1. Sets it up exactly the way mainnet will be: contracts/offers/deploy.js prepares ONE owner-paid transaction (upload
//    with all three permission flags on + initialize with the 1 vUSDT listing fee), the owner signs the way Kondor does
//    (a re-made header), deploy.js send adds the contract key's signature, deploy.js confirm checks it.
// 2. A second board with a local test token as the fee token (mainnet vUSDT does not exist here) checks the rules:
//    paid listings take exactly the fee (allowance + post in one transaction, as the pages build it), free replies,
//    1 to 30 days, at most 10 open per wallet, only the lister cancels, nobody lists for someone else, nobody can act
//    as the board or replace its code (not even with its key).
const fs = require('fs');
const path = require('path');
const os = require('os');
const { execFile } = require('child_process');
const { Provider, Signer, Contract, Transaction } = require('koilib');
const { LocalKoinos } = require('@roamin/local-koinos');
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'afp-offers-'));
const KEYFILE = path.join(TMP, 'offers-contract.key');
// async on purpose: this process produces the chain's blocks, so it must never block while deploy.js waits
const deployJs = (...args) => new Promise(ok => {
  console.log(`\n$ node deploy.js ${args.join(' ')}`);
  execFile(process.execPath, ['deploy.js', ...args], { cwd: path.join(__dirname, '..', 'contracts', 'offers'), env: { ...process.env, OFFERS_KEY: KEYFILE, TX_DIR: TMP } }, (err, stdout, stderr) => {
    const out = String(stdout) + String(stderr); process.stdout.write(out.split('\n').map(l => '  | ' + l).join('\n') + '\n'); ok({ code: err ? err.code || 1 : 0, out });
  });
});

const D = JSON.parse(fs.readFileSync(path.join(__dirname, 'deploy.json'), 'utf8'));
const provider = new Provider([D.rpc]);
const WASM = fs.readFileSync(path.join(__dirname, '..', 'contracts', 'offers', 'build', 'release', 'offers.wasm'));
const ABI = require('../contracts/offers/build/offers-abi.json');
const TOKEN_ABI = require('./fixtures/kcs4-token-abi.json');
const E8 = 100000000n;
const FLAGS = { authorizesCallContract: true, authorizesTransactionApplication: true, authorizesUploadContract: true };

let failures = 0;
const check = (name, ok, detail) => { if (!ok) failures++; console.log(`${ok ? 'PASS' : 'FAIL'}  offers: ${name}${detail !== undefined ? '  ' + JSON.stringify(detail) : ''}`); };
const expectFail = async (name, fn, re) => { try { await fn(); check(name, false, 'did not fail'); } catch (e) { const m = String(e.message || e); check(name, !re || re.test(m), m.slice(0, 140)); } };
const REFUSED = /authoriz|authority|reverted|not authorized/i;
const signerOf = w => { const s = Signer.fromWif(w); s.provider = provider; return s; };
const sendOps = async (s, ops, rc = '1000000000') => {
  const tx = new Transaction({ signer: s, provider, options: { rcLimit: rc } });
  for (const op of ops) await tx.pushOperation(op);
  const r = await tx.send();
  await tx.wait('byBlock', 60000);
  if (r && r.reverted) throw new Error('reverted');
  return r;
};
const rcOf = async s => String(Math.floor(Number(await provider.getAccountRc(s.address)) * 0.9));
const op = async (fn, args) => (await fn(args, { onlyOperation: true })).operation;

async function main() {
  await new LocalKoinos().startBlockProduction();
  const owner = signerOf(D.owner), ann = signerOf(D.trader), bob = signerOf(D.lp);
  const tok = (id, s) => new Contract({ id, abi: TOKEN_ABI, provider, signer: s });

  // ---------- 1. upload day, exactly as on mainnet ----------
  const key = Signer.fromSeed('a-few-pools-offers-test-' + Date.now()); key.provider = provider;
  fs.writeFileSync(KEYFILE, key.getPrivateKey('wif', true), { mode: 0o600 });
  const dj = await deployJs('deploy', owner.address, D.rpc);
  check('deploy.js deploy prepares the set-up file', dj.code === 0 && fs.existsSync(path.join(TMP, 'offers-deploy-tx.json')), dj.out.slice(-200));
  const f = JSON.parse(fs.readFileSync(path.join(TMP, 'offers-deploy-tx.json'), 'utf8'));
  const ft = f.transaction;
  check('the file is paid by the owner, upload + initialize, signed by the contract key only', ft.header.payer === owner.address && ft.operations.length === 2 && !!ft.operations[0].upload_contract && !!ft.operations[1].call_contract && ft.signatures.length === 1);
  const { offersSetupOps } = require('../js/prepared-upload.js');
  check('the Owner page builds the same operations as deploy.js', JSON.stringify(await offersSetupOps(Contract, ABI, key.address, ft.operations[0].upload_contract.bytecode)) === JSON.stringify(ft.operations));
  const kondorTx = await Transaction.prepareTransaction({ header: { chain_id: ft.header.chain_id, rc_limit: String(BigInt(ft.header.rc_limit) - 1000n), nonce: ft.header.nonce, payer: ft.header.payer }, operations: ft.operations });
  await owner.signTransaction(kondorTx);
  const signedFile = path.join(TMP, 'offers-deploy-tx-signed.json');
  fs.writeFileSync(signedFile, JSON.stringify({ ...f, transaction: kondorTx }));
  const u = JSON.parse(JSON.stringify(ft.operations));
  u[0].upload_contract.authorizes_upload_contract = false;
  const badTx = await Transaction.prepareTransaction({ header: { ...kondorTx.header }, operations: u });
  await owner.signTransaction(badTx);
  const badFile = path.join(TMP, 'offers-bad-signed.json');
  fs.writeFileSync(badFile, JSON.stringify({ ...f, transaction: badTx }));
  const bad = await deployJs('send', badFile, D.rpc);
  check('deploy.js send refuses an upload with a flag off', bad.code !== 0 && /operations are not exactly/.test(bad.out) && /Nothing was sent/.test(bad.out));
  const sent = await deployJs('send', signedFile, D.rpc);
  check('deploy.js send adds the contract key and sends it', sent.code === 0 && /Sent\./.test(sent.out), sent.out.slice(-200));
  const conf = await deployJs('confirm', signedFile, D.rpc);
  check('deploy.js confirm: the listings can be read and the fee is set', /CONFIRMED|INCONCLUSIVE/.test(conf.out) && !/FAIL/.test(conf.out), conf.out.slice(-300));
  const again = await deployJs('deploy', owner.address, D.rpc);
  check('deploy.js deploy refuses an address that already has code', again.code !== 0 && /already code/.test(again.out));
  const M = s => new Contract({ id: key.address, abi: ABI, provider, signer: s });
  const ms = ((await M(owner).functions.get_settings()).result || {});
  check('the mainnet board charges 1 vUSDT to the fee wallet', ms.fee_token === '12VoHz41a4HtfiyhTWbg9RXqGMRbYk6pXh' && ms.fee_to === '17sSArs9dkLDbDjt9Vj3vjKz3Uw3o7pvQJ' && ms.fee_amount === '100000000', ms);
  await expectFail('initialize cannot run a second time', () => sendOps(bob, [{ call_contract: ft.operations[1].call_contract }]));

  // ---------- 2. the rules, on a board whose fee token exists here ----------
  const FEE = tok(D.tokens.tUSDT, owner);
  const feeTo = Signer.fromSeed('a-few-pools-offers-feeto-' + Date.now()).address;
  const k2 = Signer.fromSeed('a-few-pools-offers-board2-' + Date.now()); k2.provider = provider;
  const B = s => new Contract({ id: k2.address, abi: ABI, provider, signer: s });
  {
    const c = new Contract({ id: k2.address, abi: ABI, provider, signer: k2, bytecode: WASM });
    const ops = [(await c.deploy({ abi: JSON.stringify(ABI), ...FLAGS, onlyOperation: true })).operation,
      (await c.functions.initialize({ fee_token: D.tokens.tUSDT, fee_to: feeTo, fee_amount: (1n * E8).toString() }, { onlyOperation: true })).operation];
    const tx = new Transaction({ signer: owner, provider, options: { payer: owner.address, rcLimit: await rcOf(owner) } });
    for (const o of ops) await tx.pushOperation(o);
    await tx.prepare();
    await k2.signTransaction(tx.transaction);
    await owner.signTransaction(tx.transaction);
    const r = await provider.sendTransaction(tx.transaction, true);
    await r.transaction.wait('byBlock', 60000);
  }
  // tUSDT for ann
  const bal = async who => BigInt(((await FEE.functions.balance_of({ owner: who })).result || {}).value || 0);
  if ((await bal(ann.address)) < 50n * E8) await sendOps(owner, [await op(FEE.functions.transfer, { from: owner.address, to: ann.address, value: (100n * E8).toString() })]);
  const approve = async (s, v = E8) => op(tok(D.tokens.tUSDT, s).functions.approve, { owner: s.address, spender: k2.address, value: v.toString() });
  const post = async (s, a) => op(B(s).functions.post, { lister: s.address, kind: 2, ref_contract: '', ref_id: '0', note: 'KOIN for ETH', days: 7, ...a });

  const before = await bal(feeTo), annBefore = await bal(ann.address);
  await sendOps(ann, [await approve(ann), await post(ann, {})]);
  check('a paid listing (allowance + post, as the pages build it) pays exactly 1 token to the fee wallet', (await bal(feeTo)) - before === E8 && annBefore - (await bal(ann.address)) === E8);
  const l1 = ((await B(ann).functions.get_listing({ id: '1' })).result || {});
  check('the listing is stored with its lister, kind and expiry', l1.lister === ann.address && Number(l1.kind) === 2 && BigInt(l1.expires) > BigInt(l1.created), l1);
  // whether a token needs the allowance depends on the token; the pages always add it for tokens that have allowances
  let noAllowance = 'refused';
  try { await sendOps(bob, [await post(bob, { note: 'no allowance' })]); noAllowance = 'went through'; } catch (e) {}
  console.log(`info  offers: a paid listing without an allowance ${noAllowance} with this test token`);
  await expectFail('nobody lists for another wallet', async () => sendOps(bob, [await post(ann, { lister: ann.address })]), REFUSED);
  await expectFail('31 days is refused', async () => sendOps(ann, [await approve(ann), await post(ann, { days: 31 })]));
  await expectFail('a cross-chain listing needs its offer text', async () => sendOps(ann, [await approve(ann), await post(ann, { note: '' })]));
  const free = await bal(feeTo);
  await sendOps(bob, [await post(bob, { kind: 3, ref_id: '1', note: 'https://afewpools.com/cross-chain.html?offer=x' })]);
  check('a reply message to an open listing is free', (await bal(feeTo)) === free);
  await expectFail('a reply must answer an open listing', async () => sendOps(bob, [await post(bob, { kind: 3, ref_id: '999', note: 'x' })]));
  await expectFail('only the lister cancels', async () => sendOps(bob, [await op(B(bob).functions.cancel, { id: '1' })]), REFUSED);
  await sendOps(ann, [await op(B(ann).functions.cancel, { id: '1' })]);
  check('the lister cancels (no refund)', !!((await B(ann).functions.get_listing({ id: '1' })).result || {}).cancelled && (await bal(feeTo)) === free);
  for (let i = 0; i < 10; i++) await sendOps(ann, [await approve(ann), await post(ann, { note: 'ask ' + i })]);
  await expectFail('an 11th open listing from one wallet is refused', async () => sendOps(ann, [await approve(ann), await post(ann, { note: 'ask 11' })]));
  const open = (((await B(ann).functions.get_open_by_lister({ lister: ann.address })).result || {}).listings || []);
  check('get_open_by_lister shows the 10 open listings', open.length === 10, open.length);
  const page = ((await B(ann).functions.get_listings({ skip: '0', limit: 20 })).result || {});
  check('get_listings: the open paid list only (10 open; the cancelled one left)', BigInt(page.total || 0) === 10n && (page.listings || []).length === 10 && (page.listings || []).every(x => !x.cancelled && x.id !== '1'), page.total);
  await expectFail('get_listings reads at most 20 at a time', async () => B(ann).functions.get_listings({ skip: '0', limit: 21 }));
  const msgs = ((await B(ann).functions.get_replies({ id: '2', skip: '0', limit: 20 })).result || {});
  check('get_replies: no messages on a listing nobody answered', BigInt(msgs.total || 0) === 0n);
  // a page of 20 with long notes: ann's 10 cancelled (each leaves the list), then 19 listings with 1000-byte notes
  // (multibyte text) from bob and the owner, plus one more from ann: the node still answers the whole page
  for (const x of open) await sendOps(ann, [await op(B(ann).functions.cancel, { id: x.id })]);
  check('cancelled listings leave the open list at once', BigInt(((await B(ann).functions.get_listings({ skip: '0', limit: 20 })).result || {}).total || 0) === 0n);
  if ((await bal(bob.address)) < 20n * E8) await sendOps(owner, [await op(FEE.functions.transfer, { from: owner.address, to: bob.address, value: (20n * E8).toString() })]);
  const big = 'é'.repeat(499);
  for (const [w, n] of [[bob, 9], [owner, 10], [ann, 1]]) for (let i = 0; i < n; i++) await sendOps(w, [await approve(w), await post(w, { note: big + 'x' + (i % 10) })]);
  const full = ((await B(ann).functions.get_listings({ skip: '0', limit: 20 })).result || {});
  check('a page of 20 listings with 1000-byte notes reads fine', (full.listings || []).length === 20 && BigInt(full.total || 0) === 20n && (full.listings || []).every(x => Buffer.byteLength(x.note) === 1000), (full.listings || []).length);

  // nobody can act as the board or replace its code, not even with its key
  const reup = async () => {
    const c = new Contract({ id: k2.address, abi: ABI, provider, signer: k2, bytecode: WASM });
    const o = (await c.deploy({ abi: JSON.stringify(ABI), ...FLAGS, onlyOperation: true })).operation;
    const tx = new Transaction({ signer: owner, provider, options: { payer: owner.address, rcLimit: await rcOf(owner) } });
    await tx.pushOperation(o);
    await tx.prepare();
    await k2.signTransaction(tx.transaction);
    await owner.signTransaction(tx.transaction);
    const r = await provider.sendTransaction(tx.transaction, true);
    await r.transaction.wait('byBlock', 60000);
    if (r.receipt && r.receipt.reverted) throw new Error('reverted');
  };
  await expectFail('the code can never be replaced, even with the contract key', reup, REFUSED);

  console.log(failures ? `OFFERS: ${failures} FAILED` : 'OFFERS: ALL PASS');
  process.exit(failures ? 1 : 0);
}
main().catch(e => { console.error(e); process.exit(1); });
