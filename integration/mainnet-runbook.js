// Rehearses the MAINNET v4 -> v5 upgrade runbook command by command on the private chain left running by run.js
// (KEEP_NODE=1): a v4 contract set up like today's mainnet one (integration/fixtures/pool-v4.wasm = the code live since
// 6 Dec 2026, all three permission flags on, with liquidity in it), then exactly the deploy.js commands the owner will type (preflight, status, upgrade, confirm,
// verify, lockout-test, reupload), with the owner's announce, cancel and "Send prepared upgrade" done the way the pools
// page owner panel does them. Uses its own temporary key file and folder, never pool-contract.key.
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFile } = require('child_process');
const { Provider, Signer, Contract, Transaction } = require('koilib');
const { LocalKoinos } = require('@roamin/local-koinos');
const ownerSends = require('./owner-sends');

const D = JSON.parse(fs.readFileSync(path.join(__dirname, 'deploy.json'), 'utf8'));
const provider = new Provider([D.rpc]);
const POOL_DIR = path.join(__dirname, '..', 'contracts', 'pool');
const OLD_WASM = fs.readFileSync(path.join(__dirname, 'fixtures', 'pool-v4.wasm'));
const OLD_ABI = require('./fixtures/pool-v4-abi.json');
const NEW_ABI = require('../contracts/pool/build/pool-abi.json');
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
const deployJsWith = (keyfile, ...args) => new Promise(ok => {
  console.log(`\n$ node deploy.js ${args.join(' ')}`);
  execFile(process.execPath, ['deploy.js', ...args], { cwd: POOL_DIR, env: { ...process.env, POOL_KEY: keyfile, TX_DIR: tmp, KOIN_ID: D.koin, POOL_TOKENS: [D.koin, D.tokens.tETH, D.tokens.tUSDT].join(',') } }, (err, stdout, stderr) => {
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

  // today's mainnet situation: a v4 contract made with deploy.js keygen, owned by the owner wallet, all three flags on,
  // with a filled pool and a KOIN pool
  const kg = await deployJs('keygen');
  const contract = (kg.out.match(/Contract address: (\w+)/) || [])[1];
  if (!contract) throw new Error('keygen failed');
  const key = signerOf(fs.readFileSync(KEYFILE, 'utf8').trim()); // the test's own throwaway key
  await send(owner, [[tok(D.koin, owner).functions.transfer, { from: owner.address, to: contract, value: (5000n * E8).toString() }]]);
  const v4 = new Contract({ id: contract, abi: OLD_ABI, provider, signer: key, bytecode: OLD_WASM });
  const upV4 = async on => (await v4.deploy({ abi: JSON.stringify(OLD_ABI), authorizesCallContract: on, authorizesTransactionApplication: on, authorizesUploadContract: on, rcLimit: await rcOf(contract) })).transaction.wait('byBlock', 60000);
  await upV4(false);
  await send(key, [[v4.functions.initialize, { owner: owner.address }]], '100000000');
  await upV4(true);
  const P = (abi, s) => new Contract({ id: contract, abi, provider, signer: s });
  await send(owner, [[P(OLD_ABI, owner).functions.create_pool, { token_a: A, token_b: B, fee_bps: 100 }]]);
  await send(owner, [
    [tok(A, owner).functions.approve, { owner: owner.address, spender: contract, value: (10n * E8).toString() }],
    [tok(B, owner).functions.approve, { owner: owner.address, spender: contract, value: (30000n * E8).toString() }],
    [P(OLD_ABI, owner).functions.add_liquidity, { from: owner.address, token_a: A, token_b: B, amount_a: (10n * E8).toString(), amount_b: (30000n * E8).toString(), min_shares: '1' }],
  ]);
  // a KOIN pool too, so the KOIN on the contract is part pool money, part leftover mana funding (like mainnet)
  await send(owner, [[P(OLD_ABI, owner).functions.create_pool, { token_a: D.koin, token_b: A, fee_bps: 300 }]]);
  await send(owner, [
    [tok(A, owner).functions.approve, { owner: owner.address, spender: contract, value: (1n * E8).toString() }],
    [P(OLD_ABI, owner).functions.add_liquidity, { from: owner.address, token_a: D.koin, token_b: A, amount_a: (300n * E8).toString(), amount_b: (1n * E8).toString(), min_shares: '1' }],
  ]);
  // fee settings made under v4, as on mainnet (the bot collects): they must keep working after the upgrade (AB-211)
  const feeWallet = Signer.fromSeed('runbook fee wallet').address;
  await send(owner, [[P(OLD_ABI, owner).functions.set_fee_settings, { fee_to: feeWallet, collector: trader.address }]]);
  const poolBefore = (await P(OLD_ABI, owner).functions.get_pool({ token_a: A, token_b: B })).result;
  const sharesOf0 = BigInt((await P(OLD_ABI, owner).functions.get_shares({ token_a: A, token_b: B, account: owner.address })).result?.value || 0);
  const isNew = async () => { try { return Number((await P(NEW_ABI, owner).functions.get_version()).result?.value || 0) >= 5; } catch (e) { return false; } };
  const upgradeInfo = async () => (await P(NEW_ABI, owner).functions.get_upgrade()).result || {};

  // the runbook, in order
  let r = await deployJs('preflight', contract, D.rpc);
  check('preflight shows the owner wallet pays and its mana', r.code === 0 && /Owner wallet \(pays the upload\) mana \d/.test(r.out), r.out.slice(-400));
  r = await deployJs('status', contract, D.rpc);
  check('status (read-only) runs on v4', r.code === 0 && /upgrade delay[^:\n]*: OFF/.test(r.out), r.out.slice(-300));
  r = await deployJs('lockout-test', contract, D.rpc);
  check('lockout-test refuses to run while v4 is live (it would really move a satoshi)', r.code !== 0 && /new code is not live/.test(r.out));
  r = await deployJs('preflight', contract, D.rpc);
  check('preflight (read-only) says OK on a healthy v4 contract', r.code === 0 && /Live code: v4/.test(r.out) && /PREFLIGHT OK/.test(r.out), r.out.slice(-400));
  check('preflight lists the pools and their books', /pool .*fee 100 bps/.test(r.out) && /held 5300 +pools' books 300 +extra 5000\b/.test(r.out), r.out.slice(0, 900));
  r = await deployJs('upgrade', contract, D.rpc);
  check('upgrade without --yes sends nothing', r.code !== 0 && /--yes/.test(r.out));
  r = await deployJs('upgrade', contract, D.rpc, '--yes');
  check('upgrade with no announcement sends nothing', r.code !== 0 && /No upgrade is announced/.test(r.out));
  // owner panel: Announce upgrade (delay off: the 24-hour window opens at once)
  await send(owner, [[P(OLD_ABI, owner).functions.announce_upgrade, {}]]);
  const contractRc = String(await provider.getAccountRc(contract));
  r = await deployJs('upgrade', contract, D.rpc, '--yes');
  const upFile = path.join(tmp, 'upgrade-tx.json');
  check('upgrade --yes only prepares the file, paid by the owner wallet; nothing is sent', r.code === 0 && /Prepared \(NOT sent\)/.test(r.out) && fs.existsSync(upFile) && JSON.parse(fs.readFileSync(upFile, 'utf8')).transaction.header.payer === owner.address && !(await isNew()), r.out.slice(-300));
  r = await deployJs('confirm', 'upgrade-tx.json', D.rpc);
  check('confirm before the owner sent it: not found', r.code !== 0 && /NOT FOUND/.test(r.out), r.out.slice(-300));
  // owner panel: Send prepared upgrade, where Kondor re-makes the header with its own mana limit (new id, only the
  // owner's signature), so the page saves upgrade-tx-signed.json and the owner runs deploy.js send on it
  const prepRc = Number(JSON.parse(fs.readFileSync(upFile, 'utf8')).transaction.header.rc_limit);
  const km = await ownerSends.kondorRemakes(owner, upFile, Math.floor(prepRc * 0.9));
  check('Kondor\'s re-made transaction has a new id and only the owner signature', km.id !== km.oldId && JSON.parse(fs.readFileSync(km.out, 'utf8')).transaction.signatures.length === 1);
  // a tampered signed file is refused and nothing is sent: another contract's upload, and the owner's signature removed
  const tampered = (name, edit) => { const f = JSON.parse(fs.readFileSync(km.out, 'utf8')); edit(f); const p = path.join(tmp, name); fs.writeFileSync(p, JSON.stringify(f)); return p; };
  r = await deployJs('send', tampered('t1.json', f => { f.transaction.header.rc_limit = String(prepRc - 1); }), D.rpc);
  check('send refuses a header edited after the owner signed (id no longer matches)', r.code !== 0 && /does not match its contents/.test(r.out) && /Nothing was sent/.test(r.out) && !(await isNew()), r.out.slice(-300));
  r = await deployJs('send', tampered('t2.json', f => { f.transaction.signatures = []; }), D.rpc);
  check('send refuses a file without the owner signature', r.code !== 0 && /no valid signature from the owner/.test(r.out) && !(await isNew()), r.out.slice(-300));
  r = await deployJs('send', tampered('t3.json', f => { f.contract = trader.address; }), D.rpc);
  check('send refuses a file for another contract (key does not match)', r.code !== 0 && /Nothing was sent/.test(r.out) && !(await isNew()), r.out.slice(-300));
  // files the owner wallet really signed (the id matches) but that are not exactly this build's upload: refused
  const ownerSigned = async (name, edit, header = {}) => {
    const f = JSON.parse(fs.readFileSync(km.out, 'utf8')); const ops = JSON.parse(JSON.stringify(f.transaction.operations)); edit(ops, f);
    const t = await Transaction.prepareTransaction({ header: { ...f.transaction.header, ...header }, operations: ops }); t.signatures = []; await owner.signTransaction(t);
    const p = path.join(tmp, name); fs.writeFileSync(p, JSON.stringify({ ...f, transaction: JSON.parse(JSON.stringify(t)) })); return p;
  };
  const refused = async (what, p, re) => { const x = await deployJs('send', p, D.rpc); check('send refuses ' + what, x.code !== 0 && re.test(x.out) && /Nothing was sent/.test(x.out) && !(await isNew()), x.out.slice(-300)); };
  await refused('another abi text (signed by the owner)', await ownerSigned('t4.json', o => { o[0].upload_contract.abi = '{"x":1}'; }), /not exactly the upload/);
  await refused('bytecode text with padding in the middle', await ownerSigned('t5.json', o => { const b = o[0].upload_contract.bytecode, pad = '='.repeat((4 - b.length % 4) % 4); o[0].upload_contract.bytecode = b + (pad || 'QQ==') + 'QUJD'; }), /not exactly the upload/);
  await refused('an extra operation field', await ownerSigned('t6.json', o => { o[0].call_contract = { contract_id: contract, entry_point: 1, args: '' }; }), /not exactly the upload/);
  await refused('a mana limit far too low for the upload', await ownerSigned('t7.json', () => {}, { rc_limit: '1000' }), /too low for this upload/);
  await refused('a stale nonce', await ownerSigned('t8.json', () => {}, { nonce: 'KAE=' }), /out of date/);
  r = await deployJs('send', km.out, D.rpc);
  check('deploy.js send adds the contract key signature and the upgrade goes through', r.code === 0 && /\nSent\./.test(r.out) && (await isNew()), r.out.slice(-400));
  r = await deployJs('confirm', km.out, D.rpc);
  check('confirm: the new code is live, all three flags on, owner unchanged', ((r.code === 0 && /\nCONFIRMED/.test(r.out)) || (r.code === 2 && /only the transaction flag was proven/.test(r.out) && /ok +the contract runs this build/.test(r.out) && /ok +owner is/.test(r.out) && /ok +in a block, not reverted/.test(r.out))), r.out.slice(-400));
  check('the owner wallet paid: the pool spent none of its own mana (AB-023)', String(await provider.getAccountRc(contract)) === contractRc);
  r = await deployJs('upgrade', contract, D.rpc, '--yes');
  check('running upgrade a second time does nothing', r.code === 0 && /already runs this build/.test(r.out));
  // note: this upload's own window-closing event comes from v4 code, so it still names nobody; v5's events (named
  // under the pool and the owner, AB-067) start with the first announcement after the upgrade
  check('v4 authorized the v5 upload and closed the window itself (AB-043: one announcement, one upload)', !Number(((await P(NEW_ABI, owner).functions.get_upgrade()).result || {}).announced_at || 0));
  // owner panel: Cancel upgrade (still pressed after every upload: harmless when the window is already closed)
  await send(owner, [[P(NEW_ABI, owner).functions.cancel_upgrade, {}]]);
  check('cancel closes the window', !Number((await upgradeInfo()).announced_at || 0));
  const poolAfter = (await P(NEW_ABI, owner).functions.get_pool({ token_a: A, token_b: B })).result;
  check('pool reserves and shares unchanged by the upgrade', poolAfter.reserve_a === poolBefore.reserve_a && poolAfter.reserve_b === poolBefore.reserve_b && poolAfter.total_shares === poolBefore.total_shares);
  // shares a provider got under v4 are untouched by the upgrade, still move to another wallet, and that wallet withdraws them
  const sharesOf = async who => BigInt((await P(NEW_ABI, owner).functions.get_shares({ token_a: A, token_b: B, account: who })).result?.value || 0);
  const ownerShares = await sharesOf(owner.address), part = ownerShares / 10n;
  check('the owner\'s v4 shares are still there after the upgrade', ownerShares === sharesOf0 && ownerShares > 0n, String(ownerShares));
  await send(owner, [[P(NEW_ABI, owner).functions.transfer_shares, { from: owner.address, to: trader.address, token_a: A, token_b: B, shares: part.toString() }]]);
  check('transfer_shares moves v4-era shares to another wallet', (await sharesOf(owner.address)) === ownerShares - part && (await sharesOf(trader.address)) === part);
  let stolen = false; try { await send(trader, [[P(NEW_ABI, trader).functions.transfer_shares, { from: owner.address, to: trader.address, token_a: A, token_b: B, shares: '1' }]]); stolen = true; } catch (e) {}
  check('another wallet can not move someone else\'s shares on the real chain', !stolen && (await sharesOf(owner.address)) === ownerShares - part);
  const bA = BigInt((await tok(A, trader).functions.balance_of({ owner: trader.address })).result?.value || 0);
  await send(trader, [[P(NEW_ABI, trader).functions.remove_liquidity, { from: trader.address, token_a: A, token_b: B, shares: part.toString(), min_a: '1', min_b: '1' }]]);
  check('the new wallet withdraws the moved shares', (await sharesOf(trader.address)) === 0n && BigInt((await tok(A, trader).functions.balance_of({ owner: trader.address })).result?.value || 0) > bA);
  r = await deployJs('verify', contract, D.rpc);
  // this local node cannot show flags (mainnet nodes can); lockout-test below proves them by behaviour here
  check('verify runs and shows all three flags on (or says this node cannot show them)', r.code === 0 && (/cannot show code fingerprints or flags/.test(r.out) || (/authorizes_call_contract +true/.test(r.out) && /authorizes_upload_contract +true/.test(r.out) && /authorizes_transaction_application true/.test(r.out))), r.out);
  r = await deployJs('lockout-test', contract, D.rpc);
  // this local node cannot show the flags, so the first check says NOT CHECKED here (on mainnet nodes it is a PASS)
  const passes = (r.out.match(/PASS/g) || []).length;
  check('lockout-test: the contract key can neither move pool funds nor make the pool pay mana', (r.code === 0 && passes === 2) || (r.code === 2 && passes === 1 && /NOT CHECKED/.test(r.out) && /PASS +the contract key can NOT make the pool pay mana/.test(r.out)), r.out.slice(-300));
  r = await deployJs('reupload', contract, D.rpc, '--yes');
  check('reupload with no announcement sends nothing', r.code !== 0 && /No upgrade is announced/.test(r.out));
  r = await deployJs('status', contract, D.rpc);
  check('status after the upgrade: not paused, delay OFF, no announcement open', r.code === 0 && /Paused: no/.test(r.out) && /upgrade delay[^:\n]*: OFF/.test(r.out) && /Upgrade announcement: none open/.test(r.out) , r.out.slice(0, 900));
  check('AB-145: status after the upgrade reads back every v5 switch: no guardian, no Share lock, limits off, no paused token', /Guardian \(pause only\): none/.test(r.out) && /Share lock contract: none/.test(r.out) && /Safety limits: off/.test(r.out) && /Paused tokens: none/.test(r.out), r.out.slice(0, 1200));
  check('AB-212: status after the upgrade shows nothing waiting, and the fee settings v4 had', /Pending owner: none/.test(r.out) && /Waiting fee settings: none/.test(r.out) && /Waiting Share lock: none/.test(r.out) && r.out.includes(`Fee settings: fee wallet ${feeWallet}, collector ${trader.address}`), r.out.slice(0, 1200));
  check('status shows the pool fees and a checked exact-output quote', /fee 1\.00%  owner cut 10% of the fee/.test(r.out) && /exact-output quote: .*\(checked/.test(r.out) && !/send Claude/.test(r.out), r.out.slice(-900));
  // the collector named under v4 still claims on v5, and the fees still go only to the fee wallet
  await send(owner, [[tok(A, owner).functions.approve, { owner: owner.address, spender: contract, value: E8.toString() }], [P(NEW_ABI, owner).functions.swap, { from: owner.address, token_in: A, token_out: B, amount_in: E8.toString(), min_out: '1' }]]);
  const feeBal = async who => BigInt((await tok(A, trader).functions.balance_of({ owner: who })).result?.value || 0), t0 = await feeBal(trader.address);
  await send(trader, [[P(NEW_ABI, trader).functions.claim_owner_fees, { token_a: A, token_b: B, to: trader.address }]]);
  check('the collector set under v4 claims on v5, paid to the fee wallet, never to itself', (await feeBal(feeWallet)) > 0n && (await feeBal(trader.address)) === t0);
  // a new fee wallet waits: the old settings stay in use, status names what waits, and naming the old ones drops it
  await send(owner, [[P(NEW_ABI, owner).functions.set_fee_settings, { fee_to: trader.address, collector: trader.address }]]);
  let early = false; try { await send(owner, [[P(NEW_ABI, owner).functions.accept_fee_settings, {}]]); early = true; } catch (e) {}
  r = await deployJs('status', contract, D.rpc);
  check('a new fee wallet waits 24 hours; status shows it next to the one in use', !early && r.out.includes(`Waiting fee settings: fee wallet ${trader.address}`) && r.out.includes(`Fee settings: fee wallet ${feeWallet}`) && /send Claude/.test(r.out), r.out.slice(0, 1200));
  await send(owner, [[P(NEW_ABI, owner).functions.set_fee_settings, { fee_to: feeWallet, collector: trader.address }]]);
  r = await deployJs('status', contract, D.rpc);
  check('naming the settings in use drops the waiting ones', /Waiting fee settings: none/.test(r.out) && r.out.includes(`Fee settings: fee wallet ${feeWallet}`), r.out.slice(0, 1200));
  // off is instant: the collector that could claim a moment ago is refused, with fees waiting
  await send(owner, [[P(NEW_ABI, owner).functions.set_fee_settings, {}], [tok(A, owner).functions.approve, { owner: owner.address, spender: contract, value: E8.toString() }], [P(NEW_ABI, owner).functions.swap, { from: owner.address, token_in: A, token_out: B, amount_in: E8.toString(), min_out: '1' }]]);
  const f0 = await feeBal(feeWallet); let after = false; try { await send(trader, [[P(NEW_ABI, trader).functions.claim_owner_fees, { token_a: A, token_b: B, to: trader.address }]]); after = true; } catch (e) {}
  check('switching the fee settings off stops the old collector at once', !after && (await feeBal(feeWallet)) === f0);
  // owner panel: Announce upgrade (delay off: the 24-hour window opens at once)
  // AB-123: v5 announcements name the code to upload (here the same build again: deploy.js reupload)
  await send(owner, [[P(NEW_ABI, owner).functions.announce_upgrade, { code_sha256: require('crypto').createHash('sha256').update(fs.readFileSync(path.join(POOL_DIR, 'build', 'release', 'pool.wasm'))).digest('base64url'), authorizes_call_contract: true, authorizes_transaction_application: true, authorizes_upload_contract: true }]]);
  r = await deployJs('status', contract, D.rpc);
  check('status shows the open announcement and says to cancel it', r.code === 0 && /Upgrade announcement: OPEN since/.test(r.out) && /Cancel upgrade/.test(r.out) && /Announced code: [0-9a-f]{64} +MATCHES BUILD/.test(r.out), r.out.slice(0, 600));
  const reFile = path.join(tmp, 'reupload-tx.json');
  r = await deployJs('reupload', contract, D.rpc, '--yes');
  check('reupload inside the window prepares the file', r.code === 0 && /Prepared \(NOT sent\)/.test(r.out) && fs.existsSync(reFile), r.out.slice(-300));
  // the owner wallet sends something else first: the prepared file goes stale and the chain refuses it (nothing happens)
  await send(owner, [[tok(D.koin, owner).functions.transfer, { from: owner.address, to: trader.address, value: '1' }]]);
  let sent = null; try { sent = await ownerSends(provider, owner, reFile); } catch (e) { sent = { err: String(e.message || e) }; }
  check('a stale prepared file is refused by the chain', !!(sent && (sent.err || sent.reverted)), sent && (sent.err || 'accepted'));
  r = await deployJs('reupload', contract, D.rpc, '--yes');
  sent = null; try { sent = await ownerSends(provider, owner, reFile); } catch (e) { sent = { err: String(e.message || e) }; }
  check('prepared again, the owner wallet sends the re-upload and it goes through the new gate', r.code === 0 && sent && !sent.err && !sent.reverted, sent && (sent.err || sent.receipt));
  r = await deployJs('confirm', 'reupload-tx.json', D.rpc);
  check('confirm: the re-upload went through', ((r.code === 0 && /\nCONFIRMED/.test(r.out)) || (r.code === 2 && /only the transaction flag was proven/.test(r.out) && /ok +the contract runs this build/.test(r.out) && /ok +owner is/.test(r.out) && /ok +in a block, not reverted/.test(r.out))), r.out.slice(-400));
  check('the re-upload under the new code used the announcement up (AB-043: one announcement, one upload)', !Number(((await P(NEW_ABI, owner).functions.get_upgrade()).result || {}).announced_at || 0));
  // owner panel: Cancel upgrade (still pressed after every upload: harmless when the window is already closed)
  await send(owner, [[P(NEW_ABI, owner).functions.cancel_upgrade, {}]]);
  check('cancel closes the window', !Number(((await P(NEW_ABI, owner).functions.get_upgrade()).result || {}).announced_at || 0));
  r = await deployJs('reupload', contract, D.rpc, '--yes');
  check('after cancel, reupload sends nothing', r.code !== 0 && /No upgrade is announced/.test(r.out));
  check('the delay switch is still OFF', !((await P(NEW_ABI, owner).functions.get_upgrade_delay()).result || {}).value);
  // the pool still trades after all of it
  const x = BigInt((await tok(B, trader).functions.balance_of({ owner: trader.address })).result?.value || 0);
  await send(trader, [
    [tok(A, trader).functions.approve, { owner: trader.address, spender: contract, value: (E8 / 10n).toString() }],
    [P(NEW_ABI, trader).functions.swap, { from: trader.address, token_in: A, token_out: B, amount_in: (E8 / 10n).toString(), min_out: '1' }]]);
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
  const NEW_WASM = fs.readFileSync(path.join(POOL_DIR, 'build', 'release', 'pool.wasm'));
  const b3 = new Contract({ id: bad.address, abi: NEW_ABI, provider, signer: bad, bytecode: NEW_WASM });
  const upB = async on => (await b3.deploy({ abi: JSON.stringify(NEW_ABI), authorizesCallContract: on, authorizesTransactionApplication: false, authorizesUploadContract: on, rcLimit: await rcOf(bad.address) })).transaction.wait('byBlock', 60000);
  await upB(false);
  await send(bad, [[b3.functions.initialize, { owner: owner.address }]], '100000000');
  await upB(true);
  r = await deployJsWith(BADKEY, 'lockout-test', bad.address, D.rpc);
  check('lockout-test FAILS on a contract whose flags are not all on (no false PASS)', r.code === 1 && /FAIL /.test(r.out) && !/PASS/.test(r.out), r.out.slice(-300));
  fs.rmSync(tmp, { recursive: true, force: true });
  console.log(`\nmainnet runbook rehearsal: ${failures ? failures + ' FAILED' : 'all steps passed'}`);
  if (!process.env.KEEP_NODE) { try { new LocalKoinos().stopNode(); } catch (e) {} }
  process.exit(failures ? 1 : 0);
})().catch(e => { console.error('runbook rehearsal FAILED:', e.message || e); process.exit(1); });
