// Deploy and upgrade the pool contract. Run on your PC:
//   node deploy.js keygen                      -> makes pool-contract.key (keep it on your USB afterwards)
//   node deploy.js keygen-payer                -> makes upload-payer.key: the upload wallet that pays the mana for
//                                                 uploads (send it KOIN first; keep the key on the USB stick too)
//   node deploy.js deploy <ownerAddress> [rpc] -> uploads build/release/pool.wasm, calls initialize(owner), then uploads
//                                                 again with all three permission flags on, and checks them
//   node deploy.js init <ownerAddress> [rpc]   -> the initialize + flags steps only (if the first upload went through)
//   node deploy.js verify <contractAddress> [rpc] -> READ-ONLY: compares the chain's code and permission flags with build/
//   node deploy.js preflight <contractAddress> [rpc] -> READ-ONLY, before the upgrade: live code, owner, the contract's
//                                                 tokens against the pools' books, and the upload wallet's mana
//   node deploy.js upgrade <contractAddress> <rpc> --yes -> after the owner's announce_upgrade: uploads this build over
//                                                 today's mainnet code (v2) through the upgrade gate, flags on
//   node deploy.js lockout-test <contractAddress> <rpc> -> after the upgrade: the contract key tries to move 1 satoshi of
//                                                 KOIN out of the pool, and to make the pool pay mana; both must be refused
//   node deploy.js reupload <contractAddress> <rpc> --yes -> after another announce_upgrade: uploads the same build
//                                                 again through the gate (proves later upgrades work)
//   node deploy.js status <contractAddress> [rpc] -> READ-ONLY, after the upgrade: pause, 48-hour delay, any open upgrade
//                                                 announcement, and per pool the fees, whether the price oracle runs and an exact-output quote
// The key files are pool-contract.key and upload-payer.key next to this script, or the paths in POOL_KEY and
// UPLOAD_PAYER_KEY. AB-023: the pool's own address never pays mana (its mana is its KOIN, which would then be stuck
// until the mana recharges): every transaction here is paid by the upload wallet, and the contract key co-signs.
// After deploying, the contract key is only needed to upgrade the contract, so move both key files to the USB stick.
// Pool creation and everything else is done by the owner/admin wallet from the pools page.
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { Provider, Signer, Contract, utils } = require('koilib');

const KEY = process.env.POOL_KEY || path.join(__dirname, 'pool-contract.key');
const PAYER_KEY = process.env.UPLOAD_PAYER_KEY || path.join(__dirname, 'upload-payer.key');
const WASM = path.join(__dirname, 'build', 'release', 'pool.wasm');
const ABI = require('./build/pool-abi.json');
// today's mainnet code (v1), kept in the repo so the upgrade refuses to run over anything else
const V1_SHA = crypto.createHash('sha256').update(fs.readFileSync(path.join(__dirname, '..', '..', 'integration', 'fixtures', 'pool-v1.wasm'))).digest('hex');
// the code mainnet runs since 2 Dec 2026 (v2), kept in the repo so the v3 upgrade refuses to run over anything else
const V2_SHA = crypto.createHash('sha256').update(fs.readFileSync(path.join(__dirname, '..', '..', 'integration', 'fixtures', 'pool-v2.wasm'))).digest('hex');
const TOKEN_ABI = require('../../integration/fixtures/kcs4-token-abi.json');
const E8 = 100000000;
// a public node sometimes answers with an error page for a moment: retry a read a few times before giving up
async function retry(fn, what = 'a read') {
  for (let i = 1; ; i++) { try { return await fn(); } catch (e) { if (i >= 4) throw new Error(`The node kept failing on ${what} (${String(e.message || e).slice(0, 80)}). Nothing was sent. Try again in a minute.`); await new Promise(r => setTimeout(r, 1500 * i)); } }
}
const isAddr = a => /^1[1-9A-HJ-NP-Za-km-z]{25,34}$/.test(a || '');
// mana an upload of this many bytes needs, from the node's live resource prices (stored once + carried in the
// transaction + running it; the CI chain measures about half of this). null if the node does not say.
async function uploadCost(provider, bytes) {
  try {
    const r = (await provider.call('chain.get_resource_limits', {})).resource_limit_data;
    return bytes * (Number(r.disk_storage_cost) + Number(r.network_bandwidth_cost)) + 2000000 * Number(r.compute_bandwidth_cost);
  } catch (e) { return null; }
}
const koinOf = async provider => { try { return (await provider.invokeGetContractAddress('koin')).value.address; } catch (e) { return process.env.KOIN_ID || '19GYjDBVXU7keLbYvMLazsGQn3GTWHjHkK'; } };
const loadKey = (provider, contract) => {
  const signer = Signer.fromWif(fs.readFileSync(KEY, 'utf8').trim());
  signer.provider = provider;
  if (signer.address !== contract) throw new Error(`The key in ${KEY} is for ${signer.address}, not ${contract}. Nothing was sent.`);
  return signer;
};
// AB-023: the upload wallet pays every transaction this script sends; it must never be the contract itself
const loadPayer = (provider, contract) => {
  if (!fs.existsSync(PAYER_KEY)) throw new Error(`No upload wallet key at ${PAYER_KEY}. Make one with: node deploy.js keygen-payer, send that address KOIN for mana, then run this again. Nothing was sent.`);
  const payer = Signer.fromWif(fs.readFileSync(PAYER_KEY, 'utf8').trim());
  payer.provider = provider;
  if (payer.address === contract) throw new Error('The upload wallet must not be the contract itself (the pool would pay with its own KOIN). Nothing was sent.');
  return payer;
};
const payerAddress = () => { try { return Signer.fromWif(fs.readFileSync(PAYER_KEY, 'utf8').trim()).address; } catch (e) { return ''; } };
// a transaction built with payer = the upload wallet (not signed yet): the contract key and the upload wallet sign it
async function signAndSend(provider, tx, key, payer) {
  await key.signTransaction(tx);
  await payer.signTransaction(tx);
  const { transaction, receipt } = await provider.sendTransaction(tx);
  await transaction.wait('byBlock', 120000);
  if (receipt && receipt.reverted) throw new Error('The transaction was reverted: ' + JSON.stringify(receipt.logs || '').slice(0, 200));
  return { transaction, receipt };
}
const allFlags = m => !!(m && m.authorizes_call_contract && m.authorizes_upload_contract && m.authorizes_transaction_application);
// which code runs at <contract>: by its fingerprint, or (on a node that cannot show fingerprints) by what it answers
// 'new' = this build, 'v2' = today's mainnet code, 'v1' = the code before 2 Dec 2026
async function codeOf(provider, contract, v) {
  if (v.live) return v.live === v.local ? 'new' : v.live === V2_SHA ? 'v2' : v.live === V1_SHA ? 'v1' : 'other';
  const c = new Contract({ id: contract, abi: ABI, provider });
  const note = () => console.log('note: this node cannot show code fingerprints; identified by what the contract answers');
  try { await c.functions.get_claimable({ token: contract, account: contract }); note(); return 'new'; } catch (e) {}
  try { await c.functions.get_upgrade_delay(); note(); return 'v2'; } catch (e) {}
  try { await c.functions.get_owner(); note(); return 'v1'; } catch (e) { return 'none'; }
}
// stop before an upload the contract's mana cannot pay for (nothing is sent)
async function manaCheck(provider, payer, bytes) {
  const rc = Number(await provider.getAccountRc(payer)), need = await uploadCost(provider, bytes);
  console.log(`Upload wallet ${payer} mana: ${(rc / E8).toFixed(2)} KOIN${need ? `   this upload needs about ${(need / E8).toFixed(2)}` : ''}`);
  if (need && rc < need * 1.25) throw new Error(`Not enough mana on the upload wallet for this upload (has ${(rc / E8).toFixed(2)}, needs about ${(need * 1.25 / E8).toFixed(2)} with a margin). Nothing was sent. Send it more KOIN (or wait a day for mana to recharge) and try again.`);
  return rc;
}
async function getMeta(provider, args) {
  // ask the chain directly first (works on any node); fall back to the meta-store RPC services. Returns { meta }.
  try { const r = await provider.invokeGetContractMetadata(args.contract_id); if (r && r.value) return { meta: r.value }; } catch (e) {}
  try { return await provider.call('contract_meta_store.get_contract_meta', args); }
  catch (e) { return await provider.call('chain.get_contract_meta', args); }
}
// the hash comes as "0x1220<sha256>" text (system call) or base64 (RPC services); 1220 = sha256 multihash prefix
const hashHex = h => (!h ? '' : /^0x/i.test(String(h)) ? String(h).slice(2) : Buffer.from(String(h), 'base64').toString('hex')).toLowerCase().replace(/^1220/, '');


async function main() {
  const [cmd, owner, rpc = process.env.KOINOS_RPC || 'https://api.koinos.io'] = process.argv.slice(2);
  if (cmd === 'keygen') {
    if (fs.existsSync(KEY)) throw new Error(`${KEY} already exists. Not overwriting it.`);
    const pk = crypto.randomBytes(32);
    const wif = utils.bitcoinEncode(pk, 'private', true);
    fs.writeFileSync(KEY, wif, { mode: 0o600 });
    console.log(`Contract address: ${Signer.fromWif(wif).getAddress()}\nKey saved to ${KEY}. Do NOT send KOIN to that address: the upload wallet pays (node deploy.js keygen-payer), and KOIN sent to the contract can't be taken out again.`);
    return;
  }
  if (cmd === 'keygen-payer') {
    if (fs.existsSync(PAYER_KEY)) throw new Error(`${PAYER_KEY} already exists. Not overwriting it.`);
    const wif = utils.bitcoinEncode(crypto.randomBytes(32), 'private', true);
    fs.writeFileSync(PAYER_KEY, wif, { mode: 0o600 });
    console.log(`Upload wallet address: ${Signer.fromWif(wif).getAddress()}\nKey saved to ${PAYER_KEY}. Send it KOIN for mana before an upload (preflight says how much), then keep the key file on the USB stick with pool-contract.key.`);
    return;
  }
  if (cmd === 'verify') return verify(owner, rpc);
  if (cmd === 'upgrade') return upgrade(owner, rpc);
  if (cmd === 'preflight') return preflight(owner, rpc);
  if (cmd === 'lockout-test') return lockoutTest(owner, rpc);
  if (cmd === 'reupload') return reupload(owner, rpc);
  if (cmd === 'status') return status(owner, rpc);
  if (cmd !== 'deploy' && cmd !== 'init') { console.log('Usage: node deploy.js keygen | keygen-payer | deploy <ownerAddress> [rpc] | init <ownerAddress> [rpc] | verify <contract> [rpc] | preflight <contract> [rpc] | upgrade <contract> <rpc> --yes | lockout-test <contract> <rpc> | reupload <contract> <rpc> --yes | status <contract> [rpc]'); return; }
  if (!/^1[1-9A-HJ-NP-Za-km-z]{25,34}$/.test(owner || '')) throw new Error('Give the owner/admin wallet address: node deploy.js deploy <ownerAddress>');
  const provider = new Provider([rpc]);
  const signer = Signer.fromWif(fs.readFileSync(KEY, 'utf8').trim());
  signer.provider = provider;
  const payer = loadPayer(provider, signer.address);
  const bytecode = fs.readFileSync(WASM);
  console.log(`Contract ${signer.address}\nwasm sha256 ${crypto.createHash('sha256').update(bytecode).digest('hex')}\nOwner will be ${owner}\nUpload wallet (pays the mana) ${payer.address}`);
  const c = new Contract({ id: signer.address, abi: ABI, provider, signer, bytecode });
  const ownerNow = async () => { try { return (await c.functions.get_owner()).result?.value || ''; } catch { return ''; } };
  const limit = async () => String(Math.floor(Number(await provider.getAccountRc(payer.address)) * 0.95));
  if (cmd === 'deploy') {
    // only ever onto an empty address: on an existing contract the first upload would switch its protections off
    const v0 = await verify(signer.address, rpc);
    if (v0.live || (await codeOf(provider, signer.address, v0)) !== 'none') throw new Error('There is already a contract at this address. deploy is only for a brand-new address (to upgrade, use: node deploy.js upgrade). Nothing was sent.');
    const rc = Number(await provider.getAccountRc(payer.address));
    console.log(`Upload wallet mana: ${(rc / 1e8).toFixed(2)} KOIN`);
    if (rc < Number(process.env.MIN_MANA_KOIN || 100) * 1e8) throw new Error('The upload wallet needs more mana for the upload: send it ~500 KOIN (it comes back as mana; you can send the leftover KOIN back later). Nothing was sent.');
    // first upload: the call and upload flags stay off for now, because initialize() must be signed by the contract key,
    // which the pool's own authorize() refuses once they are on; transaction application is on from the start (AB-023)
    const { transaction } = await c.deploy({ abi: JSON.stringify(ABI), authorizesCallContract: false, authorizesTransactionApplication: true, authorizesUploadContract: false, rcLimit: await limit(), payer: payer.address, signTransaction: false, sendTransaction: false });
    const sent = await signAndSend(provider, transaction, signer, payer);
    console.log('Upload is in a block.', sent.transaction.id);
  }
  const cur = await ownerNow();
  if (cur && cur !== owner) throw new Error(`Already initialized with a different owner: ${cur}`);
  if (!cur) {
    // Right after the upload, a node can still count the upload's mana as pending ("insufficient pending
    // account resources"). Nothing is sent when that happens, so wait and try again.
    for (let i = 1; ; i++) {
      try {
        const { transaction } = await c.functions.initialize({ owner }, { rcLimit: String(Math.floor(Math.min(Number(await limit()), 2e8))), payer: payer.address, signTransaction: false, sendTransaction: false });
        const sent = await signAndSend(provider, transaction, signer, payer);
        console.log('Initialize is in a block.', sent.transaction.id);
        break;
      } catch (e) {
        const msg = String(e.message || e);
        if (i >= 8 || !/pending account resources|insufficient rc|mana/i.test(msg)) throw e;
        console.log(`Node is still settling the upload (${msg.slice(0, 80)}). Trying again in 15 s (${i}/8)...`);
        await new Promise(r => setTimeout(r, 15000));
      }
    }
  }
  const got = (await c.functions.get_owner()).result?.value;
  if (got !== owner) throw new Error(`Owner check failed: contract reports ${got}`);
  // AB-025: upload the same build again with all three flags on, so the pool's authorize() is really used
  let v = await verify(signer.address, rpc);
  if (!allFlags(v.meta)) {
    if (v.meta.authorizes_upload_contract) throw new Error('The upload flag is already on but not all flags are: an upload now needs an owner announcement. Send Claude this output. The contract is NOT ready.');
    for (let i = 1; ; i++) {
      try {
        const { transaction } = await c.deploy({ abi: JSON.stringify(ABI), authorizesCallContract: true, authorizesTransactionApplication: true, authorizesUploadContract: true, rcLimit: await limit(), payer: payer.address, signTransaction: false, sendTransaction: false });
        const sent = await signAndSend(provider, transaction, signer, payer);
        console.log('Upload with the permission flags on is in a block.', sent.transaction.id);
        break;
      } catch (e) {
        const msg = String(e.message || e);
        if (i >= 8 || !/pending account resources|insufficient rc|mana/i.test(msg)) throw e;
        console.log(`Node is still settling (${msg.slice(0, 80)}). Trying again in 15 s (${i}/8)...`);
        await new Promise(r => setTimeout(r, 15000));
      }
    }
    v = await verify(signer.address, rpc);
  }
  // a node that cannot show the flags: the transaction-application flag (set by the same upload as the other two) is
  // proven by the chain refusing a do-nothing transaction that the pool itself would pay for
  const ok = v.live ? v.live === v.local && allFlags(v.meta) : (await codeOf(provider, signer.address, v)) === 'new' && await poolCannotPay(provider, c);
  if (!ok) throw new Error('The chain does not show this build with all three permission flags on. The contract is NOT ready: run "node deploy.js verify" in a minute (on another node if this one cannot show flags) and send Claude the output.');
  console.log(`\nDone. Pool contract ${signer.address} is owned by ${owner}, with all three permission flags on.\nSend me the contract address so the pools page switches on, then move pool-contract.key and upload-payer.key to your USB stick.`);
}

// true if the chain refuses, before running it, a transaction paid with the pool's own mana. The operation inside is an
// owner-only call the contract key can't make anyway (set_paused false), so even if it were accepted it would only revert.
async function poolCannotPay(provider, c) {
  try {
    const { transaction } = await c.functions.set_paused({ value: false }, { rcLimit: '10000000', signTransaction: false, sendTransaction: false });
    await c.signer.signTransaction(transaction);
    const r = await provider.sendTransaction(transaction);
    await r.transaction.wait('byBlock', 120000);
    return false;
  } catch (e) { return /has not authorized transaction/i.test(String(e.message || e)); }
}

async function verify(contract, rpc) {
  if (!/^1[1-9A-HJ-NP-Za-km-z]{25,34}$/.test(contract || '')) throw new Error('Give the contract address: node deploy.js verify <contractAddress> [rpc]');
  const provider = new Provider([rpc]);
  let m = {}; try { m = (await getMeta(provider, { contract_id: contract })).meta || {}; } catch (e) { console.log('note: this node cannot show code fingerprints or flags'); }
  const local = crypto.createHash('sha256').update(fs.readFileSync(WASM)).digest('hex');
  const live = hashHex(m.hash);
  console.log(`Contract            ${contract}  (${rpc})`);
  console.log(`Live code sha256    ${live || '(none)'}`);
  console.log(`Local build sha256  ${local}${live === local ? '  <- MATCHES' : ''}`);
  console.log(`authorizes_call_contract         ${!!m.authorizes_call_contract}`);
  console.log(`authorizes_upload_contract       ${!!m.authorizes_upload_contract}`);
  console.log(`authorizes_transaction_application ${!!m.authorizes_transaction_application}`);
  return { live, local, meta: m };
}

// Upload this build to the EXISTING contract through the upgrade gate (the owner must have pressed "Announce upgrade";
// with the 48-hour delay off the window is open at once, for 24 hours). Paid by the upload wallet, co-signed by the
// contract key (AB-023), with all three permission flags on. `expect` is the code that must be live now.
async function gatedUpload(contract, rpc, expect, what) {
  if (!process.argv.includes('--yes')) throw new Error(`Add --yes to confirm: node deploy.js ${what} <contract> <rpc> --yes`);
  if (!rpc || !/^https?:\/\//.test(rpc)) throw new Error(`Give the node explicitly (Harbinger first, then mainnet): node deploy.js ${what} <contract> <rpc> --yes`);
  const provider = new Provider([rpc]);
  const signer = loadKey(provider, contract);
  const payer = loadPayer(provider, contract);
  const bytecode = fs.readFileSync(WASM);
  const before = await verify(contract, rpc);
  const code = await codeOf(provider, contract, before);
  if (code !== expect) {
    if (what === 'upgrade' && code === 'new') { console.log('That contract already runs this build. Nothing to do.'); return { done: false }; }
    throw new Error(what === 'upgrade' ? `The live code is ${code}, not the v2 build this upgrade was tested from. Nothing was sent. Send Claude this output.` : 'This is for a contract that already runs this build. Nothing was sent.');
  }
  const pc = new Contract({ id: contract, abi: ABI, provider });
  const u = (await pc.functions.get_upgrade()).result || {}, now = Date.now();
  if (!Number(u.announced_at || 0) || u.cancelled) throw new Error('No upgrade is announced. In the pools page owner panel, press "Announce upgrade" first. Nothing was sent.');
  if (now < Number(u.allowed_from) || now > Number(u.allowed_until)) throw new Error(`The upload window is not open now (open ${new Date(Number(u.allowed_from)).toLocaleString()} to ${new Date(Number(u.allowed_until)).toLocaleString()}). Nothing was sent.`);
  const owner = (await pc.functions.get_owner()).result?.value;
  console.log(`Owner ${owner}. Uploading this build (${bytecode.length} bytes) with all three permission flags on...`);
  const rc = await manaCheck(provider, payer.address, bytecode.length);
  const c = new Contract({ id: contract, abi: ABI, provider, signer, bytecode });
  const { transaction } = await c.deploy({ abi: JSON.stringify(ABI), authorizesCallContract: true, authorizesTransactionApplication: true, authorizesUploadContract: true, rcLimit: String(Math.floor(rc * 0.95)), payer: payer.address, signTransaction: false, sendTransaction: false });
  const sent = await signAndSend(provider, transaction, signer, payer);
  console.log('Upload sent', sent.transaction.id);
  const after = await verify(contract, rpc);
  const live = after.live ? after.live === after.local && allFlags(after.meta) : (await codeOf(provider, contract, after)) === 'new' && await poolCannotPay(provider, c);
  if (!live) throw new Error('The chain does not show the new code and all three flags yet. Run verify again in a minute and send Claude the output.');
  const ownerAfter = (await pc.functions.get_owner()).result?.value;
  if (ownerAfter !== owner) throw new Error(`Owner changed?! before ${owner}, after ${ownerAfter}`);
  return { done: true };
}

// v2 (mainnet today) -> this build
async function upgrade(contract, rpc) {
  const r = await gatedUpload(contract, rpc, 'v2', 'upgrade');
  if (r.done) console.log(`\nDone: the new code is live at ${contract}, owner unchanged, all three flags on.\nNow press "Cancel upgrade" in the owner panel, then (keys still plugged in): node deploy.js lockout-test ${contract} ${rpc}`);
}

// every pool of the contract: the owner's on-chain pool creations (pool.pool_created_event in its account history), plus
// every pair among the tokens the site knows (js/pools-config.js, js/official-tokens.js) and POOL_TOKENS=id,id,...
// Returns the pools, and per token the amount the pools' books say the contract holds (reserves + owner fees).
async function poolBooks(provider, contract, owner) {
  const names = {}, ids = new Set((process.env.POOL_TOKENS || '').split(',').filter(isAddr));
  for (const f of ['pools-config.js', 'official-tokens.js']) {
    try { for (const m of fs.readFileSync(path.join(__dirname, '..', '..', 'js', f), 'utf8').matchAll(/sym:\s*'([^']+)',(?:\s*name:\s*'[^']*',)?\s*id:\s*'([^']+)'/g)) if (isAddr(m[2])) { ids.add(m[2]); names[m[2]] = names[m[2]] || m[1]; } } catch (e) {}
  }
  const pairs = new Map(); const add = (a, b) => { if (a !== b) pairs.set([a, b].sort().join('/'), [a, b]); };
  let found = null;
  if (isAddr(owner)) {
    try {
      found = 0; let seq = 0;
      for (let page = 0; page < 40; page++) {
        const r = await provider.call('account_history.get_account_history', { address: owner, seq_num: String(seq), limit: 500, ascending: true, irreversible: false });
        const vals = (r && r.values) || [];
        for (const v of vals) for (const e of ((v.trx && v.trx.receipt && v.trx.receipt.events) || [])) {
          if (e.source !== contract || e.name !== 'pool.pool_created_event') continue;
          const b = Buffer.from(String(e.data).replace(/-/g, '+').replace(/_/g, '/'), 'base64'); const f = {}; let i = 0;
          const vr = () => { let x = 0, sh = 0, c; do { c = b[i++]; x += (c & 0x7f) * 2 ** sh; sh += 7; } while (c & 0x80); return x; };
          while (i < b.length) { const t = vr(), n = t >> 3, w = t & 7; if (w === 2) { const l = vr(); f[n] = b.subarray(i, i + l); i += l; } else if (w === 0) f[n] = vr(); else break; }
          if (f[1] && f[2]) { add(utils.encodeBase58(f[1]), utils.encodeBase58(f[2])); found++; }
        }
        if (vals.length < 500) break;
        seq = Number(vals[vals.length - 1].seq_num || 0) + 1;
      }
    } catch (e) { found = null; }
  }
  const list = [...ids]; for (let i = 0; i < list.length; i++) for (let j = i + 1; j < list.length; j++) add(list[i], list[j]);
  const pc = new Contract({ id: contract, abi: ABI, provider }), books = {}, pools = [];
  const all = [...pairs.values()], got = [];
  for (let i = 0; i < all.length; i += 8) { // 8 at a time: quick, and gentle on the public node
    got.push(...await Promise.all(all.slice(i, i + 8).map(async ([a, b]) => {
      for (let t = 0; t < 3; t++) { try { return (await pc.functions.get_pool({ token_a: a, token_b: b })).result; } catch (e) { await new Promise(r => setTimeout(r, 1000)); } }
      throw new Error(`Could not read the pool ${a}/${b} from the node. Nothing was sent. Try again in a minute.`);
    })));
  }
  for (const p of got) {
    if (!p || !p.exists) continue;
    pools.push(p);
    books[p.token_a] = (books[p.token_a] || 0n) + BigInt(p.reserve_a || 0) + BigInt(p.owner_fees_a || 0);
    books[p.token_b] = (books[p.token_b] || 0n) + BigInt(p.reserve_b || 0) + BigInt(p.owner_fees_b || 0);
  }
  return { books, names, pools, found };
}

// READ-ONLY, before the upgrade: is everything as expected, and can the contract's mana pay for the upload?
async function preflight(contract, rpc) {
  if (!isAddr(contract)) throw new Error('Give the contract address: node deploy.js preflight <contractAddress> [rpc]');
  const provider = new Provider([rpc]);
  const v = await verify(contract, rpc);
  const pc = new Contract({ id: contract, abi: ABI, provider });
  const owner = (await retry(() => pc.functions.get_owner(), 'the owner')).result?.value || '(none)';
  const code = { new: 'this build (already upgraded)', v2: 'v2 (today\'s mainnet code: ready to upgrade)', v1: 'v1 (old: upgrade it to v2 first)' }[await codeOf(provider, contract, v)] || 'UNKNOWN';
  console.log(`\nLive code: ${code}\nOwner: ${owner}`);
  const { books, names, pools, found } = await poolBooks(provider, contract, owner);
  const nm = id => names[id] || id.slice(0, 8) + '…';
  for (const p of pools) console.log(`pool ${nm(p.token_a)}/${nm(p.token_b)}  fee ${p.fee_bps} bps  reserves ${Number(p.reserve_a) / E8} / ${Number(p.reserve_b) / E8}  shares ${p.total_shares}`);
  console.log(`${pools.length} pool(s) found${found === null ? ' (the node could not list the owner\'s pool creations: only known tokens were checked)' : `, ${found} from the owner's on-chain pool creations`}.\n`);
  let short = false;
  for (const id of Object.keys(books)) {
    const held = BigInt((await retry(() => new Contract({ id, abi: TOKEN_ABI, provider }).functions.balance_of({ owner: contract }), 'a balance')).result?.value || 0);
    const extra = held - books[id];
    if (extra < 0n) short = true;
    console.log(`${nm(id).padEnd(6)} held ${Number(held) / E8}   pools' books ${Number(books[id]) / E8}   ${extra < 0n ? 'SHORT ' + Number(-extra) / E8 + '  <- STOP, send Claude this output' : 'extra ' + Number(extra) / E8}`);
  }
  // AB-023: the upload is paid by the upload wallet, so the pool's own mana (= its KOIN) is not touched
  const pa = payerAddress(), need = await uploadCost(provider, fs.readFileSync(WASM).length);
  const prc = pa ? Number(await retry(() => provider.getAccountRc(pa), 'the mana')) : 0;
  console.log(`\nUpload wallet ${pa || '(no upload-payer.key yet: make one with node deploy.js keygen-payer)'}   mana ${(prc / E8).toFixed(2)}   one upload needs about ${need ? (need / E8).toFixed(2) : '?'} (the test re-upload needs it again)`);
  if (need && pa && prc < 2 * need * 1.25) console.log(`Send the upload wallet about ${Math.ceil((2 * need * 1.25 - prc) / E8)} KOIN more before upgrading (it comes back as mana; you can send the leftover back later).`);
  console.log('Note: tokens on the contract beyond the pools\' books ("extra") stay there: the contract key can not move them. After the upgrade, "extra" also includes amounts providers held back with exit_liquidity and can still claim.');
  const flagsV2 = v.meta.authorizes_call_contract && v.meta.authorizes_upload_contract;
  const ok = code.startsWith('v2') && (flagsV2 || !v.live) && !short && !!pa && (!need || prc >= 2 * need * 1.25);
  console.log(ok ? '\nPREFLIGHT OK' : '\nPREFLIGHT: something needs a look. Send Claude this whole output before upgrading.');
}

// READ-ONLY after the upgrade: the v2 switches, and per pool the fees, the oracle and an exact-output quote (no key needed)
async function status(contract, rpc) {
  if (!isAddr(contract)) throw new Error('Give the contract address: node deploy.js status <contractAddress> [rpc]');
  const provider = new Provider([rpc]);
  const pc = new Contract({ id: contract, abi: ABI, provider }), f = pc.functions;
  const v = await verify(contract, rpc);
  const code = await codeOf(provider, contract, v);
  if (code === 'v1' || code === 'none') { console.log(`\nThis contract is ${code === 'v1' ? 'still running v1' : 'not answering'}: it is not running v2 or later. Nothing else to check.`); return { v2: false }; }
  const owner = (await retry(() => f.get_owner(), 'the owner')).result?.value || '(none)';
  const delay = !!(await retry(() => f.get_upgrade_delay(), 'the delay switch')).result?.value;
  const paused = !!(await retry(() => f.get_paused(), 'pause')).result?.value;
  const up = (await retry(() => f.get_upgrade(), 'the upgrade announcement')).result || {};
  const when = s => new Date(Number(s) * (Number(s) > 1e11 ? 1 : 1000)).toISOString().replace('T', ' ').slice(0, 16) + ' UTC';
  const announced = up.announced_at && up.announced_at !== '0' && !up.cancelled;
  const expired = announced && Number(up.allowed_until || 0) < Date.now();
  console.log(`\nOwner ${owner}\nPaused: ${paused ? 'YES (swaps refused, withdrawals work)' : 'no'}\n48-hour upgrade delay: ${delay ? 'ON (for good)' : 'OFF'}`);
  console.log(`Upgrade announcement: ${!announced ? 'none open' : expired ? `expired (announced ${when(up.announced_at)}, window ended ${when(up.allowed_until)}); no upload is possible. Cancel upgrade tidies it up` : `OPEN since ${when(up.announced_at)}, uploads allowed ${when(up.allowed_from)} to ${when(up.allowed_until)}  <- press Cancel upgrade unless you are upgrading right now`}`);
  const { names, pools } = await poolBooks(provider, contract, owner);
  const nm = id => names[id] || id.slice(0, 8) + '…';
  const rows = [];
  for (const p of pools) {
    const pair = `${nm(p.token_a)}/${nm(p.token_b)}`;
    const o = (await retry(() => f.get_oracle({ token_a: p.token_a, token_b: p.token_b }), 'the oracle')).result || {};
    const want = (BigInt(p.reserve_b || 0) / 1000n).toString(); // 0.1% of the pool's token_b
    let need = '?', back = '?';
    if (want !== '0') {
      try {
        need = (await f.get_quote_in({ token_in: p.token_a, token_out: p.token_b, amount_out: want })).result?.value || '0';
        back = (await f.get_quote({ token_in: p.token_a, token_out: p.token_b, amount_in: need })).result?.value || '0';
      } catch (e) { need = 'error: ' + String(e.message || e).slice(0, 60); }
    }
    const okq = need !== '?' && !String(need).startsWith('error') && BigInt(back) >= BigInt(want);
    const fresh = o.time_s && o.time_s !== '0';
    console.log(`\npool ${pair}  fee ${(Number(p.fee_bps) / 100).toFixed(2)}%  owner cut ${(Number(p.owner_share_bps) / 100).toFixed(0)}% of the fee`);
    console.log(`  oracle: ${fresh ? 'running' : 'not started yet (it starts at the first swap or deposit after the upgrade)'}`);
    console.log(want === '0' ? '  exact-output quote: pool empty, no quote' : `  exact-output quote: to get ${Number(want) / E8} ${nm(p.token_b)} you pay ${String(need).startsWith('error') ? need : Number(need) / E8 + ' ' + nm(p.token_a)}${okq ? '  (checked: that input really buys at least that much)' : '  <- send Claude this output'}`);
    rows.push({ pair, fee_bps: Number(p.fee_bps), owner_share_bps: Number(p.owner_share_bps), oracle: !!fresh, quoteOk: okq });
  }
  console.log(`\n${pools.length} pool(s). Read-only: nothing was sent.`);
  return { v2: true, paused, delay, open: !!announced && !expired, pools: rows };
}

// after the upgrade: the contract key must NOT be able to move pool funds (AB-005), nor make the pool pay mana (AB-023)
async function lockoutTest(contract, rpc) {
  if (!rpc || !/^https?:\/\//.test(rpc)) throw new Error('Give the node: node deploy.js lockout-test <contract> <rpc>');
  const provider = new Provider([rpc]);
  const signer = loadKey(provider, contract);
  const payer = loadPayer(provider, contract);
  const v = await verify(contract, rpc);
  if ((await codeOf(provider, contract, v)) !== 'new') throw new Error('The new code is not live at that address, so this test would really move a satoshi. Nothing was sent.');
  const koin = await koinOf(provider), k = new Contract({ id: koin, abi: TOKEN_ABI, provider, signer });
  const bal = async () => BigInt((await k.functions.balance_of({ owner: contract })).result?.value || 0);
  const owner = (await new Contract({ id: contract, abi: ABI, provider }).functions.get_owner()).result?.value;
  const before = await bal();
  // 1. a transfer of 1 satoshi out of the pool signed by the contract key (the upload wallet pays): authorize() says no
  let why1 = '';
  try {
    const { transaction } = await k.functions.transfer({ from: contract, to: owner, value: '1' }, { rcLimit: '50000000', payer: payer.address, signTransaction: false, sendTransaction: false });
    await signAndSend(provider, transaction, signer, payer);
  } catch (e) { why1 = String(e.message || e).replace(/\s+/g, ' ').slice(0, 160); }
  const after = await bal();
  if (after !== before) { console.log(`FAIL  the contract key MOVED ${before - after} satoshi of KOIN out of the pool. Stop: do not run this again. Send Claude this output.`); process.exitCode = 1; return; }
  // only an authority refusal counts: a mana or network error means the check never ran
  if (!/authoriz|authority/i.test(why1)) { console.log(`INCONCLUSIVE  the transfer was refused for another reason (${why1 || 'not refused, but nothing moved'}). Wait a few minutes and run this again; send Claude the output if it repeats.`); process.exitCode = 1; return; }
  console.log(`PASS  the contract key can NOT move pool funds (${why1})`);
  // 2. a transaction the pool itself would pay for (an owner-only call the contract key can't make anyway): the chain
  // must refuse it before it runs ("has not authorized transaction"), not run it and revert
  const c = new Contract({ id: contract, abi: ABI, provider, signer });
  if (!(await poolCannotPay(provider, c))) { console.log('FAIL  the chain accepted a transaction paid with the pool\'s own mana: the transaction-application flag is not on. Send Claude this output.'); process.exitCode = 1; return; }
  console.log('PASS  the contract key can NOT make the pool pay mana (has not authorized transaction)');
}

// after another announce_upgrade: upload the same build again through the gate (proves later upgrades still work)
async function reupload(contract, rpc) {
  let ok = false;
  try { ok = (await gatedUpload(contract, rpc, 'new', 'reupload')).done; } catch (e) { if (/Nothing was sent|--yes|Give the node/.test(String(e.message))) throw e; console.log(String(e.message || e)); }
  console.log(ok ? '\nPASS  an upgrade through the gate works on this chain. Now press "Cancel upgrade" in the owner panel.' : '\nFAIL  send Claude this output.');
  if (!ok) process.exitCode = 1;
}

main().catch(e => { console.error(e.message || e); process.exit(1); });
