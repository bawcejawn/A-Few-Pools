// Roadmap votes contract (contracts/votes) on a REAL local Koinos chain, left running by run.js (KEEP_NODE=1).
// Sets it up exactly the way mainnet will be: contracts/votes/deploy.js prepares ONE owner-paid transaction (upload with
// all three permission flags on + initialize with the owner), the owner signs the way Kondor does (a re-made header),
// deploy.js send adds the contract key's signature, deploy.js confirm checks it. Checks: one vote per wallet per item,
// change and take back; nobody votes for someone else; token-weighted items count KOIN balances and anyone can recount;
// new code needs the owner's announcement AND the contract key; nobody can act as the contract.
const fs = require('fs');
const path = require('path');
const os = require('os');
const { execFile } = require('child_process');
const { Provider, Signer, Contract, Transaction } = require('koilib');
const { LocalKoinos } = require('@roamin/local-koinos');
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'afp-votes-'));
const KEYFILE = path.join(TMP, 'votes-contract.key');
// async on purpose: this process produces the chain's blocks, so it must never block while deploy.js waits
const deployJs = (...args) => new Promise(ok => {
  console.log(`\n$ node deploy.js ${args.join(' ')}`);
  execFile(process.execPath, ['deploy.js', ...args], { cwd: path.join(__dirname, '..', 'contracts', 'votes'), env: { ...process.env, VOTES_KEY: KEYFILE, TX_DIR: TMP } }, (err, stdout, stderr) => {
    const out = String(stdout) + String(stderr); process.stdout.write(out.split('\n').map(l => '  | ' + l).join('\n') + '\n'); ok({ code: err ? err.code || 1 : 0, out });
  });
});

const D = JSON.parse(fs.readFileSync(path.join(__dirname, 'deploy.json'), 'utf8'));
const provider = new Provider([D.rpc]);
const WASM = fs.readFileSync(path.join(__dirname, '..', 'contracts', 'votes', 'build', 'release', 'votes.wasm'));
const ABI = require('../contracts/votes/build/votes-abi.json');
const TOKEN_ABI = require('./fixtures/kcs4-token-abi.json');
// RUN 5 AB-123: an announcement names the new code's sha256 (base64url, koilib's plain bytes) and all three flags
// koilib gives bytes back as base64url WITH '=' padding; Node's digest has none
const same64 = (a, b) => String(a || '').replace(/=+$/, '') === String(b || '').replace(/=+$/, '');
const announceFor = wasm => ({ code_sha256: require('crypto').createHash('sha256').update(wasm).digest('base64url'), authorizes_call_contract: true, authorizes_transaction_application: true, authorizes_upload_contract: true });
const E8 = 100000000n;

let failures = 0;
const check = (name, ok, detail) => { if (!ok) failures++; console.log(`${ok ? 'PASS' : 'FAIL'}  votes: ${name}${detail !== undefined ? '  ' + JSON.stringify(detail) : ''}`); };
// re: what the failure must say (an authority refusal, not a timeout or a node hiccup)
const expectFail = async (name, fn, re) => { try { await fn(); check(name, false, 'did not fail'); } catch (e) { const m = String(e.message || e); check(name, !re || re.test(m), m.slice(0, 140)); } };
const REFUSED = /authoriz|authority|reverted|not authorized/i;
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
  const owner = signerOf(D.owner), ann = signerOf(D.trader), bob = signerOf(D.lp);
  const tok = (id, s) => new Contract({ id, abi: TOKEN_ABI, provider, signer: s });
  const key = Signer.fromSeed('a-few-pools-votes-test-' + Date.now()); key.provider = provider;
  // KOIN only so the contract key has mana for the refused upload test below (on mainnet it never holds any)
  await send(owner, [[tok(D.koin, owner).functions.transfer, { from: owner.address, to: key.address, value: (5000n * E8).toString() }]]);
  const C = s => new Contract({ id: key.address, abi: ABI, provider, signer: s });

  fs.writeFileSync(KEYFILE, key.getPrivateKey('wif', true), { mode: 0o600 });
  const dj = await deployJs('deploy', owner.address, D.rpc);
  check('deploy.js deploy prepares the set-up file', dj.code === 0 && fs.existsSync(path.join(TMP, 'votes-deploy-tx.json')), dj.out.slice(-200));
  const f = JSON.parse(fs.readFileSync(path.join(TMP, 'votes-deploy-tx.json'), 'utf8'));
  const ft = f.transaction;
  check('the file is paid by the owner, upload + initialize, signed by the contract key only', ft.header.payer === owner.address && ft.operations.length === 2 && !!ft.operations[0].upload_contract && !!ft.operations[1].call_contract && ft.signatures.length === 1);
  const { votesSetupOps } = require('../js/prepared-upload.js');
  check('the Owner page builds the same operations as deploy.js', JSON.stringify(await votesSetupOps(Contract, ABI, key.address, ft.operations[0].upload_contract.bytecode, owner.address)) === JSON.stringify(ft.operations));
  // the owner signs the way Kondor does: its own mana limit, so the header and id change
  const kondorTx = await Transaction.prepareTransaction({ header: { chain_id: ft.header.chain_id, rc_limit: String(BigInt(ft.header.rc_limit) - 1000n), nonce: ft.header.nonce, payer: ft.header.payer }, operations: ft.operations });
  await owner.signTransaction(kondorTx);
  const signedFile = path.join(TMP, 'votes-deploy-tx-signed.json');
  fs.writeFileSync(signedFile, JSON.stringify({ ...f, transaction: kondorTx }));
  // a tampered file: the upload with the upload flag off (the code could then be replaced), owner-signed
  const u = JSON.parse(JSON.stringify(ft.operations));
  u[0].upload_contract.authorizes_upload_contract = false;
  const badTx = await Transaction.prepareTransaction({ header: { ...kondorTx.header }, operations: u });
  await owner.signTransaction(badTx);
  const badFile = path.join(TMP, 'votes-bad-signed.json');
  fs.writeFileSync(badFile, JSON.stringify({ ...f, transaction: badTx }));
  const bad = await deployJs('send', badFile, D.rpc);
  check('deploy.js send refuses an upload with a flag off', bad.code !== 0 && /operations are not exactly/.test(bad.out) && /Nothing was sent/.test(bad.out));
  const strangerTx = await Transaction.prepareTransaction({ header: { ...kondorTx.header }, operations: ft.operations });
  await bob.signTransaction(strangerTx);
  const strangerFile = path.join(TMP, 'votes-stranger-signed.json');
  fs.writeFileSync(strangerFile, JSON.stringify({ ...f, transaction: strangerTx }));
  const st = await deployJs('send', strangerFile, D.rpc);
  check('deploy.js send refuses a file not signed by the owner', st.code !== 0 && /no valid signature from the owner/.test(st.out) && /Nothing was sent/.test(st.out));
  const sent = await deployJs('send', signedFile, D.rpc);
  check('deploy.js send adds the contract key and sends it', sent.code === 0 && /Sent\./.test(sent.out), sent.out.slice(-200));
  const conf = await deployJs('confirm', signedFile, D.rpc);
  check('deploy.js confirm: the totals can be read (code and flags where the node can show them)', /CONFIRMED|INCONCLUSIVE/.test(conf.out) && !/FAIL/.test(conf.out), conf.out.slice(-300));
  const again = await deployJs('deploy', owner.address, D.rpc);
  check('deploy.js deploy refuses an address that already has code', again.code !== 0 && /already code/.test(again.out));
  const settings = ((await C(owner).functions.get_settings()).result || {});
  check('initialize made the owner wallet the owner', settings.owner === owner.address, settings);
  await expectFail('initialize cannot run a second time', () => send(bob, [[C(bob).functions.initialize, { owner: bob.address }]]));

  const tallies = async ids => ((await C(owner).functions.get_tallies({ ids })).result || {}).tallies || [];
  const mine = async (s, item) => Number(((await C(owner).functions.get_vote({ voter: s.address, item })).result || {}).value || 0);
  const vote = (s, item, choice) => send(s, [[C(s).functions.vote, { voter: s.address, item, choice }]]);
  // AB-049: only items the owner opened accept votes
  await expectFail('a vote on an item the owner has not opened is refused', () => vote(ann, 'base-tab', 1));
  await expectFail('only the owner opens an item', () => send(bob, [[C(bob).functions.set_rule, { item: 'base-tab', mode: 0 }]]));
  await send(owner, [[C(owner).functions.set_rule, { item: 'base-tab', mode: 0 }], [C(owner).functions.set_rule, { item: 'lp-share-move', mode: 0 }]]);
  check('the owner opened the items', (await tallies(['base-tab', 'lp-share-move'])).every(x => x.open === true), await tallies(['base-tab']));
  await vote(ann, 'base-tab', 1);
  await vote(bob, 'base-tab', 2);
  await vote(ann, 'lp-share-move', 1);
  let t = await tallies(['base-tab', 'lp-share-move']);
  check('one vote per wallet per item, totals per item', t[0].up === '1' && t[0].down === '1' && t[1].up === '1' && !Number(t[1].down || 0), t);
  await vote(ann, 'base-tab', 1);
  t = await tallies(['base-tab']);
  check('the same vote again changes nothing', t[0].up === '1', t);
  await vote(ann, 'base-tab', 2);
  t = await tallies(['base-tab']);
  check('a wallet changes its vote', !Number(t[0].up || 0) && t[0].down === '2' && (await mine(ann, 'base-tab')) === 2, t);
  await vote(ann, 'base-tab', 0);
  t = await tallies(['base-tab']);
  check('a wallet takes its vote back', !Number(t[0].up || 0) && t[0].down === '1' && (await mine(ann, 'base-tab')) === 0, t);
  await expectFail('nobody votes for another wallet', () => send(bob, [[C(bob).functions.vote, { voter: ann.address, item: 'base-tab', choice: 1 }]]), REFUSED);
  await expectFail('a bad item is refused', () => vote(ann, 'Base Tab', 1));

  // token-weighted item: counts KOIN balances; anyone can recount after tokens move
  const bal = async s => BigInt(((await tok(D.koin, owner).functions.balance_of({ owner: s.address })).result || {}).value || 0);
  await expectFail('only the owner sets an item rule', () => send(bob, [[C(bob).functions.set_rule, { item: 'koin-poll', mode: 1, token: D.koin }]]));
  await send(owner, [[C(owner).functions.set_rule, { item: 'koin-poll', mode: 1, token: D.koin }]]);
  await expectFail('no rule change on an item people already voted on', () => send(owner, [[C(owner).functions.set_rule, { item: 'base-tab', mode: 1, token: D.koin }]]));
  // AB-200: an open item's rule can't be swapped, not even before the first vote
  await expectFail('no rule change on an open item nobody voted on yet (another token)', () => send(owner, [[C(owner).functions.set_rule, { item: 'koin-poll', mode: 1, token: bob.address }]]));
  await expectFail('no rule change on an open item nobody voted on yet (back to one wallet)', () => send(owner, [[C(owner).functions.set_rule, { item: 'koin-poll', mode: 0 }]]));
  t = await tallies(['koin-poll']);
  check('the open item kept its rule', Number(t[0].mode) === 1 && t[0].token === D.koin && !t[0].locked, t);
  await vote(ann, 'koin-poll', 1);
  const annKoin = await bal(ann);
  t = await tallies(['koin-poll']);
  check('a weighted vote counts the wallet\'s KOIN', BigInt(t[0].up) > 0n && BigInt(t[0].up) >= annKoin && Number(t[0].mode) === 1 && t[0].token === D.koin && t[0].voters === 1, { t, annKoin: String(annKoin) });
  const half = annKoin / 2n;
  await send(ann, [[tok(D.koin, ann).functions.transfer, { from: ann.address, to: bob.address, value: half.toString() }]]);
  await send(bob, [[C(bob).functions.recount, { voter: ann.address, item: 'koin-poll' }]]);
  const after = await bal(ann);
  t = await tallies(['koin-poll']);
  check('anyone recounts a weighted vote after tokens moved', BigInt(t[0].up) === after && after < annKoin, { t, after: String(after) });
  await vote(bob, 'koin-poll', 2);
  t = await tallies(['koin-poll']);
  check('a second weighted voter counts on the other side', BigInt(t[0].down) === await bal(bob) && t[0].voters === 2, t);

  // new code needs the owner's announcement AND the contract key; nobody can act as the contract
  const reup = new Contract({ id: key.address, abi: ABI, provider, signer: key, bytecode: WASM });
  // paid by the owner and signed by both, so only the upload authority itself can refuse or allow it
  const upload = async () => {
    const op = (await reup.deploy({ abi: JSON.stringify(ABI), authorizesCallContract: true, authorizesTransactionApplication: true, authorizesUploadContract: true, onlyOperation: true })).operation;
    const tx = new Transaction({ signer: owner, provider, options: { payer: owner.address, rcLimit: await rcOf(owner) } });
    await tx.pushOperation(op);
    await tx.prepare();
    await key.signTransaction(tx.transaction);
    await owner.signTransaction(tx.transaction);
    const r = await provider.sendTransaction(tx.transaction, true);
    await r.transaction.wait('byBlock', 60000);
    if (r.receipt && r.receipt.reverted) throw new Error('reverted');
  };
  // AB-043: the same upload paid by another wallet (signed by it and the contract key, not by the owner) is refused
  const strangerPaid = async () => {
    const op = (await reup.deploy({ abi: JSON.stringify(ABI), authorizesCallContract: true, authorizesTransactionApplication: true, authorizesUploadContract: true, onlyOperation: true })).operation;
    const tx = new Transaction({ signer: bob, provider, options: { payer: bob.address, rcLimit: await rcOf(bob) } });
    await tx.pushOperation(op);
    await tx.prepare();
    await key.signTransaction(tx.transaction);
    await bob.signTransaction(tx.transaction);
    const r = await provider.sendTransaction(tx.transaction, true);
    await r.transaction.wait('byBlock', 60000);
    if (r.receipt && r.receipt.reverted) throw new Error('reverted');
  };
  const windowOf = async () => BigInt(((await C(owner).functions.get_upgrade()).result || {}).announced_at || 0);
  await expectFail('an upload without an owner announcement is refused, even with the contract key', upload, REFUSED);
  await expectFail('only the owner announces an upgrade', () => send(bob, [[C(bob).functions.announce_upgrade, announceFor(WASM)]]));
  await expectFail('RUN 5 AB-123: announcing with a flag off is refused', () => send(owner, [[C(owner).functions.announce_upgrade, { ...announceFor(WASM), authorizes_call_contract: false }]]));
  await send(owner, [[C(owner).functions.announce_upgrade, announceFor(WASM)]]);
  const u5 = (await C(owner).functions.get_upgrade()).result || {};
  check('RUN 5: the upgrade view names the announced code and opens the upload 24 hours later',
    BigInt(u5.allowed_from || 0) === BigInt(u5.announced_at || 0) + 24n * 3600000n && same64(u5.code_sha256, announceFor(WASM).code_sha256), u5);
  // RUN 5 AB-116: this code always waits 24 hours, which this local chain can't reach (its clock moves only with
  // blocks); the accepted upload and the one-upload rule are covered by contracts/votes specs (votes-rs5.spec.ts) and
  // by the live-code upgrade below, which runs on chain under the live code's rules.
  await expectFail('RUN 5 AB-116: an upload inside the first 24 hours is refused, even paid by the owner and signed by the contract key', upload, REFUSED);
  await expectFail('AB-043: an upload paid by another wallet (with the contract key) is refused', strangerPaid);
  check('a refused upload leaves the announcement in place', (await windowOf()) > 0n);
  t = await tallies(['koin-poll', 'base-tab']);
  check('votes unchanged by the refused uploads', t[0].voters === 2 && t[1].down === '1', t);
  await send(owner, [[C(owner).functions.cancel_upgrade, {}]]);
  check('cancel_upgrade closes the window', (await windowOf()) === 0n);
  await expectFail('after cancel_upgrade the upload is refused again', upload, REFUSED);
  await expectFail('the contract key cannot vote as the contract', () => send(key, [[C(key).functions.vote, { voter: key.address, item: 'base-tab', choice: 1 }]], '500000000'), REFUSED);
  t = await tallies(['base-tab']);
  check('totals unchanged after the refused tries', !Number(t[0].up || 0) && t[0].down === '1', t);

  // RUN 5 AB-124: the mainnet path. The live Roadmap votes code (integration/fixtures/votes-live.wasm, sha 129ef5a9...,
  // set up 2026-12-06) is upgraded in place to this build: the owner, opened items, votes and rule locks must survive,
  // and deploy.js upgrade refuses any other live code (or, on this node without fingerprints, refuses outright).
  {
    const LIVE = fs.readFileSync(path.join(__dirname, 'fixtures', 'votes-live.wasm')), LIVE_ABI = require('./fixtures/votes-live-abi.json');
    const k = Signer.fromSeed('a-few-pools-votes-live-' + Date.now()); k.provider = provider;
    const L = s => new Contract({ id: k.address, abi: LIVE_ABI, provider, signer: s });
    const N = s => new Contract({ id: k.address, abi: ABI, provider, signer: s });
    const lc = new Contract({ id: k.address, abi: LIVE_ABI, provider, signer: k, bytecode: LIVE });
    const t0 = new Transaction({ provider, signer: k, options: { payer: owner.address, rcLimit: await rcOf(owner) } });
    await t0.pushOperation((await lc.deploy({ abi: JSON.stringify(LIVE_ABI), authorizesCallContract: true, authorizesTransactionApplication: true, authorizesUploadContract: true, onlyOperation: true })).operation);
    await t0.pushOperation((await lc.functions.initialize({ owner: owner.address }, { onlyOperation: true })).operation);
    await t0.prepare(); await owner.signTransaction(t0.transaction); await k.signTransaction(t0.transaction);
    { const r = await provider.sendTransaction(t0.transaction, true); await r.transaction.wait('byBlock', 60000); }
    await send(owner, [[L(owner).functions.set_rule, { item: 'live-item', mode: 0 }], [L(owner).functions.set_rule, { item: 'live-unvoted', mode: 0 }], [L(owner).functions.set_rule, { item: 'live-koin', mode: 1, token: D.koin }]]);
    await send(ann, [[L(ann).functions.vote, { voter: ann.address, item: 'live-item', choice: 1 }]]);
    await send(bob, [[L(bob).functions.vote, { voter: bob.address, item: 'live-item', choice: 2 }]]);
    fs.writeFileSync(KEYFILE, k.getPrivateKey('wif', true), { mode: 0o600 });
    const NOFP = /does not show the live code fingerprint/;
    const p0 = await deployJs('upgrade', k.address, D.rpc, '--yes');
    const fp = !NOFP.test(p0.out);
    check('AB-124: deploy.js upgrade refuses without an announcement (or, on a node without fingerprints, refuses outright)', p0.code !== 0 && (fp ? /No upgrade is announced/.test(p0.out) : true) && /Nothing was prepared/.test(p0.out), p0.out.slice(-200));
    await send(owner, [[N(owner).functions.announce_upgrade, announceFor(WASM)]]); // the live code ignores the arguments
    const p1 = await deployJs('upgrade', k.address, D.rpc, '--yes');
    if (fp) check('AB-124: deploy.js upgrade prepares over the live Votes code', p1.code === 0 && /Prepared \(NOT sent\)/.test(p1.out), p1.out.slice(-300));
    else check('info: this node cannot show code fingerprints, so deploy.js refuses to prepare (fail-closed); the upload below is built by the test', p1.code !== 0 && NOFP.test(p1.out));
    const nc = new Contract({ id: k.address, abi: ABI, provider, signer: k, bytecode: WASM });
    let ok = false;
    try {
      const tx = new Transaction({ signer: owner, provider, options: { payer: owner.address, rcLimit: await rcOf(owner) } });
      await tx.pushOperation((await nc.deploy({ abi: JSON.stringify(ABI), authorizesCallContract: true, authorizesTransactionApplication: true, authorizesUploadContract: true, onlyOperation: true })).operation);
      await tx.prepare(); await k.signTransaction(tx.transaction); await owner.signTransaction(tx.transaction);
      const r = await provider.sendTransaction(tx.transaction, true); await r.transaction.wait('byBlock', 60000);
      ok = !(r.receipt && r.receipt.reverted);
    } catch (e) { console.log('  live upgrade error: ' + String(e.message || e).slice(0, 140)); }
    check('AB-124: the live Votes code is upgraded in place to this build (owner pays, contract key signs)', ok);
    const st = (await N(owner).functions.get_settings()).result || {};
    check('AB-124: the owner survives the upgrade', st.owner === owner.address, st);
    const lt = ((await N(owner).functions.get_tallies({ ids: ['live-item'] })).result || {}).tallies || [];
    check('AB-124: opened items, votes and rule locks survive the upgrade', lt.length === 1 && lt[0].up === '1' && lt[0].down === '1' && lt[0].voters === 2 && lt[0].open === true && lt[0].locked === true, lt);
    const u6 = (await N(owner).functions.get_upgrade()).result || {};
    check('AB-124: the upload used the announcement up', !Number(u6.announced_at || 0), u6);
    await send(ann, [[N(ann).functions.vote, { voter: ann.address, item: 'live-item', choice: 0 }]]);
    const lt2 = ((await N(owner).functions.get_tallies({ ids: ['live-item'] })).result || {}).tallies || [];
    check('AB-124: a vote made under the live code can be taken back under the new code', !Number(lt2[0].up || 0) && lt2[0].voters === 1, lt2);
    // the new rules now hold on the upgraded contract (what this upgrade exists for)
    await expectFail('AB-200: an item opened under the live code, with no votes yet, can not get another rule after the upgrade', () => send(owner, [[N(owner).functions.set_rule, { item: 'live-unvoted', mode: 1, token: D.koin }]]));
    await expectFail('AB-200: the same for a KOIN item opened under the live code', () => send(owner, [[N(owner).functions.set_rule, { item: 'live-koin', mode: 1, token: bob.address }]]));
    const lk = (((await N(owner).functions.get_tallies({ ids: ['live-koin'] })).result || {}).tallies || [])[0] || {};
    check('AB-200: its token rule survived the upgrade', Number(lk.mode) === 1 && lk.token === D.koin && lk.open === true, lk);
    await send(bob, [[N(bob).functions.vote, { voter: bob.address, item: 'live-unvoted', choice: 1 }]]);
    check('AB-200: that item still takes votes under its own rule', ((((await N(owner).functions.get_tallies({ ids: ['live-unvoted'] })).result || {}).tallies || [])[0] || {}).up === '1');
    const nUp = async () => {
      const tx = new Transaction({ signer: owner, provider, options: { payer: owner.address, rcLimit: await rcOf(owner) } });
      await tx.pushOperation((await nc.deploy({ abi: JSON.stringify(ABI), authorizesCallContract: true, authorizesTransactionApplication: true, authorizesUploadContract: true, onlyOperation: true })).operation);
      await tx.prepare(); await k.signTransaction(tx.transaction); await owner.signTransaction(tx.transaction);
      const r = await provider.sendTransaction(tx.transaction, true); await r.transaction.wait('byBlock', 60000);
      if (r.receipt && r.receipt.reverted) throw new Error('reverted');
    };
    await expectFail('AB-124 + RUN 5: after the upgrade, an upload without an announcement is refused', nUp, REFUSED);
    await send(owner, [[N(owner).functions.announce_upgrade, announceFor(WASM)]]);
    const u7 = (await N(owner).functions.get_upgrade()).result || {};
    check('AB-124 + RUN 5: the upgraded contract answers the 24-hour window and the named code', BigInt(u7.allowed_from || 0) === BigInt(u7.announced_at || 0) + 24n * 3600000n && same64(u7.code_sha256, announceFor(WASM).code_sha256), u7);
    await expectFail('AB-124 + RUN 5: after the upgrade, an upload right after a new announcement is refused (24-hour wait)', nUp, REFUSED);
    await send(owner, [[N(owner).functions.cancel_upgrade, {}]]);
    // deploy.js confirm on a votes-upgrade file (the real script path; fingerprints may be hidden on this node)
    const upFile = path.join(TMP, 'votes-upgrade-confirm.json');
    fs.writeFileSync(upFile, JSON.stringify({ what: 'votes-upgrade', contract: k.address, owner: owner.address, rpc: D.rpc, wasm_sha256: require('crypto').createHash('sha256').update(WASM).digest('hex') }));
    const cu = await deployJs('confirm', upFile, D.rpc);
    check('AB-124: deploy.js confirm reads a votes-upgrade file: owner unchanged and window closed (code and flags where the node shows them)', /owner is still/.test(cu.out) && /ok  +the upgrade window is closed/.test(cu.out) && /CONFIRMED|INCONCLUSIVE/.test(cu.out) && !/FAIL/.test(cu.out), cu.out.slice(-300));
  }

  console.log(failures ? `VOTES: ${failures} FAILED` : 'VOTES: ALL PASS');
  process.exit(failures ? 1 : 0);
}
main().catch(e => { console.error(e); process.exit(1); });
