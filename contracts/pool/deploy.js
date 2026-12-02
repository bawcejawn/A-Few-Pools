// Deploy the pool contract and hand it to the owner/admin wallet. Run on your PC:
//   node deploy.js keygen                      -> makes pool-contract.key (keep it on your USB afterwards)
//   node deploy.js deploy <ownerAddress> [rpc] -> uploads build/release/pool.wasm and calls initialize(owner)
//   node deploy.js init <ownerAddress> [rpc]   -> only the initialize step (if the upload went through but initialize didn't)
//   node deploy.js verify <contractAddress> [rpc] -> READ-ONLY: compares the chain's code and permission flags with build/
//   node deploy.js upgrade <contractAddress> <rpc> --yes -> uploads build/release/pool.wasm (v2) to the existing contract,
//                                                 with the v2 permission flags on (see Pool.ts). Needs the contract key.
// The key file is pool-contract.key next to this script, or the path in the POOL_KEY environment variable.
// The contract key pays its own mana for these two steps (send it ~50-100 KOIN first). After that it is only
// needed to upgrade the contract, so move pool-contract.key to the USB stick and delete it from the PC.
// Pool creation and everything else is done by the owner/admin wallet from the pools page.
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { Provider, Signer, Contract, utils } = require('koilib');

const KEY = process.env.POOL_KEY || path.join(__dirname, 'pool-contract.key');
const WASM = path.join(__dirname, 'build', 'release', 'pool.wasm');
const ABI = require('./build/pool-abi.json');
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
    console.log(`Contract address: ${Signer.fromWif(wif).getAddress()}\nKey saved to ${KEY}. Send ~50-100 KOIN to that address for mana, then run deploy.`);
    return;
  }
  if (cmd === 'verify') return verify(owner, rpc);
  if (cmd === 'upgrade') return upgrade(owner, rpc);
  if (cmd !== 'deploy' && cmd !== 'init') { console.log('Usage: node deploy.js keygen | deploy <ownerAddress> [rpc] | init <ownerAddress> [rpc] | verify <contract> [rpc] | upgrade <contract> <rpc> --yes'); return; }
  if (!/^1[1-9A-HJ-NP-Za-km-z]{25,34}$/.test(owner || '')) throw new Error('Give the owner/admin wallet address: node deploy.js deploy <ownerAddress>');
  const provider = new Provider([rpc]);
  const signer = Signer.fromWif(fs.readFileSync(KEY, 'utf8').trim());
  signer.provider = provider;
  const bytecode = fs.readFileSync(WASM);
  console.log(`Contract ${signer.address}\nwasm sha256 ${crypto.createHash('sha256').update(bytecode).digest('hex')}\nOwner will be ${owner}`);
  const c = new Contract({ id: signer.address, abi: ABI, provider, signer, bytecode });
  const ownerNow = async () => { try { return (await c.functions.get_owner()).result?.value || ''; } catch { return ''; } };
  if (cmd === 'deploy') {
    const rc = Number(await provider.getAccountRc(signer.address));
    console.log(`Mana available: ${(rc / 1e8).toFixed(2)} KOIN`);
    if (rc < Number(process.env.MIN_MANA_KOIN || 100) * 1e8) throw new Error('The contract address needs more mana for the upload: send it ~500 KOIN (it comes back as mana; you can send the leftover KOIN back later).');
    const limit = String(Math.floor(rc * 0.95)); // a ~65 KB upload uses a lot of mana once; it recharges
    const dep = await c.deploy({ abi: JSON.stringify(ABI), authorizesCallContract: false, authorizesTransactionApplication: false, authorizesUploadContract: false, rcLimit: limit });
    console.log('Upload sent', dep.transaction.id);
    await dep.transaction.wait('byBlock', 120000);
    console.log('Upload is in a block.');
  }
  const cur = await ownerNow();
  if (cur && cur !== owner) throw new Error(`Already initialized with a different owner: ${cur}`);
  if (!cur) {
    // Right after the upload, a node can still count the upload's mana as pending ("insufficient pending
    // account resources"). Nothing is sent when that happens, so wait and try again.
    for (let i = 1; ; i++) {
      try {
        const left = Number(await provider.getAccountRc(signer.address));
        console.log(`Mana left for initialize: ${(left / 1e8).toFixed(2)} KOIN`);
        const init = await c.functions.initialize({ owner }, { rcLimit: String(Math.floor(Math.min(left * 0.9, 2e8))) });
        console.log('Initialize sent', init.transaction.id);
        await init.transaction.wait('byBlock', 120000);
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
  console.log(`\nDone. Pool contract ${signer.address} is owned by ${owner}.\nSend me the contract address so the pools page switches on, then move pool-contract.key to your USB stick.`);
}
// READ-ONLY: what is live at <contract>, compared with the local build
async function verify(contract, rpc) {
  if (!/^1[1-9A-HJ-NP-Za-km-z]{25,34}$/.test(contract || '')) throw new Error('Give the contract address: node deploy.js verify <contractAddress> [rpc]');
  const provider = new Provider([rpc]);
  const m = (await getMeta(provider, {contract_id: contract })).meta || {};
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

// Upload the v2 build to the EXISTING contract address with the v2 flags on. After this, the contract key can no
// longer move the pool's tokens, and any later upload needs an owner announcement first (at once while the 48-hour
// delay is off; 48 hours earlier once the owner has switched it on with enable_upgrade_delay).
async function upgrade(contract, rpc) {
  if (!process.argv.includes('--yes')) throw new Error('Add --yes to confirm: node deploy.js upgrade <contractAddress> <rpc> --yes');
  if (!rpc || !/^https?:\/\//.test(rpc)) throw new Error('Give the node explicitly (Harbinger first, then mainnet): node deploy.js upgrade <contract> <rpc> --yes');
  const provider = new Provider([rpc]);
  const signer = Signer.fromWif(fs.readFileSync(KEY, 'utf8').trim());
  signer.provider = provider;
  if (signer.address !== contract) throw new Error(`The key in ${KEY} is for ${signer.address}, not ${contract}. Nothing was sent.`);
  const bytecode = fs.readFileSync(WASM);
  const before = await verify(contract, rpc);
  if (before.live === before.local) { console.log('That contract already runs this build. Nothing to do.'); return; }
  const owner = (await new Contract({ id: contract, abi: ABI, provider }).functions.get_owner()).result?.value;
  console.log(`Owner ${owner}. Uploading v2 (${bytecode.length} bytes) with authorize on...`);
  const rc = Number(await provider.getAccountRc(signer.address));
  console.log(`Mana available: ${(rc / 1e8).toFixed(2)} KOIN`);
  const c = new Contract({ id: contract, abi: ABI, provider, signer, bytecode });
  const dep = await c.deploy({ abi: JSON.stringify(ABI), authorizesCallContract: true, authorizesTransactionApplication: false, authorizesUploadContract: true, rcLimit: String(Math.floor(rc * 0.95)) });
  console.log('Upload sent', dep.transaction.id);
  await dep.transaction.wait('byBlock', 120000);
  const after = await verify(contract, rpc);
  if (after.live !== after.local || !after.meta.authorizes_call_contract || !after.meta.authorizes_upload_contract) throw new Error('The chain does not show the new code and flags yet. Run verify again in a minute.');
  const ownerAfter = (await c.functions.get_owner()).result?.value;
  if (ownerAfter !== owner) throw new Error(`Owner changed?! before ${owner}, after ${ownerAfter}`);
  console.log(`\nDone: v2 is live at ${contract}, owner unchanged, flags on. Put the contract key back on the USB stick.`);
}

main().catch(e => { console.error(e.message || e); process.exit(1); });
