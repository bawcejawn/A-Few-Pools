// Set up the sealed cross-chain swap lock (contracts/swaplock, template "afp-htlc/1"). Run on your PC, in this folder,
// after `npm run build`. Audit AB-188: the lock is safe only if initialize runs in the very transaction that uploads it,
// with all three authorize flags on, on an empty address (AB-180, AB-185). This script is the one way to build that
// transaction, so it is never put together by hand.
//   node deploy.js keygen                                        -> makes swaplock-contract.key (keep it on your USB)
//   node deploy.js deploy <ownerAddress> <settings.json> <rpc> --sha <sha256>
//                                                                -> prepares ONE transaction (NOT sent): the upload of
//                                                                   this build (it must be the audited build named by
//                                                                   --sha) with all three flags on AND initialize with
//                                                                   the settings file, paid by the owner wallet, signed
//                                                                   by the contract key, into swaplock-deploy-tx.json.
//   node deploy.js send <signed file> <rpc>                      -> after the owner wallet signed the file: checks it is
//                                                                   still exactly that set-up, adds the contract key's
//                                                                   signature and sends it.
//   node deploy.js confirm <file> <rpc>                          -> READ-ONLY: code, flags and get_info read back.
//   node deploy.js verify <contractAddress> [rpc]                -> READ-ONLY: the chain's code fingerprint and flags.
// settings.json: { "fee_to": "<fee wallet>", "fee_bps": 15, "caps": [{ "token": "<id>", "cap": "<units>" }],
//                  "tokens": ["<token id>", ...] }. On mainnet only KOIN may be listed for now (AB-187: a paused
//                  stablecoin would make a claim revert after its secret is public).
// The lock has NO owner and can never be changed: the owner wallet only pays the mana. The key is needed only once.
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
// koilib is loaded only when a command runs (the pure checks below are tested without it)
const K = () => require('koilib');

const KEY = process.env.SWAPLOCK_KEY || path.join(__dirname, 'swaplock-contract.key');
const TX_DIR = process.env.TX_DIR || __dirname;
const WASM = path.join(__dirname, 'build', 'release', 'swaplock.wasm');
const ABI_FILE = path.join(__dirname, 'build', 'swaplock-abi.json');
const E8 = 100000000;
const FLAGS = { authorizesCallContract: true, authorizesTransactionApplication: true, authorizesUploadContract: true };
const MAINNET_CHAIN_ID = 'EiBZK_GGVP0H_fXVAM3j6EAuz3-B-l3ejxRSewi7qIBfSA==';
const MAINNET_KOIN = '19GYjDBVXU7keLbYvMLazsGQn3GTWHjHkK';

const isAddr = a => /^1[1-9A-HJ-NP-Za-km-z]{25,34}$/.test(a || '');
const sha256 = b => crypto.createHash('sha256').update(b).digest('hex');
const abi = () => JSON.parse(fs.readFileSync(ABI_FILE, 'utf8'));
async function retry(fn, what = 'a read') {
  for (let i = 1; ; i++) { try { return await fn(); } catch (e) { if (i >= 4) throw new Error(`The node kept failing on ${what} (${String(e.message || e).slice(0, 80)}). Nothing was sent. Try again in a minute.`); await new Promise(r => setTimeout(r, 1500 * i)); } }
}
const loadKey = (provider, contract) => {
  if (!fs.existsSync(KEY)) throw new Error(`No key file at ${KEY}. Plug in the USB stick and set SWAPLOCK_KEY to the key file's path. Nothing was sent.`);
  const signer = K().Signer.fromWif(fs.readFileSync(KEY, 'utf8').trim());
  signer.provider = provider;
  if (contract && signer.address !== contract) throw new Error(`The key in ${KEY} is for ${signer.address}, not ${contract}. Nothing was sent.`);
  return signer;
};
async function uploadCost(provider, bytes) {
  try {
    const r = (await provider.call('chain.get_resource_limits', {})).resource_limit_data;
    // initialize reads the whole upload transaction and checks storage (measured on pool v5: about 5.4M compute)
    return bytes * (Number(r.disk_storage_cost) + Number(r.network_bandwidth_cost)) + 10000000 * Number(r.compute_bandwidth_cost);
  } catch (e) { return null; }
}
async function getMeta(provider, id) {
  try { const r = await provider.invokeGetContractMetadata(id); if (r && r.value) return r.value; } catch (e) {}
  try { return (await provider.call('contract_meta_store.get_contract_meta', { contract_id: id })).meta || {}; } catch (e) {}
  return (await provider.call('chain.get_contract_meta', { contract_id: id })).meta || {};
}
const hashHex = h => (!h ? '' : /^0x/i.test(String(h)) ? String(h).slice(2) : Buffer.from(String(h), 'base64').toString('hex')).toLowerCase().replace(/^1220/, '');

// the fee wallet the site uses (js/pools-config.js feeTo), read without running anything else
function configFeeTo(file = path.join(__dirname, '..', '..', 'js', 'pools-config.js')) {
  const box = { window: {} };
  require('vm').runInNewContext(fs.readFileSync(file, 'utf8'), box, { timeout: 1000 });
  const to = box.window.POOLS_CONFIG && box.window.POOLS_CONFIG.feeTo;
  if (!isAddr(String(to || ''))) throw new Error('js/pools-config.js has no Koinos fee wallet (feeTo). Nothing was prepared.');
  return to;
}

/** The settings file, checked the way initialize checks them (and the mainnet KOIN-only rule). Throws with plain words. */
function readSettings(s, { mainnet = false, contract = '' } = {}) {
  const no = m => { throw new Error(m + ' Nothing was prepared.'); };
  if (!s || typeof s !== 'object') no('The settings file is not a JSON object.');
  const fee_bps = Number(s.fee_bps);
  if (!Number.isInteger(fee_bps) || fee_bps < 0 || fee_bps > 15) no('fee_bps must be 0 to 15 (0.15%).');
  const fee_to = String(s.fee_to || '');
  if (fee_bps > 0 && !isAddr(fee_to)) no('A fee needs a fee wallet (fee_to).');
  if (fee_to && (!isAddr(fee_to) || fee_to === contract)) no('fee_to must be a Koinos wallet, not the lock itself.');
  const tokens = Array.isArray(s.tokens) ? s.tokens.map(String) : [];
  if (!tokens.length || tokens.length > 10 || tokens.some(t => !isAddr(t) || t === contract) || new Set(tokens).size !== tokens.length) no('tokens must list 1 to 10 different token contracts.');
  if (mainnet && !(tokens.length === 1 && tokens[0] === MAINNET_KOIN)) no(`On mainnet only KOIN (${MAINNET_KOIN}) can be listed for now (audit AB-187).`);
  // the lock is sealed: on mainnet a typo or a swapped settings file must not send the fee to the wrong wallet forever
  if (mainnet && fee_bps !== 15) no('On mainnet the fee must be fee_bps 15 (0.15%), the A Few Pools fee.');
  if (mainnet && fee_to !== configFeeTo()) no(`On mainnet fee_to must be the A Few Pools fee wallet in js/pools-config.js (${configFeeTo()}).`);
  const caps = (Array.isArray(s.caps) ? s.caps : []).map(c => ({ token: String(c && c.token || ''), cap: String(c && c.cap || '') }));
  if (caps.length > 10) no('At most 10 fee caps.');
  for (const c of caps) if (!isAddr(c.token) || !/^[1-9][0-9]*$/.test(c.cap)) no('Each fee cap needs a token and a whole number above 0.');
  if (new Set(caps.map(c => c.token)).size !== caps.length) no('A token can have only one fee cap.');
  return { fee_to, fee_bps, caps, tokens };
}

// the exact operations of the set-up transaction: the upload of this build with all three flags on, then initialize
async function setupOps(provider, signer, settings, bytecode = fs.readFileSync(WASM), ABI = abi(), Contract = K().Contract) {
  const c = new Contract({ id: signer.address, abi: ABI, provider, signer, bytecode });
  return [
    (await c.deploy({ abi: JSON.stringify(ABI), ...FLAGS, onlyOperation: true })).operation,
    (await c.functions.initialize(settings, { onlyOperation: true })).operation,
  ];
}

async function verify(contract, rpc) {
  if (!isAddr(contract)) throw new Error('Give the contract address: node deploy.js verify <contractAddress> [rpc]');
  const provider = new (K().Provider)([rpc]);
  let m = {}; try { m = await getMeta(provider, contract); } catch (e) { console.log('note: this node cannot show code fingerprints or flags'); }
  const local = fs.existsSync(WASM) ? sha256(fs.readFileSync(WASM)) : '(not built)', live = hashHex(m.hash);
  console.log(`Contract            ${contract}  (${rpc})`);
  console.log(`Live code sha256    ${live || '(none)'}`);
  console.log(`Local build sha256  ${local}${live === local ? '  <- MATCHES' : ''}`);
  console.log(`authorizes_call_contract           ${!!m.authorizes_call_contract}`);
  console.log(`authorizes_upload_contract         ${!!m.authorizes_upload_contract}`);
  console.log(`authorizes_transaction_application ${!!m.authorizes_transaction_application}`);
  return { live, local, meta: m };
}
async function hasCode(provider, id, v) {
  if (v && v.live) return true;
  try { await new (K().Contract)({ id, abi: abi(), provider }).functions.get_info(); return true; } catch (e) { return false; }
}

async function deploy(owner, settingsFile, rpc) {
  if (!isAddr(owner)) throw new Error('Give the owner wallet that pays: node deploy.js deploy <ownerAddress> <settings.json> <rpc> --sha <sha256>');
  if (!rpc || !/^https?:\/\//.test(rpc)) throw new Error('Give the node explicitly: node deploy.js deploy <owner> <settings.json> https://api.koinos.io --sha <sha256>');
  const want = (process.argv[process.argv.indexOf('--sha') + 1] || '').toLowerCase();
  if (!process.argv.includes('--sha') || !/^[0-9a-f]{64}$/.test(want)) throw new Error('Name the audited build: --sha <its sha256>. Nothing was prepared.');
  const bytecode = fs.readFileSync(WASM), wasm = sha256(bytecode);
  if (wasm !== want) throw new Error(`This build is ${wasm}, not the audited ${want}. Rebuild from the audited commit. Nothing was prepared.`);
  const provider = new (K().Provider)([rpc]);
  const signer = loadKey(provider);
  if (owner === signer.address) throw new Error('The owner must be a wallet, never the lock itself. Nothing was prepared.');
  const mainnet = (await retry(() => provider.getChainId(), 'the network id')) === MAINNET_CHAIN_ID;
  const settings = readSettings(JSON.parse(fs.readFileSync(settingsFile, 'utf8')), { mainnet, contract: signer.address });
  console.log(`Lock contract     ${signer.address}\nCode fingerprint  ${wasm}\nOwner (pays)      ${owner}\nFee               ${settings.fee_bps} bps to ${settings.fee_to || '(none)'}\nTokens            ${settings.tokens.join(', ')}`);
  const v = await verify(signer.address, rpc);
  if (await hasCode(provider, signer.address, v)) throw new Error('There is already code at this address. deploy is only for a brand-new lock. Nothing was prepared.');
  const rc = Number(await retry(() => provider.getAccountRc(owner), 'the owner\'s mana')), need = await uploadCost(provider, bytecode.length);
  console.log(`Owner wallet mana ${(rc / E8).toFixed(2)} KOIN${need ? `   this needs about ${(need / E8).toFixed(2)}` : ''}`);
  if (need && rc < need * 1.25) throw new Error(`Not enough mana on the owner wallet (has ${(rc / E8).toFixed(2)}, needs about ${(need * 1.25 / E8).toFixed(2)} with a margin). Nothing was prepared.`);
  const rcLimit = String(Math.floor(need ? Math.min(rc * 0.95, need * 1.5) : rc * 0.95));
  const tx = new (K().Transaction)({ provider, signer, options: { payer: owner, rcLimit } });
  for (const op of await setupOps(provider, signer, settings, bytecode)) await tx.pushOperation(op);
  await tx.prepare();
  const t = tx.transaction;
  if (t.header.payer !== owner) throw new Error('The prepared transaction is not paid by the owner wallet. Nothing was prepared.');
  await signer.signTransaction(t);
  const file = path.join(TX_DIR, 'swaplock-deploy-tx.json');
  fs.writeFileSync(file, JSON.stringify({ what: 'swaplock-deploy', contract: signer.address, owner, rpc, wasm_sha256: wasm, settings, created: new Date().toISOString(), transaction: t }));
  console.log(`\nPrepared (NOT sent): ${file}\n  transaction id    ${t.id}\nIt is signed by the contract key only. The owner wallet signs it next, then: node deploy.js send <signed file> ${rpc}`);
  return file;
}

// The owner signed the file (its wallet may have re-made the header): check it is still exactly our set-up transaction,
// keep only the owner's signature, add the contract key's on the final id, send it.
async function sendSigned(file, rpc) {
  if (!file || !rpc || !/^https?:\/\//.test(rpc)) throw new Error('Give the signed file and the node: node deploy.js send <signed file> https://api.koinos.io');
  const p = fs.existsSync(file) ? file : path.join(TX_DIR, file);
  if (!fs.existsSync(p)) throw new Error(`No file ${file} here. Nothing was sent.`);
  let f = null; try { f = JSON.parse(fs.readFileSync(p, 'utf8')); } catch (e) {}
  const t = f && f.transaction, no = m => { throw new Error(m + ' Nothing was sent.'); };
  if (!t || !t.header || !Array.isArray(t.operations) || !t.id || f.what !== 'swaplock-deploy') no(`${file} is not a signed swap lock set-up file.`);
  if (!isAddr(f.contract) || !isAddr(f.owner) || f.owner === f.contract) no('The file does not name the contract and a separate owner.');
  const provider = new (K().Provider)([rpc]);
  const signer = loadKey(provider, f.contract);
  const h = t.header, bytecode = fs.readFileSync(WASM);
  if (f.wasm_sha256 !== sha256(bytecode)) no('The file names other code than this build.');
  const mainnet = h.chain_id === MAINNET_CHAIN_ID;
  const settings = readSettings(f.settings, { mainnet, contract: f.contract });
  if (h.payer !== f.owner || (h.payee && h.payee !== f.owner)) no('The file is not paid by the owner wallet.');
  const ops = JSON.parse(JSON.stringify(await setupOps(provider, signer, settings, bytecode)));
  if (JSON.stringify(t.operations) !== JSON.stringify(ops)) no('The file\'s operations are not exactly the upload of this build with the three flags on plus initialize with these settings.');
  if (h.chain_id !== await retry(() => provider.getChainId(), 'the network id')) no('The file is for another network than this node.');
  if (h.nonce !== await retry(() => provider.getNextNonce(f.owner), 'the owner\'s transaction count')) no('The file is out of date (the owner wallet sent something since). Prepare it again.');
  const rc = Number(h.rc_limit || 0), have = Number(await retry(() => provider.getAccountRc(f.owner), 'the owner\'s mana'));
  if (!(rc > 0) || rc > have) no(`The mana limit (${(rc / E8).toFixed(2)} KOIN) is not within the owner wallet's mana (${(have / E8).toFixed(2)} KOIN).`);
  const need = await uploadCost(provider, bytecode.length);
  if (need && rc < need / 2) no(`The mana limit (${(rc / E8).toFixed(2)} KOIN) is too low for this upload.`);
  if (await hasCode(provider, f.contract, await verify(f.contract, rpc))) no('There is already code at this address.');
  const rebuilt = await K().Transaction.prepareTransaction({ header: { chain_id: h.chain_id, rc_limit: h.rc_limit, nonce: h.nonce, payer: h.payer, ...(h.payee ? { payee: h.payee } : {}) }, operations: ops });
  if (rebuilt.id !== t.id) no('The transaction id does not match its contents.');
  const ownerSigs = [];
  for (const s of Array.isArray(t.signatures) ? t.signatures : []) {
    let a = ''; try { [a] = await K().Signer.recoverAddresses({ ...rebuilt, signatures: [s] }); } catch (e) {}
    if (a === f.owner && !ownerSigs.includes(s)) ownerSigs.push(s);
  }
  if (!ownerSigs.length) no('The file has no valid signature from the owner wallet.');
  const tx = { ...rebuilt, signatures: [ownerSigs[0]] };
  await signer.signTransaction(tx);
  console.log(`Sending (checked): swap lock upload of ${f.contract}, paid by ${f.owner}, mana limit ${(rc / E8).toFixed(2)} KOIN, id ${tx.id}`);
  const { transaction, receipt } = await provider.sendTransaction(tx, true);
  fs.writeFileSync(p, JSON.stringify({ ...f, sent: new Date().toISOString(), transaction: tx }));
  try { await transaction.wait('byBlock', 120000); } catch (e) { console.log('note: no block seen yet; confirm will tell'); }
  if (receipt && receipt.reverted) { console.log('FAIL  the chain refused it (reverted). Send Claude this output.'); process.exitCode = 1; return; }
  console.log(`\nSent. Now run:  node deploy.js confirm "${p}" ${rpc}`);
}

/** get_info read back against the file's settings (what initialize stored). Pure: returns the problem lines. */
function infoProblems(info, settings) {
  const out = [];
  const s = (info && info.settings) || {};
  if (!info || info.template !== 'afp-htlc/1') out.push('the template is not afp-htlc/1');
  if (String(s.fee_to || '') !== String(settings.fee_to || '')) out.push('the fee wallet differs');
  if (Number(s.fee_bps || 0) !== Number(settings.fee_bps)) out.push('the fee differs');
  const toks = (s.tokens || []).map(String);
  if (JSON.stringify(toks) !== JSON.stringify(settings.tokens)) out.push('the listed tokens differ');
  const caps = (s.caps || []).map(c => ({ token: String(c.token), cap: String(c.cap) }));
  if (JSON.stringify(caps) !== JSON.stringify(settings.caps)) out.push('the fee caps differ');
  if (String(info && info.lock_count || '0') !== '0') out.push('it already has locks');
  return out;
}

// READ-ONLY: the code is this build with all three flags on, and get_info shows exactly the file's settings
async function confirm(file, rpc) {
  if (!file || !rpc) throw new Error('Give the file and the node: node deploy.js confirm swaplock-deploy-tx.json https://api.koinos.io');
  const p = fs.existsSync(file) ? file : path.join(TX_DIR, file);
  if (!fs.existsSync(p)) throw new Error(`No file ${file} here.`);
  const f = JSON.parse(fs.readFileSync(p, 'utf8'));
  if (f.what !== 'swaplock-deploy' || !isAddr(f.contract)) throw new Error(`${file} is not a swap lock set-up file from this script.`);
  const provider = new (K().Provider)([rpc]);
  const v = await verify(f.contract, rpc);
  let info = null; try { info = (await new (K().Contract)({ id: f.contract, abi: abi(), provider }).functions.get_info()).result || null; } catch (e) {}
  const m = v.meta || {}, bad = infoProblems(info, f.settings);
  const lines = [
    [v.live ? v.live === f.wasm_sha256 : null, 'the contract runs the audited build ' + f.wasm_sha256.slice(0, 16) + '...'],
    [v.live ? !!(m.authorizes_call_contract && m.authorizes_transaction_application && m.authorizes_upload_contract) : null, 'all three permission flags on (the code can never be replaced)'],
    [!!info && !bad.length, 'get_info shows the settings of the file' + (bad.length ? ` (${bad.join('; ')})` : '')],
  ];
  for (const [ok, what] of lines) console.log(`${ok === true ? 'ok  ' : ok === null ? '??  ' : 'FAIL'}  ${what}`);
  if (lines.every(([ok]) => ok === true)) console.log(`\nCONFIRMED  the swap lock is live at ${f.contract}. Send Claude this address. Keep the key offline: it is not needed again.`);
  else if (lines.every(([ok]) => ok !== false)) { console.log('\nINCONCLUSIVE  this node cannot show the code. Run confirm again with https://api.koinos.io'); process.exitCode = 2; }
  else { console.log('\nNOT CONFIRMED  see the lines above. Send Claude this output.'); process.exitCode = 1; }
}

async function main() {
  const [cmd, a, b, c] = process.argv.slice(2);
  if (cmd === 'keygen') {
    if (fs.existsSync(KEY)) throw new Error(`${KEY} already exists. Not overwriting it.`);
    const wif = K().utils.bitcoinEncode(crypto.randomBytes(32), 'private', true);
    fs.writeFileSync(KEY, wif, { mode: 0o600 });
    console.log(`Swap lock contract address: ${K().Signer.fromWif(wif).getAddress()}\nKey saved to ${KEY}. Do NOT send KOIN or tokens to that address: the owner wallet pays the mana.`);
    return;
  }
  if (cmd === 'deploy') return deploy(a, b, c);
  if (cmd === 'send') return sendSigned(a, b);
  if (cmd === 'confirm') return confirm(a, b);
  if (cmd === 'verify') return verify(a, b || process.env.KOINOS_RPC || 'https://api.koinos.io');
  console.log('Usage: node deploy.js keygen | deploy <owner> <settings.json> <rpc> --sha <sha256> | send <signed file> <rpc> | confirm <file> <rpc> | verify <contract> [rpc]');
}
if (require.main === module) main().catch(e => { console.error(e.message || e); process.exit(1); });
module.exports = { setupOps, readSettings, infoProblems, FLAGS, MAINNET_KOIN, MAINNET_CHAIN_ID };
