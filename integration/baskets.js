// Baskets contract (contracts/baskets) on a REAL local Koinos chain, left running by run.js (KEEP_NODE=1).
// Sets it up exactly the way mainnet will be: contracts/baskets/deploy.js prepares ONE owner-paid transaction (upload with
// authorizes_call_contract + authorizes_upload_contract on, then initialize), the owner signs, deploy.js send adds the
// contract key's signature, deploy.js confirm checks it. Checks: a wallet saves and deletes its own Baskets;
// a sponsor pays (approve + request, like a swap): the weekly payment is held and the request fee goes to fee_to at
// once; the owner approves (payment to fee_to, Basket shown) or refuses (weekly payment refunded, fee kept); the sponsor
// withdraws (weekly payment refunded); a stranger can't decide; the contract
// key can't move held payments; an upload needs an owner announcement first.
const fs = require('fs');
const path = require('path');
const { Provider, Signer, Contract, Transaction } = require('koilib');
const { LocalKoinos } = require('@roamin/local-koinos');
const os = require('os');
const { execFile } = require('child_process');
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'afp-baskets-'));
const KEYFILE = path.join(TMP, 'baskets-contract.key');
// async on purpose: this process produces the chain's blocks, so it must never block while deploy.js waits
const deployJs = (...args) => new Promise(ok => {
  console.log(`\n$ node deploy.js ${args.join(' ')}`);
  execFile(process.execPath, ['deploy.js', ...args], { cwd: path.join(__dirname, '..', 'contracts', 'baskets'), env: { ...process.env, BASKETS_KEY: KEYFILE, TX_DIR: TMP, PAY_TOKEN: JSON.parse(fs.readFileSync(path.join(__dirname, 'deploy.json'), 'utf8')).tokens.tUSDT } }, (err, stdout, stderr) => {
    const out = String(stdout) + String(stderr); process.stdout.write(out.split('\n').map(l => '  | ' + l).join('\n') + '\n'); ok({ code: err ? err.code || 1 : 0, out });
  });
});

const D = JSON.parse(fs.readFileSync(path.join(__dirname, 'deploy.json'), 'utf8'));
const provider = new Provider([D.rpc]);
const WASM = fs.readFileSync(path.join(__dirname, '..', 'contracts', 'baskets', 'build', 'release', 'baskets.wasm'));
const ABI = require('../contracts/baskets/build/baskets-abi.json');
const TOKEN_ABI = require('./fixtures/kcs4-token-abi.json');
const E8 = 100000000n;
const FEE = 1n * E8; // the request fee, never refunded
const PRICE = 10n * E8;

let failures = 0;
const check = (name, ok, detail) => { if (!ok) failures++; console.log(`${ok ? 'PASS' : 'FAIL'}  baskets: ${name}${detail !== undefined ? '  ' + JSON.stringify(detail, (k, v) => (typeof v === 'bigint' ? v.toString() : v)) : ''}`); };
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
  await new LocalKoinos().startBlockProduction();
  const owner = signerOf(D.owner), sponsor = signerOf(D.trader), stranger = signerOf(D.lp);
  const PAY = D.tokens.tUSDT, A = D.tokens.tETH, B2 = D.tokens.tUSDC;
  const tok = (id, s) => new Contract({ id, abi: TOKEN_ABI, provider, signer: s });
  const bal = async (id, who) => BigInt((await tok(id, owner).functions.balance_of({ owner: who })).result?.value || 0);
  const feeTo = Signer.fromSeed('a-few-pools-baskets-fee-' + Date.now()).address;

  const key = Signer.fromSeed('a-few-pools-baskets-test-' + Date.now()); key.provider = provider;
  await send(owner, [[tok(D.koin, owner).functions.transfer, { from: owner.address, to: key.address, value: (5000n * E8).toString() }]]);
  const C = s => new Contract({ id: key.address, abi: ABI, provider, signer: s });
  // set up exactly as on upload day: contracts/baskets/deploy.js prepares ONE transaction (upload + initialize, paid by
  // the owner wallet, signed by the contract key); the owner signs it the way Kondor does (it re-makes the header with its
  // own mana limit, so the id changes); deploy.js send checks it and adds the contract key's signature; confirm checks it
  fs.writeFileSync(KEYFILE, key.getPrivateKey('wif', true), { mode: 0o600 });
  const dj = await deployJs('deploy', owner.address, feeTo, D.rpc);
  check('deploy.js deploy prepares the set-up file', dj.code === 0 && fs.existsSync(path.join(TMP, 'baskets-deploy-tx.json')), dj.out.slice(-200));
  const f = JSON.parse(fs.readFileSync(path.join(TMP, 'baskets-deploy-tx.json'), 'utf8'));
  const ft = f.transaction;
  check('the file is paid by the owner, two operations, signed by the contract key only', ft.header.payer === owner.address && ft.operations.length === 2 && ft.signatures.length === 1);
  // the Owner page rebuilds the two operations itself: they must be exactly deploy.js's
  const { basketsSetupOps } = require('../js/prepared-upload.js');
  const pageOps = await basketsSetupOps(Contract, ABI, key.address, ft.operations[0].upload_contract.bytecode, { owner: owner.address, pay_token: PAY, fee_to: feeTo, price_per_week: PRICE.toString(), max_active: 50, request_fee: FEE.toString() });
  check('the Owner page builds the same operations as deploy.js', JSON.stringify(pageOps) === JSON.stringify(ft.operations));
  const kondorTx = await Transaction.prepareTransaction({ header: { chain_id: ft.header.chain_id, rc_limit: String(BigInt(ft.header.rc_limit) - 1000n), nonce: ft.header.nonce, payer: ft.header.payer }, operations: ft.operations });
  await owner.signTransaction(kondorTx);
  const signedFile = path.join(TMP, 'baskets-deploy-tx-signed.json');
  fs.writeFileSync(signedFile, JSON.stringify({ ...f, transaction: kondorTx }));
  const badFile = path.join(TMP, 'baskets-bad-signed.json');
  const badTx = await Transaction.prepareTransaction({ header: { ...kondorTx.header }, operations: [ft.operations[0]] });
  await owner.signTransaction(badTx);
  fs.writeFileSync(badFile, JSON.stringify({ ...f, transaction: badTx }));
  const bad = await deployJs('send', badFile, D.rpc);
  check('deploy.js send refuses a file with an operation missing', bad.code !== 0 && /Nothing was sent/.test(bad.out));
  const otherFee = Signer.fromSeed('a-few-pools-baskets-other-fee').address;
  for (const [name, ops, signer] of [
    ['payments to another wallet (owner-signed)', await (async () => { const o = JSON.parse(JSON.stringify(ft.operations)); o[1] = (await C(owner).functions.initialize({ owner: owner.address, pay_token: PAY, fee_to: otherFee, price_per_week: PRICE.toString(), max_active: 50, request_fee: FEE.toString() }, { onlyOperation: true })).operation; return JSON.parse(JSON.stringify(o)); })(), owner],
    ['signed by a wallet that is not the owner', ft.operations, stranger],
  ]) {
    const t2 = await Transaction.prepareTransaction({ header: { ...kondorTx.header }, operations: ops });
    await signer.signTransaction(t2);
    const p2 = path.join(TMP, 'baskets-tampered.json');
    fs.writeFileSync(p2, JSON.stringify({ ...f, transaction: t2 }));
    const r2 = await deployJs('send', p2, D.rpc);
    check('deploy.js send refuses: ' + name, r2.code !== 0 && /Nothing was sent/.test(r2.out));
  }
  const sent = await deployJs('send', signedFile, D.rpc);
  check('deploy.js send adds the contract key and sends it', sent.code === 0 && /Sent\./.test(sent.out), sent.out.slice(-200));
  const conf = await deployJs('confirm', signedFile, D.rpc);
  check('deploy.js confirm: settings match (code check where the node can show it)', /CONFIRMED|INCONCLUSIVE/.test(conf.out) && !/FAIL/.test(conf.out), conf.out.slice(-300));
  const st = (await C(owner).functions.get_settings()).result || {};
  check('deployed with the overrides on and initialized in the same transaction', st.owner === owner.address && st.fee_to === feeTo && st.pay_token === PAY && st.price_per_week === PRICE.toString() && st.max_active === 50 && st.request_fee === FEE.toString(), st);
  const again = await deployJs('deploy', owner.address, feeTo, D.rpc);
  check('deploy.js deploy refuses an address that already has code', again.code !== 0 && /already code/.test(again.out));
  await expectFail('initialize a second time is refused', () => send(key, [[C(key).functions.initialize, { owner: stranger.address, pay_token: PAY, fee_to: stranger.address, price_per_week: '1', max_active: 1, request_fee: '0' }]], '500000000'));

  // saved Baskets
  const mix = (name, a, b) => ({ name, entries: [{ token: a, bps: 6000 }, { token: b, bps: 4000 }] });
  await send(sponsor, [[C(sponsor).functions.save_basket, { owner: sponsor.address, slot: 2, basket: mix('Mine', A, B2) }]]);
  let mine = ((await C(owner).functions.get_baskets({ value: sponsor.address })).result || {}).baskets || [];
  check('a wallet saves its own Basket', mine.length === 1 && mine[0].basket.name === 'Mine' && mine[0].slot === 2, mine);
  await expectFail('another wallet cannot save into it', () => send(stranger, [[C(stranger).functions.save_basket, { owner: sponsor.address, slot: 3, basket: mix('X', A, B2) }]]));
  await send(sponsor, [[C(sponsor).functions.delete_basket, { owner: sponsor.address, slot: 2 }]]);
  mine = ((await C(owner).functions.get_baskets({ value: sponsor.address })).result || {}).baskets || [];
  check('a wallet deletes its own Basket', mine.length === 0);

  // sponsored: request (approve + request, as the page will send it)
  const request = async weeks => {
    const pay = (PRICE * BigInt(weeks) + FEE).toString();
    await send(sponsor, [
      [tok(PAY, sponsor).functions.approve, { owner: sponsor.address, spender: key.address, value: pay }],
      [C(sponsor).functions.request_sponsor, { sponsor: sponsor.address, basket: mix('Alt', A, B2), weeks, max_pay: pay }],
    ]);
    const w = ((await C(owner).functions.get_waiting({})).result || {}).requests || [];
    return w[w.length - 1].id;
  };
  const s0 = await bal(PAY, sponsor.address), k0 = await bal(PAY, key.address);
  const id1 = await request(2);
  check('a sponsor pays 2 weeks plus the fee; the weekly payment is held, the fee is at fee_to', (await bal(PAY, sponsor.address)) === s0 - 2n * PRICE - FEE && (await bal(PAY, key.address)) === k0 + 2n * PRICE && (await bal(PAY, feeTo)) === FEE);
  await expectFail('a stranger cannot approve', () => send(stranger, [[C(stranger).functions.approve_sponsor, { id: id1 }]]));
  await expectFail('the contract key cannot move the held payment', async () => send(key, [[tok(PAY, key).functions.transfer, { from: key.address, to: stranger.address, value: '1' }]], await rcOf(key)));
  check('held payment unchanged after the refused transfer', (await bal(PAY, key.address)) === k0 + 2n * PRICE);
  await send(owner, [[C(owner).functions.approve_sponsor, { id: id1 }]]);
  const shown = ((await C(owner).functions.get_sponsored({})).result || {}).requests || [];
  check('approve: payment goes to fee_to and the Basket is shown', (await bal(PAY, feeTo)) === 2n * PRICE + FEE && shown.length === 1 && shown[0].id === id1, { fee: await bal(PAY, feeTo) });

  const id2 = await request(1);
  const s1 = await bal(PAY, sponsor.address);
  await send(owner, [[C(owner).functions.refuse_sponsor, { id: id2 }]]);
  check('refuse: the weekly payment goes back, the fee stays at fee_to', (await bal(PAY, sponsor.address)) === s1 + PRICE && (await bal(PAY, feeTo)) === 2n * PRICE + 2n * FEE);
  const id3 = await request(4);
  const s2 = await bal(PAY, sponsor.address);
  await expectFail('the owner cannot withdraw a sponsor\'s request', () => send(owner, [[C(owner).functions.withdraw_sponsor, { id: id3 }]]));
  await send(sponsor, [[C(sponsor).functions.withdraw_sponsor, { id: id3 }]]);
  check('withdraw: the sponsor gets the weekly payment back', (await bal(PAY, sponsor.address)) === s2 + 4n * PRICE);
  check('nothing left held in the contract', (await bal(PAY, key.address)) === k0);

  // uploads need an owner announcement first
  const reup = new Contract({ id: key.address, abi: ABI, provider, signer: key, bytecode: WASM });
  const upload = async () => { const d = await reup.deploy({ abi: JSON.stringify(ABI), authorizesCallContract: true, authorizesTransactionApplication: false, authorizesUploadContract: true, rcLimit: await rcOf(key) }); await d.transaction.wait('byBlock', 60000); if (d.receipt && d.receipt.reverted) throw new Error('reverted'); };
  await expectFail('an upload without an owner announcement is refused, even signed by the contract key', upload);
  await send(owner, [[C(owner).functions.announce_upgrade, {}]]);
  let ok = false; try { await upload(); ok = true; } catch (e) { console.log('info: upload error', String(e.message || e).slice(0, 140)); }
  check('after the announcement the contract key can upload (the gate is not stuck)', ok);
  const after = ((await C(owner).functions.get_sponsored({})).result || {}).requests || [];
  check('storage survives the re-upload', after.length === 1 && after[0].id === id1);
  await send(owner, [[C(owner).functions.cancel_upgrade, {}]]);
  check('cancel_upgrade closes the window after the upload', !BigInt(((await C(owner).functions.get_upgrade()).result || {}).announced_at || 0));
  await expectFail('after cancel_upgrade, another upload is refused', upload);

  console.log(failures ? `BASKETS: ${failures} FAILED` : 'BASKETS: ALL PASS');
  process.exit(failures ? 1 : 0);
}
main().catch(e => { console.error(e); process.exit(1); });
