// Set up the Baskets contract (contracts/baskets). Run on your PC, in this folder:
//   node deploy.js keygen                                  -> makes baskets-contract.key (keep it on your USB afterwards)
//   node deploy.js deploy <ownerAddress> <feeTo> <rpc>     -> prepares ONE transaction (NOT sent): upload this build with
//                                                             the call and upload permission flags on, then
//                                                             initialize(owner, vUSDT, feeTo, 10 vUSDT a week, 50 at
//                                                             once, 1 vUSDT request fee). Paid by the owner wallet,
//                                                             signed by the contract key, into baskets-deploy-tx.json.
//   node deploy.js send <signed file> <rpc>                -> after the Owner page saved baskets-deploy-tx-signed.json
//                                                             (Kondor re-made the header while signing): checks it is
//                                                             still exactly that transaction, adds the contract key's
//                                                             signature and sends it to that node.
//   node deploy.js confirm <file> <rpc>                    -> READ-ONLY: is the code live with its flags, and are the
//                                                             settings what the file asked for?
//   node deploy.js verify <contractAddress> [rpc]          -> READ-ONLY: the chain's code fingerprint and flags.
//   node deploy.js status <contractAddress> [rpc]          -> READ-ONLY: fingerprint, flags, owner and the upgrade window.
//   node deploy.js upgrade <contractAddress> <rpc> --yes   -> (audit round 3) prepares ONE transaction (NOT sent): upload
//                                                             this build over the live contract with all three permission
//                                                             flags on (AB-062). Paid by the owner wallet (the contract
//                                                             refuses any other payer, AB-043), signed by the contract
//                                                             key, into baskets-upgrade-tx.json. Needs an open owner
//                                                             announcement; the upload itself closes the window.
//   node deploy.js send / confirm also take baskets-upgrade files.
// The key file is baskets-contract.key next to this script, or the path in BASKETS_KEY.
// The owner wallet pays the mana (Carl's choice, 3 Dec 2026): this script never sends an upload by itself, and the
// contract's own address never pays (KOIN sent to it could never leave again).
// Why one transaction: initialize only works in a transaction signed by the contract key (see Baskets.ts), and doing
// both in one transaction means nobody can initialize it in between, and a failure leaves nothing half set up.
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { Provider, Signer, Contract, Transaction, utils } = require('koilib');

const KEY = process.env.BASKETS_KEY || path.join(__dirname, 'baskets-contract.key');
const TX_DIR = process.env.TX_DIR || __dirname;
const WASM = path.join(__dirname, 'build', 'release', 'baskets.wasm');
const ABI = require('./build/baskets-abi.json');
const E8 = 100000000;
// mainnet vUSDT (8 decimals); a local test chain passes its own token in PAY_TOKEN
const PAY_TOKEN = process.env.PAY_TOKEN || '12VoHz41a4HtfiyhTWbg9RXqGMRbYk6pXh';
// Carl's settings (3 Dec 2026): 10 vUSDT a week, up to 50 sponsored Baskets at once, 1 vUSDT request fee (never refunded)
const SETTINGS = { price_per_week: String(10 * E8), max_active: 50, request_fee: String(1 * E8) };
// a set-up and an upgrade switch all three on, like the pool and every other contract here (AB-062): authorize() then
// refuses transaction_application, so the contract's own address can never pay for a transaction, even with its key
const FLAGS = { authorizesCallContract: true, authorizesTransactionApplication: true, authorizesUploadContract: true };
const UPGRADE_FLAGS = { authorizesCallContract: true, authorizesTransactionApplication: true, authorizesUploadContract: true };
// AB-091: the only code an upgrade may replace: Baskets v2, live on mainnet since 2026-12-06 (built at commit f41c843,
// copy in integration/fixtures/baskets-v2.wasm, which the local-chain rehearsal upgrades from). Any other live code
// (an unexpected upload, a wrong address, a node that can't show fingerprints) stops prepare and send.
const UPGRADE_FROM_SHA256 = '8931872a83f63bb9f8cef0e4562adbce85bc35357a1d733b861b5b6945edeb6a';
const fromCheck = live => (live === UPGRADE_FROM_SHA256 ? null : live
  ? `The live code (${live.slice(0, 16)}...) is not Baskets v2 (${UPGRADE_FROM_SHA256.slice(0, 16)}...), the only code this upgrade was rehearsed from. Send Claude this output.`
  : 'This node does not show the live code fingerprint, so the code being replaced can not be checked. Use https://api.koinos.io.');

const isAddr = a => /^1[1-9A-HJ-NP-Za-km-z]{25,34}$/.test(a || '');
const sha256 = b => crypto.createHash('sha256').update(b).digest('hex');
// AB-221: a build that is not cleared for upload (js/prepared-upload.js NOT_CLEARED) is refused on the main network. The
// rehearsals on a local chain go on; an unreadable network id counts as the main network.
const MAINNET = 'EiBZK_GGVP0H_fXVAM3j6EAuz3-B-l3ejxRSewi7qIBfSA==';
const isTestNet = id => /^[A-Za-z0-9_=-]{44,52}$/.test(String(id || '')) && String(id).replace(/=+$/, '') !== MAINNET.replace(/=+$/, '');
async function mustBeCleared(provider, sha) {
  if (require('../../js/prepared-upload.js').mayUpload(sha)) return;
  let id = ''; try { id = await retry(() => provider.getChainId(), 'the network id'); } catch (e) {}
  if (!isTestNet(id)) throw new Error(`This Baskets build (${sha.slice(0, 16)}...) is not cleared for upload. Nothing was prepared or sent.`);
}
async function retry(fn, what = 'a read') {
  for (let i = 1; ; i++) { try { return await fn(); } catch (e) { if (i >= 4) throw new Error(`The node kept failing on ${what} (${String(e.message || e).slice(0, 80)}). Nothing was sent. Try again in a minute.`); await new Promise(r => setTimeout(r, 1500 * i)); } }
}
const loadKey = (provider, contract) => {
  if (!fs.existsSync(KEY)) throw new Error(`No key file at ${KEY}. Plug in the USB stick and set BASKETS_KEY to the key file's path. Nothing was sent.`);
  const signer = Signer.fromWif(fs.readFileSync(KEY, 'utf8').trim());
  signer.provider = provider;
  if (contract && signer.address !== contract) throw new Error(`The key in ${KEY} is for ${signer.address}, not ${contract}. Nothing was sent.`);
  return signer;
};
async function uploadCost(provider, bytes) {
  try {
    const r = (await provider.call('chain.get_resource_limits', {})).resource_limit_data;
    return bytes * (Number(r.disk_storage_cost) + Number(r.network_bandwidth_cost)) + 10000000 * Number(r.compute_bandwidth_cost); // RUN 5: a gated upload reads the whole transaction and hashes the code in authorize (measured 5.4M compute on the local chain); 10M leaves room
  } catch (e) { return null; }
}
async function getMeta(provider, id) {
  try { const r = await provider.invokeGetContractMetadata(id); if (r && r.value) return r.value; } catch (e) {}
  try { return (await provider.call('contract_meta_store.get_contract_meta', { contract_id: id })).meta || {}; } catch (e) {}
  return (await provider.call('chain.get_contract_meta', { contract_id: id })).meta || {};
}
const hashHex = h => (!h ? '' : /^0x/i.test(String(h)) ? String(h).slice(2) : Buffer.from(String(h), 'base64').toString('hex')).toLowerCase().replace(/^1220/, '');

// code at <id>: by its fingerprint, or (a node that can't show fingerprints) by whether the address answers at all
async function hasCode(provider, id, v) {
  if (v && v.live) return true;
  try { await new Contract({ id, abi: ABI, provider }).functions.get_settings(); return true; } catch (e) { return false; }
}
// the exact operations of the set-up transaction, built here from this build and the given addresses
async function setupOps(provider, signer, owner, feeTo) {
  const bytecode = fs.readFileSync(WASM);
  const c = new Contract({ id: signer.address, abi: ABI, provider, signer, bytecode });
  const init = { owner, pay_token: PAY_TOKEN, fee_to: feeTo, ...SETTINGS };
  return [
    (await c.deploy({ abi: JSON.stringify(ABI), ...FLAGS, onlyOperation: true })).operation,
    (await c.functions.initialize(init, { onlyOperation: true })).operation,
  ];
}

async function verify(contract, rpc) {
  if (!isAddr(contract)) throw new Error('Give the contract address: node deploy.js verify <contractAddress> [rpc]');
  const provider = new Provider([rpc]);
  let m = {}; try { m = await getMeta(provider, contract); } catch (e) { console.log('note: this node cannot show code fingerprints or flags'); }
  const local = sha256(fs.readFileSync(WASM)), live = hashHex(m.hash);
  console.log(`Contract            ${contract}  (${rpc})`);
  console.log(`Live code sha256    ${live || '(none)'}`);
  console.log(`Local build sha256  ${local}${live === local ? '  <- MATCHES' : ''}`);
  console.log(`authorizes_call_contract           ${!!m.authorizes_call_contract}`);
  console.log(`authorizes_upload_contract         ${!!m.authorizes_upload_contract}`);
  console.log(`authorizes_transaction_application ${!!m.authorizes_transaction_application}`);
  return { live, local, meta: m };
}

async function deploy(owner, feeTo, rpc) {
  if (!isAddr(owner) || !isAddr(feeTo)) throw new Error('Give the owner wallet and the wallet that receives sponsor payments: node deploy.js deploy <ownerAddress> <feeTo> <rpc>');
  if (!rpc || !/^https?:\/\//.test(rpc)) throw new Error('Give the node explicitly: node deploy.js deploy <owner> <feeTo> https://api.koinos.io');
  const provider = new Provider([rpc]);
  const signer = loadKey(provider);
  if (owner === signer.address || feeTo === signer.address) throw new Error('The owner and the fee wallet must be wallets, never the contract itself. Nothing was prepared.');
  const bytecode = fs.readFileSync(WASM), wasm = sha256(bytecode);
  await mustBeCleared(provider, wasm);
  console.log(`Baskets contract  ${signer.address}\nCode fingerprint  ${wasm}\nOwner (pays)      ${owner}\nPayments go to    ${feeTo}\nPay token         ${PAY_TOKEN}`);
  // only onto an empty address
  const v = await verify(signer.address, rpc);
  if (await hasCode(provider, signer.address, v)) throw new Error('There is already code at this address. deploy is only for a brand-new contract. Nothing was prepared.');
  const rc = Number(await retry(() => provider.getAccountRc(owner), 'the owner\'s mana')), need = await uploadCost(provider, bytecode.length);
  console.log(`Owner wallet mana ${(rc / E8).toFixed(2)} KOIN${need ? `   this needs about ${(need / E8).toFixed(2)}` : ''}`);
  if (need && rc < need * 1.25) throw new Error(`Not enough mana on the owner wallet (has ${(rc / E8).toFixed(2)}, needs about ${(need * 1.25 / E8).toFixed(2)} with a margin). Nothing was prepared.`);
  const rcLimit = String(Math.floor(need ? Math.min(rc * 0.95, need * 1.5) : rc * 0.95));
  const tx = new Transaction({ provider, signer, options: { payer: owner, rcLimit } });
  for (const op of await setupOps(provider, signer, owner, feeTo)) await tx.pushOperation(op);
  await tx.prepare();
  const t = tx.transaction;
  if (t.header.payer !== owner) throw new Error('The prepared transaction is not paid by the owner wallet. Nothing was prepared.');
  await signer.signTransaction(t);
  const file = path.join(TX_DIR, 'baskets-deploy-tx.json');
  fs.writeFileSync(file, JSON.stringify({ what: 'baskets-deploy', contract: signer.address, owner, fee_to: feeTo, pay_token: PAY_TOKEN, ...SETTINGS, rpc, wasm_sha256: wasm, created: new Date().toISOString(), transaction: t }));
  console.log(`\nPrepared (NOT sent): ${file}
  transaction id    ${t.id}
It is signed by the contract key only. Next:
  1. Open owner.html on afewpools.com with the owner wallet in Kondor.
  2. Press "Send prepared Baskets setup", choose ${path.basename(file)}, check the fingerprint, approve in Kondor.
  3. Then:  node deploy.js confirm ${path.basename(file)} ${rpc}
     (If the page saved baskets-deploy-tx-signed.json in your Downloads instead of sending, run
      node deploy.js send <that file> ${rpc}   and then confirm on that file.)
If the owner wallet sends any other transaction first, this file goes stale: just run this command again.`);
  return file;
}

// Kondor re-made the header while signing (new id): check the file is still exactly our set-up transaction, keep only
// the owner's signature, add the contract key's on the final id, send it.
async function sendSigned(file, rpc) {
  if (!file || !rpc || !/^https?:\/\//.test(rpc)) throw new Error('Give the signed file and the node: node deploy.js send <signed file> https://api.koinos.io');
  const p = fs.existsSync(file) ? file : path.join(TX_DIR, file);
  if (!fs.existsSync(p)) throw new Error(`No file ${file} here. Nothing was sent.`);
  let f = null; try { f = JSON.parse(fs.readFileSync(p, 'utf8')); } catch (e) {}
  const t = f && f.transaction, no = m => { throw new Error(m + ' Nothing was sent.'); };
  const isUp = !!(f && f.what === 'baskets-upgrade');
  if (!t || !t.header || !Array.isArray(t.operations) || !t.id || !(isUp || f.what === 'baskets-deploy')) no(`${file} is not a signed Baskets set-up or upgrade file.`);
  if (!isAddr(f.contract) || !isAddr(f.owner) || (!isUp && !isAddr(f.fee_to)) || f.owner === f.contract) no('The file does not name the contract, a separate owner and the fee wallet.');
  if (!isUp && (f.pay_token !== PAY_TOKEN || f.price_per_week !== SETTINGS.price_per_week || f.max_active !== SETTINGS.max_active || f.request_fee !== SETTINGS.request_fee)) no('The file\'s settings are not the ones this script uses.');
  const provider = new Provider([rpc]);
  const signer = loadKey(provider, f.contract);
  const h = t.header, local = sha256(fs.readFileSync(WASM));
  await mustBeCleared(provider, local);
  if (f.wasm_sha256 !== local) no('The file names other code than this build.');
  if (h.payer !== f.owner || (h.payee && h.payee !== f.owner)) no('The file is not paid by the owner wallet.');
  const ops = JSON.parse(JSON.stringify(isUp ? await upgradeOps(provider, signer) : await setupOps(provider, signer, f.owner, f.fee_to)));
  if (JSON.stringify(t.operations) !== JSON.stringify(ops)) no(isUp ? 'The file\'s operation is not exactly the upload of this build with all three flags on.' : 'The file\'s operations are not exactly the upload of this build plus initialize with these settings.');
  if (isUp) {
    const { st, up } = await readState(provider, f.contract);
    if (st.owner !== f.owner) no('The contract\'s owner is not the wallet that pays this file.');
    { const why = announceProblem(up, local, Date.now()); if (why) no(why); }
    let m = {}; try { m = await getMeta(provider, f.contract); } catch (e) {}
    const bad = fromCheck(hashHex(m.hash)); if (bad) no(bad);
  }
  if (h.chain_id !== await retry(() => provider.getChainId(), 'the network id')) no('The file is for another network than this node.');
  if (h.nonce !== await retry(() => provider.getNextNonce(f.owner), 'the owner\'s transaction count')) no('The file is out of date (the owner wallet sent something since). Prepare it again.');
  const rc = Number(h.rc_limit || 0), have = Number(await retry(() => provider.getAccountRc(f.owner), 'the owner\'s mana'));
  if (!(rc > 0) || rc > have) no(`The mana limit (${(rc / E8).toFixed(2)} KOIN) is not within the owner wallet's mana (${(have / E8).toFixed(2)} KOIN).`);
  const need = await uploadCost(provider, fs.statSync(WASM).size);
  if (need && rc < need / 2) no(`The mana limit Kondor set (${(rc / E8).toFixed(2)} KOIN) is too low for this upload.`);
  if (!isUp && await hasCode(provider, f.contract, await verify(f.contract, rpc))) no('There is already code at this address.');
  const rebuilt = await Transaction.prepareTransaction({ header: { chain_id: h.chain_id, rc_limit: h.rc_limit, nonce: h.nonce, payer: h.payer, ...(h.payee ? { payee: h.payee } : {}) }, operations: ops });
  if (rebuilt.id !== t.id) no('The transaction id does not match its contents.');
  const ownerSigs = [];
  for (const s of Array.isArray(t.signatures) ? t.signatures : []) {
    let a = ''; try { [a] = await Signer.recoverAddresses({ ...rebuilt, signatures: [s] }); } catch (e) {}
    if (a === f.owner && !ownerSigs.includes(s)) ownerSigs.push(s);
  }
  if (!ownerSigs.length) no('The file has no valid signature from the owner wallet. Sign it again on the Owner page.');
  const tx = { ...rebuilt, signatures: [ownerSigs[0]] };
  await signer.signTransaction(tx);
  console.log(`Sending (checked): Baskets ${isUp ? 'upgrade' : 'set-up'} of ${f.contract}, paid by ${f.owner}, mana limit ${(rc / E8).toFixed(2)} KOIN, id ${tx.id}`);
  const { transaction, receipt } = await provider.sendTransaction(tx, true);
  fs.writeFileSync(p, JSON.stringify({ ...f, sent: new Date().toISOString(), transaction: tx }));
  try { await transaction.wait('byBlock', 120000); } catch (e) { console.log('note: no block seen yet; confirm will tell'); }
  if (receipt && receipt.reverted) { console.log('FAIL  the chain refused it (reverted). Send Claude this output.'); process.exitCode = 1; return; }
  console.log(`\nSent. Now run:  node deploy.js confirm "${p}" ${rpc}`);
}

// the one operation of an upgrade: this build uploaded over the live contract with all three flags on
async function upgradeOps(provider, signer) {
  const c = new Contract({ id: signer.address, abi: ABI, provider, signer, bytecode: fs.readFileSync(WASM) });
  return [(await c.deploy({ abi: JSON.stringify(ABI), ...UPGRADE_FLAGS, onlyOperation: true })).operation];
}
// RUN 5 (AB-116/AB-123): from Baskets v3 an announcement names the code (code_sha256, base64url) and opens the upload
// only from allowed_from (24 hours later). The running v2 names no code and has no allowed_from (open at once).
// Returns why this build can't be uploaded now, or '' when it can.
function announceProblem(up, wasm, now) {
  if (!Number(up.announced_at || 0)) return 'No upgrade is announced. On the Owner page, press "Announce Baskets upgrade" first.';
  if (now > Number(up.allowed_until)) return `The upload window closed at ${new Date(Number(up.allowed_until)).toLocaleString()}. Announce again.`;
  if (up.allowed_from && now < Number(up.allowed_from)) return `The upload window opens at ${new Date(Number(up.allowed_from)).toLocaleString()} (24 hours after the announcement). Try again then.`;
  if (up.allowed_from && !up.code_sha256) return 'The announcement names no code (left from before v3): the chain would refuse any upload. Cancel the upgrade and announce this build.';
  if (up.code_sha256) {
    const named = Buffer.from(String(up.code_sha256), 'base64url').toString('hex');
    if (named !== wasm) return `The announcement names code ${named.slice(0, 16)}..., not this build (${wasm.slice(0, 16)}...). The chain would refuse the upload. Cancel the upgrade and announce this build.`;
  }
  return '';
}
async function readState(provider, contract) {
  const c = new Contract({ id: contract, abi: ABI, provider });
  const st = (await retry(() => c.functions.get_settings(), 'the settings')).result || {};
  const up = (await retry(() => c.functions.get_upgrade(), 'the upgrade window')).result || {};
  return { st, up };
}

async function upgrade(contract, rpc) {
  if (!isAddr(contract)) throw new Error('Give the Baskets contract address: node deploy.js upgrade <contractAddress> <rpc> --yes');
  if (!process.argv.includes('--yes')) throw new Error(`Add --yes to confirm: node deploy.js upgrade ${contract} <rpc> --yes`);
  if (!rpc || !/^https?:\/\//.test(rpc)) throw new Error('Give the node explicitly: node deploy.js upgrade <contract> https://api.koinos.io --yes');
  const provider = new Provider([rpc]);
  const signer = loadKey(provider, contract);
  const bytecode = fs.readFileSync(WASM), wasm = sha256(bytecode);
  await mustBeCleared(provider, wasm);
  const v = await verify(contract, rpc);
  if (!(await hasCode(provider, contract, v))) throw new Error('There is no Baskets contract at this address. Nothing was prepared.');
  if (v.live && v.live === wasm) { console.log('That contract already runs this build. Nothing to do.'); return null; }
  { const bad = fromCheck(v.live); if (bad) throw new Error(bad + ' Nothing was prepared.'); }
  const { st, up } = await readState(provider, contract);
  const owner = st.owner, now = Date.now();
  if (!isAddr(owner)) throw new Error('Could not read the contract\'s owner. Nothing was prepared.');
  { const why = announceProblem(up, wasm, now); if (why) throw new Error(why + ' Nothing was prepared.'); }
  const rc = Number(await retry(() => provider.getAccountRc(owner), 'the owner\'s mana')), need = await uploadCost(provider, bytecode.length);
  console.log(`Baskets contract  ${contract}\nNew code          ${wasm}\nOwner (pays)      ${owner}\nOwner mana        ${(rc / E8).toFixed(2)} KOIN${need ? `   this needs about ${(need / E8).toFixed(2)}` : ''}`);
  if (need && rc < need * 1.25) throw new Error(`Not enough mana on the owner wallet (has ${(rc / E8).toFixed(2)}, needs about ${(need * 1.25 / E8).toFixed(2)} with a margin). Nothing was prepared.`);
  const rcLimit = String(Math.floor(need ? Math.min(rc * 0.95, need * 1.5) : rc * 0.95));
  const tx = new Transaction({ provider, signer, options: { payer: owner, rcLimit } });
  for (const op of await upgradeOps(provider, signer)) await tx.pushOperation(op);
  await tx.prepare();
  const t = tx.transaction;
  if (t.header.payer !== owner) throw new Error('The prepared transaction is not paid by the owner wallet. Nothing was prepared.');
  await signer.signTransaction(t);
  const file = path.join(TX_DIR, 'baskets-upgrade-tx.json');
  fs.writeFileSync(file, JSON.stringify({ what: 'baskets-upgrade', contract, owner, rpc, wasm_sha256: wasm, window_until: String(up.allowed_until), created: new Date().toISOString(), transaction: t }));
  console.log(`\nPrepared (NOT sent): ${file}
  transaction id    ${t.id}
Send it before the upload window closes (${new Date(Number(up.allowed_until)).toLocaleString()}):
  1. Open owner.html on afewpools.com with the owner wallet in Kondor.
  2. Press "Send prepared Baskets upgrade", choose ${path.basename(file)}, check the fingerprint ${wasm.slice(0, 16)}..., approve in Kondor.
  3. Then:  node deploy.js confirm ${path.basename(file)} ${rpc}
     (If the page saved baskets-upgrade-tx-signed.json in your Downloads instead of sending, run
      node deploy.js send <that file> ${rpc}   and then confirm on that file.)
  4. On the Owner page press "Cancel Baskets upgrade" (the upload already closes the window; this makes sure).`);
  return file;
}

// READ-ONLY: what runs at the address and whether an upgrade window is open
async function status(contract, rpc) {
  if (!isAddr(contract)) throw new Error('Give the contract address: node deploy.js status <contractAddress> [rpc]');
  const provider = new Provider([rpc]);
  const v = await verify(contract, rpc);
  const { st, up } = await readState(provider, contract);
  const open = Number(up.announced_at || 0) > 0 && Date.now() <= Number(up.allowed_until || 0);
  console.log(`Owner               ${st.owner || '(none)'}${st.pending_owner ? `   (offered to ${st.pending_owner})` : ''}`);
  console.log(`Payments go to      ${st.fee_to || '(none)'}`);
  const from = Number(up.allowed_from || up.announced_at || 0); // RUN 5: v3 opens the upload 24 hours after announcing
  console.log(`Upgrade window      ${!open ? 'closed' : Date.now() < from ? `ANNOUNCED, opens ${new Date(from).toLocaleString()} until ${new Date(Number(up.allowed_until)).toLocaleString()}  <- press "Cancel Baskets upgrade" if you did not do this` : `OPEN until ${new Date(Number(up.allowed_until)).toLocaleString()}  <- press "Cancel Baskets upgrade" unless you are uploading now`}`);
  return { ...v, settings: st, upgrade: up, open };
}

// READ-ONLY: the code is this build with the call and upload flags on, and the settings are the file's
async function confirm(file, rpc) {
  if (!file || !rpc) throw new Error('Give the file and the node: node deploy.js confirm baskets-deploy-tx.json https://api.koinos.io');
  const p = fs.existsSync(file) ? file : path.join(TX_DIR, file);
  if (!fs.existsSync(p)) throw new Error(`No file ${file} here.`);
  const f = JSON.parse(fs.readFileSync(p, 'utf8'));
  if (f.what === 'baskets-upgrade' && isAddr(f.contract)) return confirmUpgrade(f, rpc);
  if (f.what !== 'baskets-deploy' || !isAddr(f.contract)) throw new Error(`${file} is not a Baskets set-up file from this script.`);
  const provider = new Provider([rpc]);
  const v = await verify(f.contract, rpc);
  let st = {}; try { st = (await new Contract({ id: f.contract, abi: ABI, provider }).functions.get_settings()).result || {}; } catch (e) {}
  const lines = [
    [v.live ? v.live === f.wasm_sha256 && v.live === v.local : null, 'the contract runs this build'],
    [v.live ? !!(v.meta.authorizes_call_contract && v.meta.authorizes_upload_contract && v.meta.authorizes_transaction_application) : null, 'all three permission flags on'],
    [st.owner === f.owner, `owner is ${st.owner || '(none)'}`],
    [st.fee_to === f.fee_to, `payments go to ${st.fee_to || '(none)'}`],
    [st.pay_token === f.pay_token, `paid in ${st.pay_token || '(none)'}`],
    [st.price_per_week === f.price_per_week && Number(st.max_active) === f.max_active && st.request_fee === f.request_fee, `price ${Number(st.price_per_week || 0) / E8} a week, ${st.max_active || 0} at once, request fee ${Number(st.request_fee || 0) / E8}`],
  ];
  for (const [ok, what] of lines) console.log(`${ok === true ? 'ok  ' : ok === null ? '??  ' : 'FAIL'}  ${what}`);
  if (lines.every(([ok]) => ok === true)) console.log(`\nCONFIRMED  the Baskets contract is live at ${f.contract}. Send Claude this address.`);
  else if (lines.every(([ok]) => ok !== false)) { console.log('\nINCONCLUSIVE  this node cannot show the code. Run confirm again with https://api.koinos.io'); process.exitCode = 2; }
  else { console.log('\nNOT CONFIRMED  see the lines above. Send Claude this output.'); process.exitCode = 1; }
}

// READ-ONLY, after an upgrade: the new build runs with all three flags, the owner is unchanged and the window is closed
async function confirmUpgrade(f, rpc) {
  const s = await status(f.contract, rpc);
  const lines = [
    [s.live ? s.live === f.wasm_sha256 && s.live === s.local : null, 'the contract runs this build'],
    [s.live ? !!(s.meta.authorizes_call_contract && s.meta.authorizes_upload_contract && s.meta.authorizes_transaction_application) : null, 'all three permission flags on'],
    [s.settings.owner === f.owner, `owner is still ${s.settings.owner || '(none)'}`],
    [!s.open, 'the upgrade window is closed'],
  ];
  for (const [ok, what] of lines) console.log(`${ok === true ? 'ok  ' : ok === null ? '??  ' : 'FAIL'}  ${what}`);
  if (lines.every(([ok]) => ok === true)) console.log(`\nCONFIRMED  Baskets at ${f.contract} runs the new code.`);
  else if (lines.every(([ok]) => ok !== false)) { console.log('\nINCONCLUSIVE  this node cannot show the code. Run confirm again with https://api.koinos.io'); process.exitCode = 2; }
  else { console.log('\nNOT CONFIRMED  see the lines above. Send Claude this output.'); process.exitCode = 1; }
}

async function main() {
  const [cmd, a, b, c] = process.argv.slice(2);
  if (cmd === 'keygen') {
    if (fs.existsSync(KEY)) throw new Error(`${KEY} already exists. Not overwriting it.`);
    const wif = utils.bitcoinEncode(crypto.randomBytes(32), 'private', true);
    fs.writeFileSync(KEY, wif, { mode: 0o600 });
    console.log(`Baskets contract address: ${Signer.fromWif(wif).getAddress()}\nKey saved to ${KEY}. Do NOT send KOIN or tokens to that address: the owner wallet pays the mana, and anything sent to the contract can never leave.`);
    return;
  }
  if (cmd === 'deploy') return deploy(a, b, c);
  if (cmd === 'send') return sendSigned(a, b);
  if (cmd === 'confirm') return confirm(a, b);
  if (cmd === 'verify') return verify(a, b || process.env.KOINOS_RPC || 'https://api.koinos.io');
  if (cmd === 'status') return status(a, b || process.env.KOINOS_RPC || 'https://api.koinos.io');
  if (cmd === 'upgrade') return upgrade(a, b);
  console.log('Usage: node deploy.js keygen | deploy <owner> <feeTo> <rpc> | upgrade <contract> <rpc> --yes | send <signed file> <rpc> | confirm <file> <rpc> | verify <contract> [rpc] | status <contract> [rpc]');
}
if (require.main === module) main().catch(e => { console.error(e.message || e); process.exit(1); });
module.exports = { setupOps, upgradeOps, SETTINGS, FLAGS, UPGRADE_FLAGS, UPGRADE_FROM_SHA256, fromCheck, announceProblem };
