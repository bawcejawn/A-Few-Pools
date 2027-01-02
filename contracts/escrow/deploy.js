// Put the A Few Pools escrow (contracts/escrow, afp-escrow/1) on the chain, once. Run on your PC, in this folder:
//   node deploy.js keygen                      -> makes escrow-contract.key (keep it on your USB stick afterwards)
//   node deploy.js deploy <ownerWallet> <rpc>  -> checks the key is brand-new, prints every setting, and prepares ONE
//                                                 transaction (NOT sent) into escrow-deploy-tx.json: upload this build
//                                                 with all three permission flags on AND initialize (owner, fee wallet,
//                                                 0.15% a side, caps), paid by the owner wallet, signed by the contract key.
//   node deploy.js send <signed file> <rpc>    -> after the Owner page saved escrow-deploy-tx-signed.json: checks the
//                                                 file and the key all over again, adds the contract key's signature,
//                                                 sends it to that node.
//   node deploy.js confirm <file> <rpc>        -> READ-ONLY: reads everything back (code, flags, owner, fees, caps, no
//                                                 allowances, nothing else ever signed by the key).
//   node deploy.js verify <contractAddress> [rpc] -> READ-ONLY: the chain's code fingerprint and flags.
// The key file is escrow-contract.key next to this script, or the path in ESCROW_KEY.
//
// Why one transaction: initialize only works in the upload transaction (AB-163, AB-170), so nobody can get in between.
// Why the settings are fixed below and not typed in (AB-263): a cap of 30 instead of 30.00000000, or a typo in the fee
// wallet, would stay live for at least 24 hours. A change is a reviewed pull request.
// Why the owner wallet pays: its signature proves that somebody holds the owner's key. An owner address with a typo
// could never upgrade, pause or hand over the escrow.
// Why the key must be brand-new (AB-264): a token remembers an allowance the contract's address gave while it was still
// a plain wallet, and that allowance would survive the upload and could move people's deposits. The contract itself
// can't see it. So a key that ever signed anything, or whose address any transaction ever touched, is refused.
// Keep the key afterwards: a later upgrade needs it (together with the owner's 24-hour announcement).
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { Provider, Signer, Contract, Transaction, utils } = require('koilib');

const KEY = process.env.ESCROW_KEY || path.join(__dirname, 'escrow-contract.key');
const TX_DIR = process.env.TX_DIR || __dirname;
const WASM = path.join(__dirname, 'build', 'release', 'escrow.wasm');
const ABI = require('./build/escrow-abi.json');
const E8 = 100000000;
const COMPUTE = 10000000; // compute units allowed for the upload (as contracts/pool/deploy.js)
const FLAGS = { authorizesCallContract: true, authorizesTransactionApplication: true, authorizesUploadContract: true };

const isAddr = a => /^1[1-9A-HJ-NP-Za-km-z]{25,34}$/.test(a || '');
const sha256 = b => crypto.createHash('sha256').update(b).digest('hex');
async function retry(fn, what = 'a read') {
  for (let i = 1; ; i++) { try { return await fn(); } catch (e) { if (i >= 4) throw new Error(`The node kept failing on ${what} (${String(e.message || e).slice(0, 80)}). Nothing was sent. Try again in a minute.`); await new Promise(r => setTimeout(r, 1500 * i)); } }
}
const loadKey = (provider, contract) => {
  if (!fs.existsSync(KEY)) throw new Error(`No key file at ${KEY}. Plug in the USB stick and set ESCROW_KEY to the key file's path. Nothing was sent.`);
  const signer = Signer.fromWif(fs.readFileSync(KEY, 'utf8').trim());
  signer.provider = provider;
  if (contract && signer.address !== contract) throw new Error(`The key in ${KEY} is for ${signer.address}, not ${contract}. Nothing was sent.`);
  return signer;
};
async function uploadCost(provider, bytes) {
  try {
    const r = (await provider.call('chain.get_resource_limits', {})).resource_limit_data;
    return bytes * (Number(r.disk_storage_cost) + Number(r.network_bandwidth_cost)) + COMPUTE * Number(r.compute_bandwidth_cost);
  } catch (e) { return null; }
}
async function getMeta(provider, id) {
  try { const r = await provider.invokeGetContractMetadata(id); if (r && r.value) return r.value; } catch (e) {}
  try { return (await provider.call('contract_meta_store.get_contract_meta', { contract_id: id })).meta || {}; } catch (e) {}
  return (await provider.call('chain.get_contract_meta', { contract_id: id })).meta || {};
}
const hashHex = h => (!h ? '' : /^0x/i.test(String(h)) ? String(h).slice(2) : Buffer.from(String(h), 'base64').toString('hex')).toLowerCase().replace(/^1220/, '');

// ---------- what goes in (AB-263): public, fixed, reviewed ----------
const MAINNET = 'EiBZK_GGVP0H_fXVAM3j6EAuz3-B-l3ejxRSewi7qIBfSA==';
const TOKENS = [ // the coins people will mostly deposit; the key may have no allowance on any of them. list: false = the bridged
                 // coins have no "list allowances" read (checked on chain 2026-12-21)
  { sym: 'KOIN', id: '19GYjDBVXU7keLbYvMLazsGQn3GTWHjHkK' },
  { sym: 'vUSDT', id: '12VoHz41a4HtfiyhTWbg9RXqGMRbYk6pXh', list: false },
  { sym: 'vUSDC', id: '1N8iYrYEJdCVK1rhbqv3qZUzHcpoeKmFnj', list: false },
  { sym: 'vETH', id: '1Tf1QKv3gVYLjq34yURSHw5ErTYbFjqTG', list: false },
];
const SPENDERS = [ // contracts a site user normally approves, plus our own wallets
  '17JXKTCKbhAemkUnU7414frEXBj2X6DebR', // the pool
  '1JdWbd5SrK4rkmqNABubLr4q8JPbpq5vhJ', // the old escrow
  '175Wqv9SybhhC4j27wRYqFGRHmQ3k153Ch', // Baskets
  '1AWBxG97KSXZmeYKRTX8LnCRY9g3R8wjSU', // owner wallet
  '17sSArs9dkLDbDjt9Vj3vjKz3Uw3o7pvQJ', // fee wallet
];
const USED_WALLET = '1AWBxG97KSXZmeYKRTX8LnCRY9g3R8wjSU'; // the owner wallet: has a history on every node that keeps them
const SETTINGS = {
  fee_to: '17sSArs9dkLDbDjt9Vj3vjKz3Uw3o7pvQJ', // the site's fee wallet (js/pools-config.js feeTo; a test keeps them the same)
  fee_bps: 15,                                  // 0.15% of each side
  caps: [                                       // at most 30 of these a side, in base units (8 decimals); others have no cap
    { token: '12VoHz41a4HtfiyhTWbg9RXqGMRbYk6pXh', cap: '3000000000' },
    { token: '1N8iYrYEJdCVK1rhbqv3qZUzHcpoeKmFnj', cap: '3000000000' },
  ],
};
const SECOND = { 'https://api.koinos.io': 'https://api.koinosblocks.com', 'https://api.koinosblocks.com': 'https://api.koinos.io' };
const UNIT = 10n ** 8n;
const amount = (v) => `${BigInt(v) / UNIT}.${String(BigInt(v) % UNIT).padStart(8, '0')}`;
const symOf = (id) => (TOKENS.find((t) => t.id === id) || { sym: id }).sym;
const settingLines = (s) => [
  `Fee wallet        ${s.fee_to || '(none)'}`,
  `Fee               ${Number(s.fee_bps || 0) / 100}% of each side, inside the take`,
  ...(s.caps || []).map((c) => `Fee cap           ${symOf(c.token)}: at most ${amount(c.cap || 0)} a side  (${c.cap || 0} base units, ${c.token})`),
  'Other tokens      no cap',
];
const plainSettings = (s) => JSON.stringify([s && s.fee_to || '', Number(s && s.fee_bps || 0), (s && s.caps || []).map((c) => [c.token, String(c.cap || 0)])]);

/**
 * AB-264: why this address may not become the escrow, [] = brand-new. Nothing may ever have touched it (account history,
 * on two nodes on mainnet), it never signed as payer or payee (nonce 0), and it gave no allowance on the main tokens.
 * A read that fails is a reason too. except: the ids of transactions that are ours (confirm: the set-up itself).
 */
async function freshProblems(provider, id, rpc, { tokens = TOKENS, except = [] } = {}) {
  const mainnet = (await retry(() => provider.getChainId(), 'the network id')) === MAINNET;
  const bad = [];
  const nodes = [[rpc, provider]];
  if (mainnet) { const other = SECOND[String(rpc).replace(/\/+$/, '')] || 'https://api.koinos.io'; nodes.push([other, new Provider([other])]); }
  for (const [name, p] of nodes) {
    let nonce; try { nonce = Number(await retry(() => p.getNonce(id), 'the key\'s transaction count')); } catch (e) { nonce = NaN; }
    if (Number.isNaN(nonce)) bad.push(`could not read from ${name} how many transactions the key sent`);
    else if (nonce !== 0) bad.push(`the key already sent ${nonce} transaction(s) (${name})`);
    try {
      // irreversible: false = the newest blocks count too
      const ask = (address) => p.call('account_history.get_account_history', { address, seq_num: '0', limit: 10, ascending: true, irreversible: false });
      const r = await (mainnet ? retry(() => ask(id), 'the address history') : ask(id)); // test nodes often keep none
      if (!r || typeof r !== 'object') throw new Error('no answer');
      // an empty answer means "never used" only from a node that does keep histories: ask it about a wallet that has one
      if (mainnet && !((await retry(() => ask(USED_WALLET), 'a known history') || {}).values || []).length) throw new Error('no histories here');
      const ids = (r.values || []).map((v) => (v.trx && v.trx.transaction && v.trx.transaction.id) || 'a block');
      const others = ids.filter((x) => !except.includes(x));
      if (others.length) bad.push(`the address was already used: ${others.slice(0, 3).join(', ')}${others.length > 3 ? '…' : ''} (${name})`);
    } catch (e) {
      if (mainnet) bad.push(`could not read the address history from ${name}`);
      else console.log('note: this test node keeps no address history, so only the transaction count and the allowances are checked');
    }
  }
  for (const t of tokens) {
    const c = new Contract({ id: t.id, abi: utils.tokenAbi, provider });
    try {
      let open = [];
      if (t.list !== false) {
        const r = (await retry(() => c.functions.getAllowances({ owner: id, limit: 10 }), `the ${t.sym} allowances`)).result || {};
        open = (r.allowances || []).filter((x) => BigInt(x.value || 0) > 0n).map((x) => x.spender);
      } else { // this token can't list allowances: ask about each known spender (any other one shows in the history above)
        for (const spender of SPENDERS) {
          const r = (await retry(() => c.functions.allowance({ owner: id, spender }), `a ${t.sym} allowance`)).result || {};
          if (BigInt(r.value || 0) > 0n) open.push(spender);
        }
      }
      if (open.length) bad.push(`the address lets ${open.join(', ')} move its ${t.sym}`);
    } catch (e) { bad.push(`could not read the ${t.sym} allowances of the address`); }
  }
  return bad;
}
/** On mainnet: the capped tokens really are those tokens with 8 decimals (a cap is in base units). */
async function capProblems(provider) {
  const bad = [];
  for (const { token } of SETTINGS.caps) {
    try {
      const c = new Contract({ id: token, abi: utils.tokenAbi, provider });
      const dec = Number(((await retry(() => c.functions.decimals(), 'a token\'s decimals')).result || {}).value || 0);
      if (dec !== 8) bad.push(`${symOf(token)} (${token}) says it has ${dec} decimals, not 8`);
    } catch (e) { bad.push(`could not read ${symOf(token)} (${token})`); }
  }
  return bad;
}

// code at <id>: by its fingerprint, or (a node that can't show fingerprints) by whether the address answers at all
async function hasCode(provider, id, v) {
  if (v && v.live) return true;
  try { await new Contract({ id, abi: ABI, provider }).functions.get_info(); return true; } catch (e) { return false; }
}
// the exact operations of the set-up transaction: the upload of this build with all three flags on, then initialize
async function setupOps(provider, signer, owner) {
  const bytecode = fs.readFileSync(WASM);
  const c = new Contract({ id: signer.address, abi: ABI, provider, signer, bytecode });
  return [
    (await c.deploy({ abi: JSON.stringify(ABI), ...FLAGS, onlyOperation: true })).operation,
    (await c.functions.initialize({ owner, settings: SETTINGS }, { onlyOperation: true })).operation,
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

// AB-322: on the main network only after the audit cleared this build (js/prepared-upload.js ESCROW_CLEARED). Rehearsals on a
// local chain go on; an unreadable network id counts as the main network. (cleared: for tests)
async function mustBeCleared(provider, cleared = require('../../js/prepared-upload.js').ESCROW_CLEARED) {
  if (/^[0-9a-f]{64}$/.test(cleared) && cleared === sha256(fs.readFileSync(WASM))) return; // exactly the cleared build
  let id = ''; try { id = String(await retry(() => provider.getChainId(), 'the network id') || ''); } catch (e) {}
  if (!/^[A-Za-z0-9_=-]{44,52}$/.test(id) || id.replace(/=+$/, '') === MAINNET.replace(/=+$/, '')) throw new Error('This escrow build is not cleared for upload. Nothing was prepared or sent.');
}
async function deploy(owner, rpc, { tokens, cleared } = {}) {
  if (!isAddr(owner)) throw new Error('Give the owner wallet (it also pays): node deploy.js deploy <ownerWallet> <rpc>');
  if (!rpc || !/^https?:\/\//.test(rpc)) throw new Error('Give the node explicitly: node deploy.js deploy <ownerWallet> https://api.koinos.io');
  const provider = new Provider([rpc]);
  const signer = loadKey(provider);
  if (owner === signer.address) throw new Error('The owner must be a wallet, never the contract itself. Nothing was prepared.');
  if (owner === SETTINGS.fee_to) throw new Error('The owner must not be the fee wallet. Nothing was prepared.');
  await mustBeCleared(provider, cleared);
  const bytecode = fs.readFileSync(WASM), wasm = sha256(bytecode);
  console.log(['', `Escrow contract   ${signer.address}`, `Code fingerprint  ${wasm}`, `Owner (pays)      ${owner}`, ...settingLines(SETTINGS), ''].join('\n'));
  // only onto an empty address
  const v = await verify(signer.address, rpc);
  if (await hasCode(provider, signer.address, v)) throw new Error('There is already code at this address. deploy is only for a brand-new contract. Nothing was prepared.');
  const mainnet = (await retry(() => provider.getChainId(), 'the network id')) === MAINNET;
  const why = [...await freshProblems(provider, signer.address, rpc, { tokens }), ...(mainnet ? await capProblems(provider) : [])];
  if (why.length) throw new Error(`Not safe to upload with this key: ${why.join('; ')}. If the key was used before, make a new one (node deploy.js keygen in an empty folder). Nothing was prepared.`);
  console.log('Key check         brand-new: never sent anything, no history, no allowances');
  const rc = Number(await retry(() => provider.getAccountRc(owner), 'the owner\'s mana')), need = await uploadCost(provider, bytecode.length);
  console.log(`Owner wallet mana ${(rc / E8).toFixed(2)} KOIN${need ? `   this needs about ${(need / E8).toFixed(2)}` : ''}`);
  if (need && rc < need * 1.25) throw new Error(`Not enough mana on the owner wallet (has ${(rc / E8).toFixed(2)}, needs about ${(need * 1.25 / E8).toFixed(2)} with a margin). Nothing was prepared.`);
  const rcLimit = String(Math.floor(need ? Math.min(rc * 0.95, need * 1.5) : rc * 0.95));
  const tx = new Transaction({ provider, signer, options: { payer: owner, rcLimit } });
  for (const op of await setupOps(provider, signer, owner)) await tx.pushOperation(op);
  await tx.prepare();
  const t = tx.transaction;
  if (t.header.payer !== owner) throw new Error('The prepared transaction is not paid by the owner wallet. Nothing was prepared.');
  await signer.signTransaction(t);
  const file = path.join(TX_DIR, 'escrow-deploy-tx.json');
  fs.writeFileSync(file, JSON.stringify({ what: 'escrow-deploy', contract: signer.address, owner, settings: SETTINGS, rpc, wasm_sha256: wasm, created: new Date().toISOString(), transaction: t }));
  console.log(`\nPrepared (NOT sent): ${file}
  transaction id    ${t.id}
It is signed by the contract key only. Next:
  1. Open owner.html on afewpools.com with the owner wallet in Kondor.
  2. Press "Send prepared escrow setup", choose ${path.basename(file)}, check the fingerprint, approve in Kondor.
  3. Then:  node deploy.js confirm ${path.basename(file)} ${rpc}
     (If the page saved escrow-deploy-tx-signed.json in your Downloads instead of sending, run
      node deploy.js send <that file> ${rpc}   and then confirm on that file.)
If the owner wallet sends any other transaction first, this file goes stale: just run this command again.`);
  return file;
}

// Kondor re-made the header while signing (new id): check the file is still exactly our set-up transaction, keep only
// the owner's signature, add the contract key's on the final id, send it.
async function sendSigned(file, rpc, { tokens, cleared } = {}) {
  if (!file || !rpc || !/^https?:\/\//.test(rpc)) throw new Error('Give the signed file and the node: node deploy.js send <signed file> https://api.koinos.io');
  const p = fs.existsSync(file) ? file : path.join(TX_DIR, file);
  if (!fs.existsSync(p)) throw new Error(`No file ${file} here. Nothing was sent.`);
  let f = null; try { f = JSON.parse(fs.readFileSync(p, 'utf8')); } catch (e) {}
  const t = f && f.transaction, no = m => { throw new Error(m + ' Nothing was sent.'); };
  if (!t || !t.header || !Array.isArray(t.operations) || !t.id || f.what !== 'escrow-deploy') no(`${file} is not a signed escrow set-up file.`);
  if (!isAddr(f.contract) || !isAddr(f.owner) || f.owner === f.contract) no('The file does not name the contract and a separate owner.');
  if (plainSettings(f.settings) !== plainSettings(SETTINGS)) no('The file names other fee settings than this script.');
  const provider = new Provider([rpc]);
  const signer = loadKey(provider, f.contract);
  await mustBeCleared(provider, cleared);
  const h = t.header, local = sha256(fs.readFileSync(WASM));
  if (f.wasm_sha256 !== local) no('The file names other code than this build.');
  if (h.payer !== f.owner || (h.payee && h.payee !== f.owner)) no('The file is not paid by the owner wallet.');
  const ops = JSON.parse(JSON.stringify(await setupOps(provider, signer, f.owner)));
  if (JSON.stringify(t.operations) !== JSON.stringify(ops)) no('The file\'s operations are not exactly the upload of this build with the three flags on plus initialize with this owner and these fee settings.');
  if (h.chain_id !== await retry(() => provider.getChainId(), 'the network id')) no('The file is for another network than this node.');
  if (h.nonce !== await retry(() => provider.getNextNonce(f.owner), 'the owner\'s transaction count')) no('The file is out of date (the owner wallet sent something since). Prepare it again.');
  const rc = Number(h.rc_limit || 0), have = Number(await retry(() => provider.getAccountRc(f.owner), 'the owner\'s mana'));
  if (!(rc > 0) || rc > have) no(`The mana limit (${(rc / E8).toFixed(2)} KOIN) is not within the owner wallet's mana (${(have / E8).toFixed(2)} KOIN).`);
  const need = await uploadCost(provider, fs.statSync(WASM).size);
  if (need && rc < need / 2) no(`The mana limit Kondor set (${(rc / E8).toFixed(2)} KOIN) is too low for this upload.`);
  if (await hasCode(provider, f.contract, await verify(f.contract, rpc))) no('There is already code at this address.');
  const why = await freshProblems(provider, f.contract, rpc, { tokens });
  if (why.length) no(`Not safe to upload with this key: ${why.join('; ')}.`);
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
  console.log(`Sending (checked): escrow upload of ${f.contract}, paid by ${f.owner}, mana limit ${(rc / E8).toFixed(2)} KOIN, id ${tx.id}`);
  const { transaction, receipt } = await provider.sendTransaction(tx, true);
  fs.writeFileSync(p, JSON.stringify({ ...f, sent: new Date().toISOString(), transaction: tx }));
  try { await transaction.wait('byBlock', 120000); } catch (e) { console.log('note: no block seen yet; confirm will tell'); }
  if (receipt && receipt.reverted) { console.log('FAIL  the chain refused it (reverted). Send Claude this output.'); process.exitCode = 1; return; }
  console.log(settingLines(SETTINGS).join('\n'));
  console.log(`\nSent. Now run:  node deploy.js confirm "${p}" ${rpc}`);
}

// READ-ONLY: reads everything back and compares it with this script (not with what the file claims)
async function confirm(file, rpc, { tokens } = {}) {
  if (!file || !rpc) throw new Error('Give the file and the node: node deploy.js confirm escrow-deploy-tx-signed.json https://api.koinos.io');
  const p = fs.existsSync(file) ? file : path.join(TX_DIR, file);
  if (!fs.existsSync(p)) throw new Error(`No file ${file} here.`);
  const f = JSON.parse(fs.readFileSync(p, 'utf8'));
  if (f.what !== 'escrow-deploy' || !isAddr(f.contract) || !isAddr(f.owner)) throw new Error(`${file} is not an escrow set-up file from this script.`);
  const provider = new Provider([rpc]);
  const v = await verify(f.contract, rpc);
  const c = new Contract({ id: f.contract, abi: ABI, provider });
  const read = async (fn) => { try { return (await c.functions[fn]({})).result || {}; } catch (e) { return null; } };
  const [info, owner, pending, guardian, settings, up] = [await read('get_info'), await read('get_owner'), await read('get_pending_owner'), await read('get_guardian'), await read('get_settings'), await read('get_upgrade')];
  const cur = (settings && settings.current) || null;
  const m = v.meta || {};
  const fresh = await freshProblems(provider, f.contract, rpc, { tokens, except: [f.transaction && f.transaction.id] });
  if (cur) console.log(['', 'Read back from the chain:', `Owner             ${(owner && owner.value) || '(none)'}`, ...settingLines(cur), ''].join('\n'));
  const lines = [
    [v.live ? v.live === v.local : null, 'the contract runs this build'],
    [v.live ? !!(m.authorizes_call_contract && m.authorizes_transaction_application && m.authorizes_upload_contract) : null, 'all three permission flags on (new code needs the owner\'s 24-hour announcement too)'],
    [!!info && info.template === 'afp-escrow/1' && !info.paused, 'it answers as afp-escrow/1 and is not paused'],
    [!!owner && owner.value === f.owner, 'the owner is ' + f.owner],
    [!!pending && !pending.value && !!guardian && !guardian.value, 'no handover and no guardian yet'],
    [!!cur && plainSettings(cur) === plainSettings(SETTINGS), 'the fee wallet, fee and caps are exactly the published ones'],
    [!!settings && !Number(settings.effective_at || 0), 'no fee change is waiting'],
    [!!up && !Number(up.announced_at || 0), 'no upgrade is announced'],
    [!fresh.length, fresh.length ? `nothing else ever touched this address: ${fresh.join('; ')}. A deal or a transfer made by somebody else right after the set-up shows here too and can be harmless: Claude reads each transaction first`
      : 'nothing else ever touched this address, and no allowance is open'],
  ];
  for (const [ok, what] of lines) console.log(`${ok === true ? 'ok  ' : ok === null ? '??  ' : 'FAIL'}  ${what}`);
  if (lines.every(([ok]) => ok === true)) console.log(`\nCONFIRMED  the escrow is live at ${f.contract}. Send Claude this output. The site uses it only after a pull request names this address. Keep the key offline (USB stick): a later upgrade needs it.`);
  else if (lines.every(([ok]) => ok !== false)) { console.log('\nINCONCLUSIVE  this node cannot show the code. Run confirm again with https://api.koinos.io'); process.exitCode = 2; }
  else { console.log('\nNOT CONFIRMED  see the lines above. Do not use this escrow. Send Claude this output.'); process.exitCode = 1; }
  return lines.every(([ok]) => ok === true);
}

async function main() {
  const [cmd, a, b] = process.argv.slice(2);
  if (cmd === 'keygen') {
    if (fs.existsSync(KEY)) throw new Error(`${KEY} already exists. Not overwriting it.`);
    const wif = utils.bitcoinEncode(crypto.randomBytes(32), 'private', true);
    fs.writeFileSync(KEY, wif, { mode: 0o600 });
    console.log(`Escrow contract address: ${Signer.fromWif(wif).getAddress()}\nKey saved to ${KEY}. Do NOT send KOIN or tokens to that address: the owner wallet pays the mana, and one incoming transfer already makes this key unusable for the escrow (it must be brand-new).`);
    return;
  }
  if (cmd === 'deploy') return deploy(a, b);
  if (cmd === 'send') return sendSigned(a, b);
  if (cmd === 'confirm') return confirm(a, b);
  if (cmd === 'verify') return verify(a, b || process.env.KOINOS_RPC || 'https://api.koinos.io');
  console.log('Usage: node deploy.js keygen | deploy <ownerWallet> <rpc> | send <signed file> <rpc> | confirm <file> <rpc> | verify <contract> [rpc]');
}
if (require.main === module) main().catch(e => { console.error(e.message || e); process.exit(1); });
module.exports = { setupOps, freshProblems, deploy, sendSigned, confirm, settingLines, FLAGS, SETTINGS, SPENDERS, TOKENS };
