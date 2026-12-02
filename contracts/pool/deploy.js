// Deploy the pool contract and hand it to the owner/admin wallet. Run on your PC:
//   node deploy.js keygen                      -> makes pool-contract.key (keep it on your USB afterwards)
//   node deploy.js deploy <ownerAddress> [rpc] -> uploads build/release/pool.wasm and calls initialize(owner)
//   node deploy.js init <ownerAddress> [rpc]   -> only the initialize step (if the upload went through but initialize didn't)
//   node deploy.js verify <contractAddress> [rpc] -> READ-ONLY: compares the chain's code and permission flags with build/
//   node deploy.js preflight <contractAddress> [rpc] -> READ-ONLY, before the upgrade: live code, owner, the contract's
//                                                 tokens against the pools' books, and the mana the upload needs
//   node deploy.js upgrade <contractAddress> <rpc> --yes -> uploads build/release/pool.wasm (v2) to the existing contract,
//                                                 with the v2 permission flags on (see Pool.ts). Needs the contract key.
//   node deploy.js lockout-test <contractAddress> <rpc> -> after the upgrade: the contract key tries to move 1 satoshi of
//                                                 KOIN out of the pool; v2 must refuse it. Needs the contract key.
//   node deploy.js reupload <contractAddress> <rpc> --yes -> after the owner's announce_upgrade: uploads the same v2
//                                                 again through the new upload gate (proves later upgrades work)
//   node deploy.js status <contractAddress> [rpc] -> READ-ONLY, after the upgrade: pause, 48-hour delay, any open upgrade
//                                                 announcement, and per pool the fees, whether the price oracle runs and an exact-output quote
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
// today's mainnet code (v1), kept in the repo so the upgrade refuses to run over anything else
const V1_SHA = crypto.createHash('sha256').update(fs.readFileSync(path.join(__dirname, '..', '..', 'integration', 'fixtures', 'pool-v1.wasm'))).digest('hex');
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
// which code runs at <contract>: by its fingerprint, or (on a node that cannot show fingerprints) by what it answers
async function codeOf(provider, contract, v) {
  if (v.live) return v.live === v.local ? 'v2' : v.live === V1_SHA ? 'v1' : 'other';
  const c = new Contract({ id: contract, abi: ABI, provider });
  try { await c.functions.get_upgrade_delay(); return 'v2'; } catch (e) {}
  try { await c.functions.get_owner(); console.log('note: this node cannot show code fingerprints; identified by what the contract answers'); return 'v1'; } catch (e) { return 'none'; }
}
// stop before an upload the contract's mana cannot pay for (nothing is sent)
async function manaCheck(provider, contract, bytes) {
  const rc = Number(await provider.getAccountRc(contract)), need = await uploadCost(provider, bytes);
  console.log(`Mana available: ${(rc / E8).toFixed(2)} KOIN${need ? `   this upload needs about ${(need / E8).toFixed(2)}` : ''}`);
  if (need && rc < need * 1.25) throw new Error(`Not enough mana on the contract for this upload (has ${(rc / E8).toFixed(2)}, needs about ${(need * 1.25 / E8).toFixed(2)} with a margin). Nothing was sent. Wait a day for mana to recharge and try again.`);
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
    console.log(`Contract address: ${Signer.fromWif(wif).getAddress()}\nKey saved to ${KEY}. Send ~50-100 KOIN to that address for mana, then run deploy.`);
    return;
  }
  if (cmd === 'verify') return verify(owner, rpc);
  if (cmd === 'upgrade') return upgrade(owner, rpc);
  if (cmd === 'preflight') return preflight(owner, rpc);
  if (cmd === 'lockout-test') return lockoutTest(owner, rpc);
  if (cmd === 'reupload') return reupload(owner, rpc);
  if (cmd === 'status') return status(owner, rpc);
  if (cmd !== 'deploy' && cmd !== 'init') { console.log('Usage: node deploy.js keygen | deploy <ownerAddress> [rpc] | init <ownerAddress> [rpc] | verify <contract> [rpc] | preflight <contract> [rpc] | upgrade <contract> <rpc> --yes | lockout-test <contract> <rpc> | reupload <contract> <rpc> --yes | status <contract> [rpc]'); return; }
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

// Upload the v2 build to the EXISTING contract address with the v2 flags on. After this, the contract key can no
// longer move the pool's tokens, and any later upload needs an owner announcement first (at once while the 48-hour
// delay is off; 48 hours earlier once the owner has switched it on with enable_upgrade_delay).
async function upgrade(contract, rpc) {
  if (!process.argv.includes('--yes')) throw new Error('Add --yes to confirm: node deploy.js upgrade <contractAddress> <rpc> --yes');
  if (!rpc || !/^https?:\/\//.test(rpc)) throw new Error('Give the node explicitly (Harbinger first, then mainnet): node deploy.js upgrade <contract> <rpc> --yes');
  const provider = new Provider([rpc]);
  const signer = loadKey(provider, contract);
  const bytecode = fs.readFileSync(WASM);
  const before = await verify(contract, rpc);
  const code = await codeOf(provider, contract, before);
  if (code === 'v2') { console.log('That contract already runs this build. Nothing to do.'); return; }
  if (code !== 'v1') throw new Error('The live code is not the v1 build this upgrade was tested from. Nothing was sent. Send Claude this output.');
  if (before.meta.authorizes_call_contract || before.meta.authorizes_upload_contract) throw new Error('The permission flags are already on, which v1 never had. Nothing was sent. Send Claude this output.');
  const owner = (await new Contract({ id: contract, abi: ABI, provider }).functions.get_owner()).result?.value;
  console.log(`Owner ${owner}. Uploading v2 (${bytecode.length} bytes) with authorize on...`);
  const rc = await manaCheck(provider, contract, bytecode.length);
  const c = new Contract({ id: contract, abi: ABI, provider, signer, bytecode });
  const dep = await c.deploy({ abi: JSON.stringify(ABI), authorizesCallContract: true, authorizesTransactionApplication: false, authorizesUploadContract: true, rcLimit: String(Math.floor(rc * 0.95)) });
  console.log('Upload sent', dep.transaction.id);
  await dep.transaction.wait('byBlock', 120000);
  const after = await verify(contract, rpc);
  if (after.live ? (after.live !== after.local || !after.meta.authorizes_call_contract || !after.meta.authorizes_upload_contract) : (await codeOf(provider, contract, after)) !== 'v2') throw new Error('The chain does not show the new code and flags yet. Run verify again in a minute.');
  const ownerAfter = (await c.functions.get_owner()).result?.value;
  if (ownerAfter !== owner) throw new Error(`Owner changed?! before ${owner}, after ${ownerAfter}`);
  console.log(`\nDone: v2 is live at ${contract}, owner unchanged, flags on.\nNext (key still plugged in): node deploy.js lockout-test ${contract} ${rpc}`);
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
  const code = { v2: 'v2 (already upgraded)', v1: 'v1 (today\'s code: ready to upgrade)' }[await codeOf(provider, contract, v)] || 'UNKNOWN';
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
  const koin = await koinOf(provider);
  const koinHeld = Number(BigInt((await retry(() => new Contract({ id: koin, abi: TOKEN_ABI, provider }).functions.balance_of({ owner: contract }), 'the KOIN balance')).result?.value || 0));
  const rc = Number(await retry(() => provider.getAccountRc(contract), 'the mana')), need = await uploadCost(provider, fs.readFileSync(WASM).length);
  console.log(`\nContract KOIN ${(koinHeld / E8).toFixed(2)}   mana ${(rc / E8).toFixed(2)}   one v2 upload needs about ${need ? (need / E8).toFixed(2) : '?'} (the test re-upload needs it again)`);
  if (need && books[koin] && rc - 2 * need < Number(books[koin])) console.log(`Note: the pools' KOIN (${(Number(books[koin]) / E8).toFixed(2)}) is more than the mana left after both uploads, so a very large KOIN withdrawal or swap may have to wait a few days for mana. Nothing is lost.`);
  if (need) console.log(`After both uploads the pool can pay out about ${(Math.max(0, rc - 2 * need) / E8).toFixed(2)} KOIN until its mana recharges (fully in about 5 days).`);
  console.log('Note: KOIN or tokens on the contract beyond the pools\' books ("extra") stay there for good after v2: the contract key can no longer move them. Extra KOIN still gives the contract mana for future upgrades.');
  const ok = code.startsWith('v1') && !v.meta.authorizes_call_contract && !v.meta.authorizes_upload_contract && !short && (!need || rc >= need * 1.25);
  console.log(ok ? '\nPREFLIGHT OK' : '\nPREFLIGHT: something needs a look. Send Claude this whole output before upgrading.');
}

// READ-ONLY after the upgrade: the v2 switches, and per pool the fees, the oracle and an exact-output quote (no key needed)
async function status(contract, rpc) {
  if (!isAddr(contract)) throw new Error('Give the contract address: node deploy.js status <contractAddress> [rpc]');
  const provider = new Provider([rpc]);
  const pc = new Contract({ id: contract, abi: ABI, provider }), f = pc.functions;
  const v = await verify(contract, rpc);
  const code = await codeOf(provider, contract, v);
  if (code === 'v1' || code === 'none') { console.log(`\nThis contract is ${code === 'v1' ? 'still running v1' : 'not answering'}: it is not running v2. Nothing else to check.`); return { v2: false }; }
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

// after the upgrade: the contract key must NOT be able to move pool funds any more
async function lockoutTest(contract, rpc) {
  if (!rpc || !/^https?:\/\//.test(rpc)) throw new Error('Give the node: node deploy.js lockout-test <contract> <rpc>');
  const provider = new Provider([rpc]);
  const signer = loadKey(provider, contract);
  const v = await verify(contract, rpc);
  if ((await codeOf(provider, contract, v)) !== 'v2') throw new Error('v2 is not live at that address, so this test would really move a satoshi. Nothing was sent.');
  const koin = await koinOf(provider), k = new Contract({ id: koin, abi: TOKEN_ABI, provider, signer });
  const bal = async () => BigInt((await k.functions.balance_of({ owner: contract })).result?.value || 0);
  const owner = (await new Contract({ id: contract, abi: ABI, provider }).functions.get_owner()).result?.value;
  const before = await bal();
  let refused = false, why = '';
  try {
    const r = await k.functions.transfer({ from: contract, to: owner, value: '1' }, { rcLimit: String(Math.floor(Math.min(Number(await provider.getAccountRc(contract)) * 0.5, 5e7))) });
    await r.transaction.wait('byBlock', 120000);
    if (r.receipt && r.receipt.reverted) { refused = true; why = 'reverted: ' + JSON.stringify(r.receipt.logs || r.receipt.events || '').slice(0, 120); }
  } catch (e) { refused = true; why = String(e.message || e).replace(/\s+/g, ' ').slice(0, 120); }
  const after = await bal();
  // only an authority refusal counts: a mana or network error means v2's check never ran
  if (refused && !/authoriz|authority/i.test(why)) { console.log(`INCONCLUSIVE  the transfer failed for another reason (${why}). Wait a few minutes and run this again.`); process.exitCode = 1; return; }
  console.log(refused && after === before ? `PASS  the contract key can NOT move pool funds any more (${why})` : 'FAIL  the transfer went through. Stop and send Claude this output.');
  if (!(refused && after === before)) process.exitCode = 1;
}

// after the owner's announce_upgrade (delay off: within 24 hours): upload the same v2 through the new gate
async function reupload(contract, rpc) {
  if (!process.argv.includes('--yes')) throw new Error('Add --yes to confirm: node deploy.js reupload <contract> <rpc> --yes');
  if (!rpc || !/^https?:\/\//.test(rpc)) throw new Error('Give the node: node deploy.js reupload <contract> <rpc> --yes');
  const provider = new Provider([rpc]);
  const signer = loadKey(provider, contract);
  const v = await verify(contract, rpc);
  if ((await codeOf(provider, contract, v)) !== 'v2') throw new Error('This is for a contract that already runs v2. Nothing was sent.');
  const pc = new Contract({ id: contract, abi: ABI, provider, signer });
  const u = (await pc.functions.get_upgrade()).result || {}, now = Date.now();
  if (!Number(u.announced_at || 0)) throw new Error('No upgrade is announced. In the pools page owner panel, press "Announce upgrade" first. Nothing was sent.');
  if (now < Number(u.allowed_from) || now > Number(u.allowed_until)) throw new Error(`The upload window is not open now (open ${new Date(Number(u.allowed_from)).toLocaleString()} to ${new Date(Number(u.allowed_until)).toLocaleString()}). Nothing was sent.`);
  const owner = (await pc.functions.get_owner()).result?.value;
  const bytecode = fs.readFileSync(WASM);
  const rc = await manaCheck(provider, contract, bytecode.length);
  const up = new Contract({ id: contract, abi: ABI, provider, signer, bytecode });
  const dep = await up.deploy({ abi: JSON.stringify(ABI), authorizesCallContract: true, authorizesTransactionApplication: false, authorizesUploadContract: true, rcLimit: String(Math.floor(rc * 0.95)) });
  console.log('Upload sent', dep.transaction.id);
  await dep.transaction.wait('byBlock', 120000);
  const after = await verify(contract, rpc);
  const same = after.live ? after.live === after.local && after.meta.authorizes_call_contract && after.meta.authorizes_upload_contract : (await codeOf(provider, contract, after)) === 'v2';
  const ok = same && !(dep.receipt && dep.receipt.reverted) && (await pc.functions.get_owner()).result?.value === owner;
  console.log(ok ? '\nPASS  an upgrade through the new gate works on this chain. Now press "Cancel upgrade" in the owner panel.' : '\nFAIL  send Claude this output.');
  if (!ok) process.exitCode = 1;
}

main().catch(e => { console.error(e.message || e); process.exit(1); });
