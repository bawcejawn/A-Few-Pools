// Deploy the pool contract and hand it to the owner/admin wallet. Run on your PC:
//   node deploy.js keygen                      -> makes pool-contract.key (keep it on your USB afterwards)
//   node deploy.js deploy <ownerAddress> [rpc] -> uploads build/release/pool.wasm and calls initialize(owner)
//   node deploy.js init <ownerAddress> [rpc]   -> only the initialize step (if the upload went through but initialize didn't)
// The contract key pays its own mana for these two steps (send it ~50-100 KOIN first). After that it is only
// needed to upgrade the contract, so move pool-contract.key to the USB stick and delete it from the PC.
// Pool creation and everything else is done by the owner/admin wallet from the pools page.
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { Provider, Signer, Contract, utils } = require('koilib');

const KEY = path.join(__dirname, 'pool-contract.key');
const WASM = path.join(__dirname, 'build', 'release', 'pool.wasm');
const ABI = require('./build/pool-abi.json');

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
  if (cmd !== 'deploy' && cmd !== 'init') { console.log('Usage: node deploy.js keygen | deploy <ownerAddress> [rpc] | init <ownerAddress> [rpc]'); return; }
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
main().catch(e => { console.error(e.message || e); process.exit(1); });
