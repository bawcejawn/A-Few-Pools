// Set up the liquidity lock contract (contracts/sharelock). Run on your PC, in this folder:
//   node deploy.js keygen                                -> makes sharelock-contract.key (keep it on your USB afterwards)
//   node deploy.js deploy <ownerAddress> <pool> <rpc>    -> prepares ONE transaction (NOT sent): upload this build with all
//                                                           three permission flags on AND initialize (names the pool
//                                                           contract whose shares it holds), paid by the owner wallet,
//                                                           signed by the contract key, into sharelock-deploy-tx.json.
//   node deploy.js send <signed file> <rpc>              -> after the Owner page saved sharelock-deploy-tx-signed.json:
//                                                           checks it is still exactly that upload, adds the contract
//                                                           key's signature and sends it to that node.
//   node deploy.js confirm <file> <rpc>                  -> READ-ONLY: is the code live with its flags on and the pool set?
//   node deploy.js verify <contractAddress> [rpc]        -> READ-ONLY: the chain's code fingerprint and flags.
// The key file is sharelock-contract.key next to this script, or the path in SHARELOCK_KEY.
// The owner wallet only pays the mana: the lock contract has NO owner. With all three flags on, ShareLock.ts authorize()
// refuses every new upload and every transaction, so after this one upload its code can never change, by anyone.
// Nobody (not Carl, not the key) can take locked shares out early, as long as the pool contract's own code is not
// upgraded (that needs the pool owner's public announcement plus the pool key). The key is only needed once, for this upload.
// Why one transaction: initialize only works in a transaction signed by the contract key, and doing both in one
// transaction means nobody can initialize it in between.
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { Provider, Signer, Contract, Transaction, utils } = require('koilib');

const KEY = process.env.SHARELOCK_KEY || path.join(__dirname, 'sharelock-contract.key');
const TX_DIR = process.env.TX_DIR || __dirname;
const WASM = path.join(__dirname, 'build', 'release', 'sharelock.wasm');
const ABI = require('./build/sharelock-abi.json');
const E8 = 100000000;
const POOL_ABI = require('../pool/build/pool-abi.json');
const FLAGS = { authorizesCallContract: true, authorizesTransactionApplication: true, authorizesUploadContract: true };

const isAddr = a => /^1[1-9A-HJ-NP-Za-km-z]{25,34}$/.test(a || '');
const sha256 = b => crypto.createHash('sha256').update(b).digest('hex');
async function retry(fn, what = 'a read') {
  for (let i = 1; ; i++) { try { return await fn(); } catch (e) { if (i >= 4) throw new Error(`The node kept failing on ${what} (${String(e.message || e).slice(0, 80)}). Nothing was sent. Try again in a minute.`); await new Promise(r => setTimeout(r, 1500 * i)); } }
}
const loadKey = (provider, contract) => {
  if (!fs.existsSync(KEY)) throw new Error(`No key file at ${KEY}. Plug in the USB stick and set SHARELOCK_KEY to the key file's path. Nothing was sent.`);
  const signer = Signer.fromWif(fs.readFileSync(KEY, 'utf8').trim());
  signer.provider = provider;
  if (contract && signer.address !== contract) throw new Error(`The key in ${KEY} is for ${signer.address}, not ${contract}. Nothing was sent.`);
  return signer;
};
async function uploadCost(provider, bytes) {
  try {
    const r = (await provider.call('chain.get_resource_limits', {})).resource_limit_data;
    return bytes * (Number(r.disk_storage_cost) + Number(r.network_bandwidth_cost)) + 2000000 * Number(r.compute_bandwidth_cost);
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
// the exact operations of the set-up transaction: the upload of this build with all three flags on, then initialize
async function setupOps(provider, signer, pool) {
  const bytecode = fs.readFileSync(WASM);
  const c = new Contract({ id: signer.address, abi: ABI, provider, signer, bytecode });
  return [
    (await c.deploy({ abi: JSON.stringify(ABI), ...FLAGS, onlyOperation: true })).operation,
    (await c.functions.initialize({ pool }, { onlyOperation: true })).operation,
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

async function deploy(owner, pool, rpc) {
  if (!isAddr(owner)) throw new Error('Give the owner wallet that pays: node deploy.js deploy <ownerAddress> <poolContract> <rpc>');
  if (!isAddr(pool)) throw new Error('Give the pool contract whose shares it holds: node deploy.js deploy <owner> <poolContract> <rpc>');
  if (!rpc || !/^https?:\/\//.test(rpc)) throw new Error('Give the node explicitly: node deploy.js deploy <owner> <pool> https://api.koinos.io');
  const provider = new Provider([rpc]);
  const signer = loadKey(provider);
  if (owner === signer.address) throw new Error('The owner must be a wallet, never the contract itself. Nothing was prepared.');
  if (pool === signer.address || pool === owner) throw new Error('The pool must be the pool contract, not this contract or the owner wallet. Nothing was prepared.');
  let ver = 0; try { ver = Number(((await new Contract({ id: pool, abi: POOL_ABI, provider }).functions.get_version()).result || {}).value || 0); } catch (e) {}
  if (!(ver >= 4)) throw new Error(`${pool} is not the pool contract at version 4 or later (it answered version ${ver || 'nothing'}). Locks need pool v4 (Move shares). Upgrade the pool first. Nothing was prepared.`);
  const bytecode = fs.readFileSync(WASM), wasm = sha256(bytecode);
  console.log(`Lock contract     ${signer.address}\nCode fingerprint  ${wasm}\nPool contract     ${pool}\nOwner (pays)      ${owner}`);
  // only onto an empty address
  const v = await verify(signer.address, rpc);
  if (await hasCode(provider, signer.address, v)) throw new Error('There is already code at this address. deploy is only for a brand-new contract. Nothing was prepared.');
  const rc = Number(await retry(() => provider.getAccountRc(owner), 'the owner\'s mana')), need = await uploadCost(provider, bytecode.length);
  console.log(`Owner wallet mana ${(rc / E8).toFixed(2)} KOIN${need ? `   this needs about ${(need / E8).toFixed(2)}` : ''}`);
  if (need && rc < need * 1.25) throw new Error(`Not enough mana on the owner wallet (has ${(rc / E8).toFixed(2)}, needs about ${(need * 1.25 / E8).toFixed(2)} with a margin). Nothing was prepared.`);
  const rcLimit = String(Math.floor(need ? Math.min(rc * 0.95, need * 1.5) : rc * 0.95));
  const tx = new Transaction({ provider, signer, options: { payer: owner, rcLimit } });
  for (const op of await setupOps(provider, signer, pool)) await tx.pushOperation(op);
  await tx.prepare();
  const t = tx.transaction;
  if (t.header.payer !== owner) throw new Error('The prepared transaction is not paid by the owner wallet. Nothing was prepared.');
  await signer.signTransaction(t);
  const file = path.join(TX_DIR, 'sharelock-deploy-tx.json');
  fs.writeFileSync(file, JSON.stringify({ what: 'sharelock-deploy', contract: signer.address, owner, pool, rpc, wasm_sha256: wasm, created: new Date().toISOString(), transaction: t }));
  console.log(`\nPrepared (NOT sent): ${file}
  transaction id    ${t.id}
It is signed by the contract key only. Next:
  1. Open owner.html on afewpools.com with the owner wallet in Kondor.
  2. Press "Send prepared liquidity lock setup", choose ${path.basename(file)}, check the fingerprint, approve in Kondor.
  3. Then:  node deploy.js confirm ${path.basename(file)} ${rpc}
     (If the page saved sharelock-deploy-tx-signed.json in your Downloads instead of sending, run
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
  if (!t || !t.header || !Array.isArray(t.operations) || !t.id || f.what !== 'sharelock-deploy') no(`${file} is not a signed liquidity lock set-up file.`);
  if (!isAddr(f.contract) || !isAddr(f.owner) || f.owner === f.contract) no('The file does not name the contract and a separate owner.');
  if (!isAddr(f.pool) || f.pool === f.contract || f.pool === f.owner) no('The file does not name the pool contract.');
  const provider = new Provider([rpc]);
  const signer = loadKey(provider, f.contract);
  const h = t.header, local = sha256(fs.readFileSync(WASM));
  if (f.wasm_sha256 !== local) no('The file names other code than this build.');
  if (h.payer !== f.owner || (h.payee && h.payee !== f.owner)) no('The file is not paid by the owner wallet.');
  const ops = JSON.parse(JSON.stringify(await setupOps(provider, signer, f.pool)));
  if (JSON.stringify(t.operations) !== JSON.stringify(ops)) no('The file\'s operations are not exactly the upload of this build with the three flags on plus initialize with this pool.');
  if (h.chain_id !== await retry(() => provider.getChainId(), 'the network id')) no('The file is for another network than this node.');
  if (h.nonce !== await retry(() => provider.getNextNonce(f.owner), 'the owner\'s transaction count')) no('The file is out of date (the owner wallet sent something since). Prepare it again.');
  const rc = Number(h.rc_limit || 0), have = Number(await retry(() => provider.getAccountRc(f.owner), 'the owner\'s mana'));
  if (!(rc > 0) || rc > have) no(`The mana limit (${(rc / E8).toFixed(2)} KOIN) is not within the owner wallet's mana (${(have / E8).toFixed(2)} KOIN).`);
  const need = await uploadCost(provider, fs.statSync(WASM).size);
  if (need && rc < need / 2) no(`The mana limit Kondor set (${(rc / E8).toFixed(2)} KOIN) is too low for this upload.`);
  if (await hasCode(provider, f.contract, await verify(f.contract, rpc))) no('There is already code at this address.');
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
  console.log(`Sending (checked): liquidity lock upload of ${f.contract}, paid by ${f.owner}, mana limit ${(rc / E8).toFixed(2)} KOIN, id ${tx.id}`);
  const { transaction, receipt } = await provider.sendTransaction(tx, true);
  fs.writeFileSync(p, JSON.stringify({ ...f, sent: new Date().toISOString(), transaction: tx }));
  try { await transaction.wait('byBlock', 120000); } catch (e) { console.log('note: no block seen yet; confirm will tell'); }
  if (receipt && receipt.reverted) { console.log('FAIL  the chain refused it (reverted). Send Claude this output.'); process.exitCode = 1; return; }
  console.log(`\nSent. Now run:  node deploy.js confirm "${p}" ${rpc}`);
}

// READ-ONLY: the code is this build with the call and upload flags on, and the settings are the file's
async function confirm(file, rpc) {
  if (!file || !rpc) throw new Error('Give the file and the node: node deploy.js confirm sharelock-deploy-tx.json https://api.koinos.io');
  const p = fs.existsSync(file) ? file : path.join(TX_DIR, file);
  if (!fs.existsSync(p)) throw new Error(`No file ${file} here.`);
  const f = JSON.parse(fs.readFileSync(p, 'utf8'));
  if (f.what !== 'sharelock-deploy' || !isAddr(f.contract)) throw new Error(`${file} is not a liquidity lock set-up file from this script.`);
  const provider = new Provider([rpc]);
  const v = await verify(f.contract, rpc);
  const c = new Contract({ id: f.contract, abi: ABI, provider });
  let reads = false; try { await c.functions.get_locks({ start: 1, limit: 1 }); reads = true; } catch (e) {}
  let pool = ''; try { pool = ((await c.functions.get_settings()).result || {}).pool || ''; } catch (e) {}
  const m = v.meta || {};
  const lines = [
    [v.live ? v.live === f.wasm_sha256 && v.live === v.local : null, 'the contract runs this build'],
    [v.live ? !!(m.authorizes_call_contract && m.authorizes_transaction_application && m.authorizes_upload_contract) : null, 'all three permission flags on (the code can never be replaced)'],
    [reads, 'the locks list can be read'],
    [pool === f.pool, 'it holds shares of the pool contract ' + f.pool],
  ];
  for (const [ok, what] of lines) console.log(`${ok === true ? 'ok  ' : ok === null ? '??  ' : 'FAIL'}  ${what}`);
  if (lines.every(([ok]) => ok === true)) console.log(`\nCONFIRMED  the liquidity lock contract is live at ${f.contract}. Send Claude this address. The key is not needed again: keep it offline.\nNext (pool v5 or later): the pool owner names this lock in the pool (set_share_lock with this address; Claude gives you that step), or every lock is refused by the pool (AB-065).`);
  else if (lines.every(([ok]) => ok !== false)) { console.log('\nINCONCLUSIVE  this node cannot show the code. Run confirm again with https://api.koinos.io'); process.exitCode = 2; }
  else { console.log('\nNOT CONFIRMED  see the lines above. Send Claude this output.'); process.exitCode = 1; }
}

async function main() {
  const [cmd, a, b, c] = process.argv.slice(2);
  if (cmd === 'keygen') {
    if (fs.existsSync(KEY)) throw new Error(`${KEY} already exists. Not overwriting it.`);
    const wif = utils.bitcoinEncode(crypto.randomBytes(32), 'private', true);
    fs.writeFileSync(KEY, wif, { mode: 0o600 });
    console.log(`Liquidity lock contract address: ${Signer.fromWif(wif).getAddress()}\nKey saved to ${KEY}. Do NOT send KOIN or tokens to that address: the owner wallet pays the mana, and anything sent to the contract can never leave.`);
    return;
  }
  if (cmd === 'deploy') return deploy(a, b, c);
  if (cmd === 'send') return sendSigned(a, b);
  if (cmd === 'confirm') return confirm(a, b);
  if (cmd === 'verify') return verify(a, b || process.env.KOINOS_RPC || 'https://api.koinos.io');
  console.log('Usage: node deploy.js keygen | deploy <owner> <pool> <rpc> | send <signed file> <rpc> | confirm <file> <rpc> | verify <contract> [rpc]');
}
if (require.main === module) main().catch(e => { console.error(e.message || e); process.exit(1); });
module.exports = { setupOps, FLAGS };
