// Baskets contract (contracts/baskets) on a REAL local Koinos chain, left running by run.js (KEEP_NODE=1).
// Sets it up exactly the way mainnet will be: contracts/baskets/deploy.js prepares ONE owner-paid transaction (upload with
// all three permission flags on (AB-062), then initialize), the owner signs, deploy.js send adds the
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
// RUN 5 AB-123 (Baskets v3): an announcement names the new code's sha256 (base64url, koilib's plain bytes) and all three flags
// koilib gives bytes back as base64url WITH '=' padding; Node's digest has none
const same64 = (a, b) => String(a || '').replace(/=+$/, '') === String(b || '').replace(/=+$/, '');
const announceFor = wasm => ({ code_sha256: require('crypto').createHash('sha256').update(wasm).digest('base64url'), authorizes_call_contract: true, authorizes_transaction_application: true, authorizes_upload_contract: true });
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
  // AB-062: the set-up switches all three permission flags on (where this node can show them; confirm checks them too)
  let meta = {}; try { meta = (await provider.invokeGetContractMetadata(key.address)).value || {}; } catch (e) {}
  if (Object.keys(meta).length) check('the fresh Baskets has all three permission flags on (AB-062)', !!(meta.authorizes_call_contract && meta.authorizes_upload_contract && meta.authorizes_transaction_application), meta);
  else check('info: this node cannot show contract flags; deploy.js confirm lists all three', /all three permission flags on/.test(conf.out), conf.out.slice(-300));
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

  // uploads (audit round 3, AB-043): the owner announces, the upload is paid by the owner wallet AND signed by the
  // contract key, and the upload itself uses the announcement up (one announcement, one upload)
  const UPGRADE_FLAGS = { authorizesCallContract: true, authorizesTransactionApplication: true, authorizesUploadContract: true };
  const uploadTx = async (id, signerKey, payer, bytecode, abi, signers) => {
    const c = new Contract({ id, abi, provider, signer: signerKey, bytecode });
    const op = (await c.deploy({ abi: JSON.stringify(abi), ...UPGRADE_FLAGS, onlyOperation: true })).operation;
    const tx = new Transaction({ provider, signer: signers[0], options: { payer: payer.address, rcLimit: await rcOf(payer) } });
    await tx.pushOperation(op);
    await tx.prepare();
    for (const s of signers) await s.signTransaction(tx.transaction);
    const r = await provider.sendTransaction(tx.transaction, true);
    await r.transaction.wait('byBlock', 60000);
    if (r.receipt && r.receipt.reverted) throw new Error('reverted');
  };
  const ownerPaid = () => uploadTx(key.address, key, owner, WASM, ABI, [owner, key]);
  const keyPaid = () => uploadTx(key.address, key, key, WASM, ABI, [key]);
  const windowOf = async (c = C(owner)) => BigInt(((await c.functions.get_upgrade()).result || {}).announced_at || 0);
  await expectFail('an upload without an owner announcement is refused, even paid by the owner and signed by the contract key', ownerPaid);
  await send(owner, [[C(owner).functions.announce_upgrade, announceFor(WASM)]]);
  // RUN 5 AB-116: Baskets v3 always waits 24 hours, which this local chain can't reach (its clock moves only with
  // blocks); so here only the refusals are shown, and the accepted upload, the used-up announcement and the one-upload
  // rule are covered by contracts/baskets specs (baskets-rs5.spec.ts) and, on chain, by the same _ownUpload code in the
  // pool's chain test. The v2 -> v3 upgrade below (the mainnet path) runs the upload on chain under v2's rules.
  const u3 = (await C(owner).functions.get_upgrade()).result || {};
  check('RUN 5: the upgrade view names the announced code and opens the upload 24 hours later',
    BigInt(u3.allowed_from || 0) === BigInt(u3.announced_at || 0) + 24n * 3600000n && same64(u3.code_sha256, announceFor(WASM).code_sha256), u3);
  await expectFail('RUN 5 AB-116: an upload inside the first 24 hours is refused, even paid by the owner and signed by the contract key', ownerPaid);
  await expectFail('AB-043: an upload paid by the contract key alone is refused', keyPaid);
  await expectFail('AB-043: an upload paid by the owner but not signed by the contract key is refused', () => uploadTx(key.address, key, owner, WASM, ABI, [owner]));
  check('RUN 5: refused uploads leave the announcement in place', (await windowOf()) > 0n);
  await expectFail('RUN 5 AB-123: announcing with a flag off is refused', () => send(owner, [[C(owner).functions.announce_upgrade, { ...announceFor(WASM), authorizes_upload_contract: false }]]));
  await send(owner, [[C(owner).functions.cancel_upgrade, {}]]);
  check('cancel_upgrade closes the window', (await windowOf()) === 0n);
  await expectFail('after cancel_upgrade, an upload is refused', ownerPaid);
  const status = await deployJs('status', key.address, D.rpc);
  check('deploy.js status reads the owner and a closed window', status.code === 0 && status.out.includes(owner.address) && /Upgrade window\s+closed/.test(status.out), status.out.slice(-300));

  // AB-091: the mainnet path. The live code is Baskets v2 (fixtures/baskets-v2.wasm, sha 8931872a..., built at f41c843),
  // upgraded in place to this build. Saved Baskets, a held sponsor payment and the settings must survive, and
  // deploy.js upgrade must refuse any live code other than v2 (here: the older v1 code, fixtures/baskets-v1.wasm).
  const liveAt = async (wasmFile, abiFile, seed) => {
    const bytes = fs.readFileSync(path.join(__dirname, 'fixtures', wasmFile)), abi = require('./fixtures/' + abiFile);
    const k = Signer.fromSeed(seed + Date.now()); k.provider = provider;
    await send(owner, [[tok(D.koin, owner).functions.transfer, { from: owner.address, to: k.address, value: (100n * E8).toString() }]]);
    const c = new Contract({ id: k.address, abi, provider, signer: k, bytecode: bytes });
    const t = new Transaction({ provider, signer: k, options: { payer: owner.address, rcLimit: await rcOf(owner) } });
    await t.pushOperation((await c.deploy({ abi: JSON.stringify(abi), authorizesCallContract: true, authorizesTransactionApplication: false, authorizesUploadContract: true, onlyOperation: true })).operation);
    await t.pushOperation((await c.functions.initialize({ owner: owner.address, pay_token: PAY, fee_to: feeTo, price_per_week: PRICE.toString(), max_active: 50, request_fee: FEE.toString() }, { onlyOperation: true })).operation);
    await t.prepare(); await owner.signTransaction(t.transaction); await k.signTransaction(t.transaction);
    { const r = await provider.sendTransaction(t.transaction, true); await r.transaction.wait('byBlock', 60000); }
    return k;
  };
  const prepareWith = async k => { fs.writeFileSync(KEYFILE, k.getPrivateKey('wif', true), { mode: 0o600 }); return deployJs('upgrade', k.address, D.rpc, '--yes'); };

  const key1 = await liveAt('baskets-v1.wasm', 'baskets-v1-abi.json', 'a-few-pools-baskets-v1-');
  const p1 = await prepareWith(key1);
  // (this local chain, koinos-chain v1.0.2, cannot show code fingerprints: deploy.js then refuses too, fail-closed; on a
  // mainnet node it names the wrong code. The mainnet answer format is checked in tests/site/baskets-upgrade-from.test.js)
  const NOFP = /does not show the live code fingerprint/;
  check('AB-091: deploy.js upgrade refuses live code that is not Baskets v2 (or that it can not identify)', p1.code !== 0 && (/is not Baskets v2/.test(p1.out) || NOFP.test(p1.out)) && /Nothing was prepared/.test(p1.out), p1.out.slice(-300));

  const key2 = await liveAt('baskets-v2.wasm', 'baskets-v2-abi.json', 'a-few-pools-baskets-v2-');
  const B2c = s => new Contract({ id: key2.address, abi: ABI, provider, signer: s });
  await send(sponsor, [[B2c(sponsor).functions.save_basket, { owner: sponsor.address, slot: 1, basket: mix('Kept', A, B2) }]]);
  const pay2 = (PRICE * 4n + FEE).toString();
  await send(sponsor, [
    [tok(PAY, sponsor).functions.approve, { owner: sponsor.address, spender: key2.address, value: pay2 }],
    [B2c(sponsor).functions.request_sponsor, { sponsor: sponsor.address, basket: mix('Held', A, B2), weeks: 4, max_pay: pay2 }],
  ]);
  const held2 = await bal(PAY, key2.address);
  check('mainnet path: v2 holds the sponsor payment before the upgrade', held2 === 4n * PRICE, { held2 });
  const p0 = await prepareWith(key2);
  const fp = !NOFP.test(p0.out);
  check('AB-091: deploy.js upgrade refuses v2 without an announcement (or, on a node without fingerprints, refuses outright)', p0.code !== 0 && (fp ? /No upgrade is announced/.test(p0.out) : true), p0.out.slice(-200));
  await send(owner, [[B2c(owner).functions.announce_upgrade, announceFor(WASM)]]); // v2 ignores the arguments
  const p2 = await prepareWith(key2);
  if (fp) check('AB-091: deploy.js upgrade prepares over the live v2 code', p2.code === 0 && /Prepared \(NOT sent\)/.test(p2.out), p2.out.slice(-300));
  else check('info: this node cannot show code fingerprints, so deploy.js refuses to prepare (fail-closed); the upload below is built by the test', p2.code !== 0 && NOFP.test(p2.out));
  ok = false; try { await uploadTx(key2.address, key2, owner, WASM, ABI, [owner, key2]); ok = true; } catch (e) { console.log('info: v2 upgrade error', String(e.message || e).slice(0, 140)); }
  check('mainnet path: the live v2 code is upgraded in place to this build (owner pays, contract key signs)', ok);
  const st2 = (await B2c(owner).functions.get_settings()).result || {};
  check('mainnet path: settings survive the upgrade', st2.owner === owner.address && st2.fee_to === feeTo && st2.price_per_week === PRICE.toString(), st2);
  const kept = ((await B2c(owner).functions.get_baskets({ value: sponsor.address })).result || {}).baskets || [];
  check('mainnet path: saved Baskets survive the upgrade', kept.length === 1 && kept[0].basket.name === 'Kept' && kept[0].slot === 1, kept);
  const waiting2 = ((await B2c(owner).functions.get_waiting({})).result || {}).requests || [];
  check('mainnet path: the waiting sponsor request and its payment survive', waiting2.length === 1 && (await bal(PAY, key2.address)) === held2, waiting2);
  check('mainnet path: v2 used the announcement up with the upload (window closed)', (await windowOf(B2c(owner))) === 0n);
  await expectFail('mainnet path: no second upload without a new announcement', () => uploadTx(key2.address, key2, owner, WASM, ABI, [owner, key2]));
  const s3 = await bal(PAY, sponsor.address);
  await send(sponsor, [[B2c(sponsor).functions.withdraw_sponsor, { id: waiting2[0].id }]]);
  check('mainnet path: after the upgrade the sponsor can still take the held payment back', (await bal(PAY, sponsor.address)) === s3 + 4n * PRICE);
  const p3 = await prepareWith(key2);
  check('AB-091: deploy.js upgrade prepares nothing once the new build runs', fp ? p3.code === 0 && /already runs this build/.test(p3.out) : p3.code !== 0 && NOFP.test(p3.out));

  console.log(failures ? `BASKETS: ${failures} FAILED` : 'BASKETS: ALL PASS');
  process.exit(failures ? 1 : 0);
}
main().catch(e => { console.error(e); process.exit(1); });
