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
  await expectFail('only the owner announces an upgrade', () => send(bob, [[C(bob).functions.announce_upgrade, {}]]));
  await send(owner, [[C(owner).functions.announce_upgrade, {}]]);
  await expectFail('AB-043: inside the window, an upload paid by another wallet (with the contract key) is refused', strangerPaid);
  check('AB-043: a refused upload leaves the window open', (await windowOf()) > 0n);
  let upOk = false; try { await upload(); upOk = true; } catch (e) { console.log('  upload error: ' + String(e.message || e).slice(0, 140)); }
  check('after the owner announces, the owner-paid upload signed by the contract key goes through', upOk);
  check('AB-043: the upload used the announcement up (the write in authorize persists on a real chain)', (await windowOf()) === 0n);
  await expectFail('AB-043: a second upload with the same announcement is refused', upload, REFUSED);
  t = await tallies(['koin-poll', 'base-tab']);
  check('votes survive an upgrade', t[0].voters === 2 && t[1].down === '1', t);
  await send(owner, [[C(owner).functions.cancel_upgrade, {}]]);
  await expectFail('after cancel_upgrade the upload is refused again', upload, REFUSED);
  await expectFail('the contract key cannot vote as the contract', () => send(key, [[C(key).functions.vote, { voter: key.address, item: 'base-tab', choice: 1 }]], '500000000'), REFUSED);
  t = await tallies(['base-tab']);
  check('totals unchanged after the refused tries', !Number(t[0].up || 0) && t[0].down === '1', t);

  console.log(failures ? `VOTES: ${failures} FAILED` : 'VOTES: ALL PASS');
  process.exit(failures ? 1 : 0);
}
main().catch(e => { console.error(e); process.exit(1); });
