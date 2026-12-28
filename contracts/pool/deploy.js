// Deploy and upgrade the pool contract. Run on your PC:
//   node deploy.js keygen                      -> makes pool-contract.key (keep it on your USB afterwards)
//   node deploy.js deploy <ownerAddress> <rpc> -> prepares ONE transaction for a brand-new contract: upload this build,
//                                                 initialize(owner), upload again with all three permission flags on.
//                                                 The owner wallet pays, signs and sends it (not via the owner panel), then: confirm
//   node deploy.js verify <contractAddress> [rpc] -> READ-ONLY: compares the chain's code and permission flags with build/
//   node deploy.js preflight <contractAddress> [rpc] -> READ-ONLY, before the upgrade: live code, owner, the contract's
//                                                 tokens against the pools' books, and the owner wallet's mana
//   node deploy.js upgrade <contractAddress> <rpc> --yes -> after the owner's announce_upgrade: prepares the upload of
//                                                 this build over today's mainnet code (v4), flags on, signed by the
//                                                 contract key, into upgrade-tx.json. The owner wallet pays and sends it
//   node deploy.js confirm <file> <rpc>        -> READ-ONLY, after the owner sent a prepared file: was it accepted, and
//                                                 is the new code live with all three flags on and the owner unchanged?
//   node deploy.js lockout-test <contractAddress> <rpc> -> after the upgrade: the contract must have all three flags on
//                                                 (so the pool's own rules decide every call and upload), and the chain
//                                                 must refuse a transaction the pool itself would pay for
//   node deploy.js reupload <contractAddress> <rpc> --yes -> after another announce_upgrade: prepares the same build
//                                                 again (reupload-tx.json; proves later upgrades work), then: confirm
//   node deploy.js send <signed file> <rpc>    -> only if the owner panel saved "<what>-tx-signed.json" instead of sending
//                                                 (Kondor re-made the transaction while signing): checks it is still the
//                                                 same upload of this build to the same contract, paid by the owner and
//                                                 signed by the owner wallet, adds the contract key's signature and sends
//                                                 it to that node. Then: confirm <signed file>
//   node deploy.js status <contractAddress> [rpc] -> READ-ONLY, after the upgrade: pause, upgrade delay (48 h up to v4, 24 h from v5), any open upgrade
//                                                 announcement (and whether it names this build), everything that waits (next
//                                                 owner, fee settings, Share lock), the v5 switches, and per pool the fees, whether the price oracle runs and an exact-output quote
// The key file is pool-contract.key next to this script, or the path in POOL_KEY.
// AB-023: the pool's own address never pays mana (its mana is its KOIN, which would then be stuck until the mana
// recharges). Every upload is paid by the OWNER wallet (Carl's choice, 3 Dec 2026): this script builds the transaction
// with the owner as payer and signs it with the contract key; the owner panel on the pools page checks it, Kondor adds
// the owner's signature and the page sends it. Nothing here ever sends an upload by itself.
// After deploying, the contract key is only needed to upgrade the contract, so move it to the USB stick.
// Pool creation and everything else is done by the owner/admin wallet from the pools page.
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { Provider, Signer, Contract, Transaction, utils } = require('koilib');

const KEY = process.env.POOL_KEY || path.join(__dirname, 'pool-contract.key');
const TX_DIR = process.env.TX_DIR || __dirname; // where the prepared transaction files go
const WASM = path.join(__dirname, 'build', 'release', 'pool.wasm');
const ABI = require('./build/pool-abi.json');
// today's mainnet code (v1), kept in the repo so the upgrade refuses to run over anything else
const V1_SHA = crypto.createHash('sha256').update(fs.readFileSync(path.join(__dirname, '..', '..', 'integration', 'fixtures', 'pool-v1.wasm'))).digest('hex');
// the code mainnet runs since 2 Dec 2026 (v2), kept in the repo so the v3 upgrade refuses to run over anything else
const V2_SHA = crypto.createHash('sha256').update(fs.readFileSync(path.join(__dirname, '..', '..', 'integration', 'fixtures', 'pool-v2.wasm'))).digest('hex');
// the code mainnet runs since 3 Dec 2026 (v3), kept in the repo so the v4 upgrade refuses to run over anything else
const V3_SHA = crypto.createHash('sha256').update(fs.readFileSync(path.join(__dirname, '..', '..', 'integration', 'fixtures', 'pool-v3.wasm'))).digest('hex');
// the code mainnet runs since 6 Dec 2026 (v4), kept in the repo so the v5 upgrade refuses to run over anything else
const V4_SHA = crypto.createHash('sha256').update(fs.readFileSync(path.join(__dirname, '..', '..', 'integration', 'fixtures', 'pool-v4.wasm'))).digest('hex');
const TOKEN_ABI = require('../../integration/fixtures/kcs4-token-abi.json');
const E8 = 100000000;
// AB-219: the running code reads the whole upload transaction in one 512 KB buffer (Pool.ts BIG_BUFFER) before it
// allows it. A build near that size could be uploaded once and then never replaced, so it is refused here (code + ABI).
const MAX_UPLOAD = 400 * 1024;
function uploadSize(wasm = fs.readFileSync(WASM), abi = ABI) {
  const size = wasm.length + Buffer.byteLength(JSON.stringify(abi));
  if (size > MAX_UPLOAD) throw new Error(`This build is too big to upload safely: ${size} bytes of code and ABI, at most ${MAX_UPLOAD}. Nothing was prepared. Send Claude this output.`);
  return size;
}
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
    return bytes * (Number(r.disk_storage_cost) + Number(r.network_bandwidth_cost)) + 10000000 * Number(r.compute_bandwidth_cost); // RUN 5: a gated upload reads the whole transaction and hashes the code in authorize (measured 5.4M compute on the local chain); 10M leaves room
  } catch (e) { return null; }
}
const koinOf = async provider => { try { return (await provider.invokeGetContractAddress('koin')).value.address; } catch (e) { return process.env.KOIN_ID || '19GYjDBVXU7keLbYvMLazsGQn3GTWHjHkK'; } };
const loadKey = (provider, contract) => {
  const signer = Signer.fromWif(fs.readFileSync(KEY, 'utf8').trim());
  signer.provider = provider;
  if (signer.address !== contract) throw new Error(`The key in ${KEY} is for ${signer.address}, not ${contract}. Nothing was sent.`);
  return signer;
};
const allFlags = m => !!(m && m.authorizes_call_contract && m.authorizes_upload_contract && m.authorizes_transaction_application);
// which code runs at <contract>: by its fingerprint, or (on a node that cannot show fingerprints) by what it answers
// 'new' = this build (v5), 'v4' = today's mainnet code, 'v3' = 3-6 Dec 2026, 'v2' = 2-3 Dec 2026, 'v1' = before 2 Dec 2026
async function codeOf(provider, contract, v) {
  if (v.live) return v.live === v.local ? 'new' : v.live === V4_SHA ? 'v4' : v.live === V3_SHA ? 'v3' : v.live === V2_SHA ? 'v2' : v.live === V1_SHA ? 'v1' : 'other';
  const c = new Contract({ id: contract, abi: ABI, provider });
  const note = () => console.log('note: this node cannot show code fingerprints; identified by what the contract answers');
  try { const n = Number((await c.functions.get_version()).result?.value || 0); if (n >= 5) { note(); return 'new'; } if (n === 4) { note(); return 'v4'; } } catch (e) {}
  try { await c.functions.get_claimable({ token: contract, account: contract }); note(); return 'v3'; } catch (e) {}
  try { await c.functions.get_upgrade_delay(); note(); return 'v2'; } catch (e) {}
  try { await c.functions.get_owner(); note(); return 'v1'; } catch (e) { return 'none'; }
}
// stop before preparing an upload the owner wallet's mana cannot pay for (nothing is sent)
async function manaCheck(provider, owner, bytes) {
  const rc = Number(await provider.getAccountRc(owner)), need = await uploadCost(provider, bytes);
  console.log(`Owner wallet ${owner} mana: ${(rc / E8).toFixed(2)} KOIN${need ? `   this needs about ${(need / E8).toFixed(2)}` : ''}`);
  if (need && rc < need * 1.25) throw new Error(`Not enough mana on the owner wallet for this (has ${(rc / E8).toFixed(2)}, needs about ${(need * 1.25 / E8).toFixed(2)} with a margin). Nothing was prepared. Wait for the mana to recharge (or add KOIN to the owner wallet) and try again.`);
  return { rc, need };
}
// the most mana the transaction may use: enough for the upload with a margin, never more than the wallet has
const limitFor = ({ rc, need }) => String(Math.floor(need ? Math.min(rc * 0.95, need * 1.5) : rc * 0.95));
const sha256 = b => crypto.createHash('sha256').update(b).digest('hex');
// Builds the transaction with the OWNER as payer (nonce = the owner's next one), signs it with the contract key and
// writes it to <what>-tx.json. Nothing is sent: the owner panel on the pools page checks the file, Kondor adds the
// owner's signature and the page sends it.
async function prepareFile(provider, signer, owner, ops, rcLimit, info) {
  if (!isAddr(owner) || owner === signer.address) throw new Error('The payer must be the owner wallet, never the contract itself. Nothing was prepared.');
  uploadSize();
  const tx = new Transaction({ provider, signer, options: { payer: owner, rcLimit } });
  for (const op of ops) await tx.pushOperation(op);
  await tx.prepare();
  const t = tx.transaction;
  if (t.header.payer !== owner) throw new Error('The prepared transaction is not paid by the owner wallet. Nothing was prepared.');
  await signer.signTransaction(t);
  const file = path.join(TX_DIR, `${info.what}-tx.json`);
  fs.writeFileSync(file, JSON.stringify({ ...info, owner, created: new Date().toISOString(), transaction: t }));
  console.log(`\nPrepared (NOT sent): ${file}
  contract          ${info.contract}
  paid by (owner)   ${owner}
  code fingerprint  ${info.wasm_sha256}
  transaction id    ${t.id}
It is signed by the contract key only. It does nothing until the owner wallet signs and sends it${info.what === 'deploy' ? '' : ` from the owner panel
on the pools page ("Send prepared upgrade")`}. If the owner wallet sends any other transaction first, this file goes
stale (the chain refuses it, nothing happens): just run this command again.`);
  return file;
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
    console.log(`Contract address: ${Signer.fromWif(wif).getAddress()}\nKey saved to ${KEY}. Do NOT send KOIN to that address: the owner wallet pays for uploads, and KOIN sent to the contract can't be taken out again.`);
    return;
  }
  if (cmd === 'verify') return verify(owner, rpc);
  if (cmd === 'upgrade') return upgrade(owner, rpc);
  if (cmd === 'preflight') return preflight(owner, rpc);
  if (cmd === 'lockout-test') return lockoutTest(owner, rpc);
  if (cmd === 'reupload') return reupload(owner, rpc);
  if (cmd === 'status') return status(owner, rpc);
  if (cmd === 'confirm') return confirm(owner, rpc);
  if (cmd === 'send') return sendSigned(owner, rpc);
  if (cmd !== 'deploy') { console.log('Usage: node deploy.js keygen | deploy <ownerAddress> <rpc> | verify <contract> [rpc] | preflight <contract> [rpc] | upgrade <contract> <rpc> --yes | confirm <file> <rpc> | send <signed file> <rpc> | lockout-test <contract> <rpc> | reupload <contract> <rpc> --yes | status <contract> [rpc]'); return; }
  if (!isAddr(owner)) throw new Error('Give the owner/admin wallet address: node deploy.js deploy <ownerAddress> <rpc>');
  const provider = new Provider([rpc]);
  const signer = Signer.fromWif(fs.readFileSync(KEY, 'utf8').trim());
  signer.provider = provider;
  const bytecode = fs.readFileSync(WASM);
  console.log(`Contract ${signer.address}\nwasm sha256 ${sha256(bytecode)}\nOwner will be ${owner} (it also pays the mana)`);
  // only ever onto an empty address: on an existing contract the first upload would switch its protections off
  const v0 = await verify(signer.address, rpc);
  if (v0.live || (await codeOf(provider, signer.address, v0)) !== 'none') throw new Error('There is already a contract at this address. deploy is only for a brand-new address (to upgrade, use: node deploy.js upgrade). Nothing was sent.');
  const m = await manaCheck(provider, owner, 2 * bytecode.length);
  const c = new Contract({ id: signer.address, abi: ABI, provider, signer, bytecode });
  // ONE transaction, three steps. 1: upload with the call and upload flags still off, because initialize() must be
  // signed by the contract key, which the pool's own authorize() refuses once they are on; transaction application is
  // on from the start (AB-023). 2: initialize(owner). 3: upload the same build again with all three flags on (AB-025).
  // If any step fails the whole transaction fails, so the contract is never left half set up.
  const ops = [
    (await c.deploy({ abi: JSON.stringify(ABI), authorizesCallContract: false, authorizesTransactionApplication: true, authorizesUploadContract: false, onlyOperation: true })).operation,
    (await c.functions.initialize({ owner }, { onlyOperation: true })).operation,
    (await c.deploy({ abi: JSON.stringify(ABI), authorizesCallContract: true, authorizesTransactionApplication: true, authorizesUploadContract: true, onlyOperation: true })).operation,
  ];
  const file = await prepareFile(provider, signer, owner, ops, limitFor(m), { what: 'deploy', contract: signer.address, rpc, wasm_sha256: sha256(bytecode) });
  console.log(`\nNext: the owner wallet signs and sends it. The owner panel's "Send prepared upgrade" only takes upgrades of the
live pool, so for a brand-new contract ask Claude for the steps. Then check it:  node deploy.js confirm ${path.basename(file)} ${rpc}`);
}
// true if the chain refuses, before running it, a transaction paid with the pool's own mana. The operation inside is an
// owner-only call the contract key can't make anyway (set_paused false), so even if it were accepted it would only revert.
// true if the chain refuses a transaction paid with the pool's own mana. The proof is the chain itself: the pool's
// transaction count (nonce) must not move. The node's refusal text differs between nodes, so it is only printed.
// Mana room for the lockout test transaction. On mainnet the chain runs the pool's authorize (106 KB of code) before it
// can refuse the pool as payer, and that costs more than 0.1 KOIN of mana: with a 0.1 KOIN limit the node answered
// "insufficient rc" (2026-12-06, v4) instead of refusing. 3 KOIN is plenty. A refused transaction costs nothing; only a
// broken flag would let the pool pay, and then at most this much MANA (not KOIN), and the test says FAIL.
const LOCKOUT_RC = '300000000';
async function poolCannotPay(provider, c) {
  const before = await retry(() => provider.getNonce(c.getId()), 'the pool\'s transaction count');
  try { console.log(`      the pool's mana: ${Number(await provider.getAccountRc(c.getId())) / E8} (the test allows up to ${Number(LOCKOUT_RC) / E8})`); } catch (e) {}
  let refusal = '';
  try {
    const { transaction } = await c.functions.set_paused({ value: false }, { rcLimit: LOCKOUT_RC, signTransaction: false, sendTransaction: false });
    await c.signer.signTransaction(transaction);
    const r = await provider.sendTransaction(transaction);
    await r.transaction.wait('byBlock', 120000);
  } catch (e) { refusal = String(e.message || e); }
  if (refusal) { console.log(`      the node answered: ${refusal.slice(0, 200)}`); await new Promise(r => setTimeout(r, 8000)); }
  const after = await retry(() => provider.getNonce(c.getId()), 'the pool\'s transaction count');
  if (Number(after) !== Number(before)) return false; // the chain took a transaction paid by the pool
  if (!refusal) return false;
  if (/has not authorized transaction/i.test(refusal)) return true; // the chain's own refusal of the pool as payer
  // the pool was accepted as payer and only the call inside failed (the mempool drops a reverted transaction)
  if (/transaction reverted/i.test(refusal)) return false;
  return null; // refused for some other reason: not a proof either way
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

// Prepare the upload of this build to the EXISTING contract through the upgrade gate (the owner must have pressed
// "Announce upgrade"; with the upgrade delay off the window is open at once, for 24 hours). Paid by the owner wallet,
// signed here by the contract key (AB-023), all three permission flags on. `expect` is the code that must be live now.
async function gatedPrepare(contract, rpc, expect, what) {
  if (!process.argv.includes('--yes')) throw new Error(`Add --yes to confirm: node deploy.js ${what} <contract> <rpc> --yes`);
  if (!rpc || !/^https?:\/\//.test(rpc)) throw new Error(`Give the node explicitly (Harbinger first, then mainnet): node deploy.js ${what} <contract> <rpc> --yes`);
  const provider = new Provider([rpc]);
  const signer = loadKey(provider, contract);
  const bytecode = fs.readFileSync(WASM);
  const before = await verify(contract, rpc);
  const code = await codeOf(provider, contract, before);
  if (code !== expect) {
    if (what === 'upgrade' && code === 'new') { console.log(`That contract already runs this build. Nothing to do. (If you just sent upgrade-tx.json: node deploy.js confirm upgrade-tx.json ${rpc})`); return { file: null }; }
    throw new Error(what === 'upgrade' ? `The live code is ${code}, not the v4 build this upgrade was tested from. Nothing was sent. Send Claude this output.` : 'This is for a contract that already runs this build. Nothing was sent.');
  }
  const pc = new Contract({ id: contract, abi: ABI, provider });
  const u = (await pc.functions.get_upgrade()).result || {}, now = Date.now();
  if (!Number(u.announced_at || 0) || u.cancelled) throw new Error('No upgrade is announced. In the pools page owner panel, press "Announce upgrade" first. Nothing was sent.');
  if (now < Number(u.allowed_from) || now > Number(u.allowed_until)) throw new Error(`The upload window is not open now (open ${new Date(Number(u.allowed_from)).toLocaleString()} to ${new Date(Number(u.allowed_until)).toLocaleString()}). Nothing was sent.`);
  // AB-123: from pool v5 the announcement names the code; only that exact build can be uploaded (v4 names none)
  if (u.code_sha256) {
    const named = Buffer.from(String(u.code_sha256), 'base64url').toString('hex');
    if (named !== sha256(bytecode)) throw new Error(`The announcement names code ${named.slice(0, 16)}..., not this build (${sha256(bytecode).slice(0, 16)}...). The chain would refuse the upload. Nothing was sent. Cancel the upgrade and announce this build.`);
  }
  const owner = (await pc.functions.get_owner()).result?.value;
  console.log(`Owner ${owner}. Preparing the upload of this build (${bytecode.length} bytes) with all three permission flags on...`);
  const m = await manaCheck(provider, owner, bytecode.length);
  const c = new Contract({ id: contract, abi: ABI, provider, signer, bytecode });
  const op = (await c.deploy({ abi: JSON.stringify(ABI), authorizesCallContract: true, authorizesTransactionApplication: true, authorizesUploadContract: true, onlyOperation: true })).operation;
  const file = await prepareFile(provider, signer, owner, [op], limitFor(m), { what, contract, rpc, wasm_sha256: sha256(bytecode), window_until: String(u.allowed_until) });
  console.log(`\nSend it before the upload window closes (${new Date(Number(u.allowed_until)).toLocaleString()}):
  1. On the pools page, connect the owner wallet in Kondor and open the owner panel.
  2. Press "Send prepared upgrade" and choose the file ${path.basename(file)}.
  3. Check the page shows contract ${contract} and fingerprint ${sha256(bytecode).slice(0, 16)}..., then approve in Kondor.
  4. Then run:  node deploy.js confirm ${path.basename(file)} ${rpc}
     (If the page instead says it saved ${what}-tx-signed.json in your Downloads and sent nothing, run
      node deploy.js send <that file> ${rpc}   and then confirm on that file.)`);
  return { file };
}

// v4 (mainnet today) -> this build (v5)
async function upgrade(contract, rpc) {
  return gatedPrepare(contract, rpc, 'v4', 'upgrade');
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

// READ-ONLY, before the upgrade: is everything as expected, and can the owner wallet's mana pay for the upload?
async function preflight(contract, rpc) {
  if (!isAddr(contract)) throw new Error('Give the contract address: node deploy.js preflight <contractAddress> [rpc]');
  const provider = new Provider([rpc]);
  const v = await verify(contract, rpc);
  const pc = new Contract({ id: contract, abi: ABI, provider });
  const owner = (await retry(() => pc.functions.get_owner(), 'the owner')).result?.value || '(none)';
  const code = { new: 'this build (already upgraded)', v4: 'v4 (today\'s mainnet code: ready to upgrade)', v3: 'v3 (old: this build is tested over v4 only)', v2: 'v2 (old: this build is tested over v4 only)', v1: 'v1 (old: this build is tested over v4 only)' }[await codeOf(provider, contract, v)] || 'UNKNOWN';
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
  // AB-023: the upload is paid by the owner wallet, so the pool's own mana (= its KOIN) is not touched
  const need = await uploadCost(provider, fs.readFileSync(WASM).length);
  const orc = isAddr(owner) ? Number(await retry(() => provider.getAccountRc(owner), 'the mana')) : 0;
  console.log(`\nOwner wallet (pays the upload) mana ${(orc / E8).toFixed(2)}   one upload needs about ${need ? (need / E8).toFixed(2) : '?'} (the test re-upload needs it again)`);
  if (need && orc < 2 * need * 1.25) console.log(`The owner wallet needs about ${Math.ceil((2 * need * 1.25 - orc) / E8)} KOIN more mana before upgrading (wait for it to recharge, or add KOIN to the owner wallet).`);
  console.log('Note: tokens on the contract beyond the pools\' books ("extra") stay there: the contract key can not move them. After the upgrade, "extra" also includes amounts providers held back with exit_liquidity and can still claim.');
  const ok = code.startsWith('v4') && (allFlags(v.meta) || !v.live) && !short && isAddr(owner) && (!need || orc >= 2 * need * 1.25);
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
  const pendingOwner = code === 'v2' ? '' : (await retry(() => f.get_pending_owner(), 'the proposed owner')).result?.value || '';
  // AB-212: which code the announcement names (pool v4 names none)
  const named = up.code_sha256 ? Buffer.from(String(up.code_sha256), 'base64url').toString('hex') : '';
  const announced = up.announced_at && up.announced_at !== '0' && !up.cancelled;
  const expired = announced && Number(up.allowed_until || 0) < Date.now();
  console.log(`\nOwner ${owner}\nPending owner: ${pendingOwner ? `${pendingOwner}  <- can take over the pool at any time; if you did not propose it, press Cancel proposal now` : 'none'}\nPaused: ${paused ? 'YES (swaps refused, withdrawals work)' : 'no'}\nupgrade delay (48 h up to v4, 24 h from v5): ${delay ? 'ON (for good)' : 'OFF'}`);
  console.log(`Upgrade announcement: ${!announced ? 'none open' : expired ? `expired (announced ${when(up.announced_at)}, window ended ${when(up.allowed_until)}); no upload is possible. Cancel upgrade tidies it up` : `OPEN since ${when(up.announced_at)}, uploads allowed ${when(up.allowed_from)} to ${when(up.allowed_until)}  <- press Cancel upgrade unless you are upgrading right now`}`);
  if (announced) console.log(`Announced code: ${named ? `${named}  ${named === v.local ? 'MATCHES BUILD' : 'DIFFERENT from this build  <- stop: press Cancel upgrade and send Claude this output'}` : 'not named (pool v4 announcements name no code)'}`);
  // who may collect the owner fees now (v1 on), and what waits to replace it (v5, AB-211)
  const fees = x => x.fee_to || x.collector ? `fee wallet ${x.fee_to || 'none'}, collector ${x.collector || 'none'}` : 'off (only the owner can claim)';
  const fs0 = (await retry(() => f.get_fee_settings(), 'the fee settings')).result || {};
  console.log(`Fee settings: ${fees(fs0)}`);
  const { names, pools } = await poolBooks(provider, contract, owner);
  const nm = id => names[id] || id.slice(0, 8) + '…';
  // AB-145: right after the v4 -> v5 upload, read back every v5 switch (spaces 11-19). Live v4 never wrote there, so
  // each must show its empty default; anything else came from earlier code at this address: stop and send Claude this.
  let v5 = null;
  try {
    const guardian = (await retry(() => f.get_guardian(), 'the guardian')).result?.value || '';
    const shareLock = (await retry(() => f.get_share_lock(), 'the Share lock')).result?.value || '';
    const lim = (await retry(() => f.get_limits(), 'the safety limits')).result || {};
    const tokens = [...new Set([...pools.flatMap(p => [p.token_a, p.token_b]), ...Object.keys(names), ...(process.env.POOL_TOKENS || '').split(',').filter(isAddr)])]; // AB-212: tokens without a pool yet too
    const waitFees = (await retry(() => f.get_pending_fee_settings(), 'the waiting fee settings')).result || {};
    const waitLock = (await retry(() => f.get_pending_share_lock(), 'the waiting Share lock')).result || {};
    const pausedTokens = [];
    for (const t of tokens) if ((await retry(() => f.get_token_paused({ token: t }), 'a token pause')).result?.value) pausedTokens.push(t);
    const limitsOn = Number(lim.outflow_bps || 0) > 0 || Number(lim.price_bps || 0) > 0;
    const pendingFees = Number(waitFees.allowed_from || 0) > 0, pendingLock = waitLock.value || '';
    v5 = { guardian, shareLock, limitsOn, pausedTokens, pendingFees, pendingLock };
    const window = x => Number(x.allowed_until) < Date.now() ? `expired ${when(x.allowed_until)} (it can't be switched on any more)` : `can be switched on ${when(x.allowed_from)} to ${when(x.allowed_until)}`;
    console.log(`Waiting fee settings: ${pendingFees ? `${fees(waitFees)}, ${window(waitFees)}` : 'none'}\nWaiting Share lock: ${pendingLock ? `${pendingLock}, ${window(waitLock)}` : 'none'}`);
    console.log(`Guardian (pause only): ${guardian || 'none'}\nShare lock contract: ${shareLock || 'none'}${shareLock ? '  <- every LP who signs a call to it lets it move their shares (AB-115)' : ''}\nSafety limits: ${limitsOn ? `ON (outflow ${Number(lim.outflow_bps || 0) / 100}%, price ${Number(lim.price_bps || 0) / 100}%)` : 'off'}\nPaused tokens: ${pausedTokens.length ? pausedTokens.map(nm).join(', ') : 'none'}`);
    // what waits is always worth a stop, also next to an upgrade announcement (a stolen owner key would make both)
    if (pendingFees || pendingLock || (!announced && (guardian || shareLock || limitsOn || pausedTokens.length))) console.log('  If you did not set these yourself after the upgrade, stop and send Claude this output.');
  } catch (e) {
    // v4 has none of these switches; any other error is said out loud (never a silent gap in the read-back)
    if (code !== 'v2' && code !== 'v3' && code !== 'v4') console.log(`Could not read the v5 switches (guardian, Share lock, waiting changes, limits, token pauses): ${String(e.message || e).slice(0, 160)}. Run status again; if it repeats, send Claude this output.`);
  }
  // AB-145 (a): an allowance the pool address gave while it was a plain wallet (before v2) bypasses authorize; pool v5
  // can't revoke it. The pool key was never used as a wallet: keep it that way (never approve or trade with it).
  console.log('Pool key: never used as a wallet (an approval made with it would bypass the contract). Keep it that way.');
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
  return { v2: true, paused, delay, pendingOwner, open: !!announced && !expired, announcedCode: announced ? named : '', pools: rows, v5 };
}


// after the upgrade: the contract key must NOT be able to move pool funds (AB-005), nor make the pool pay mana (AB-023).
// 1. all three flags on with this build: every call and upload for the pool's address goes through the pool's own
//    authorize(), which refuses the contract key's transfers (tested in contracts/pool and on the CI chain).
// 2. the chain refuses, before running it, a transaction the pool itself would pay for. Nothing is spent either way.
async function lockoutTest(contract, rpc) {
  if (!rpc || !/^https?:\/\//.test(rpc)) throw new Error('Give the node: node deploy.js lockout-test <contract> <rpc>');
  const provider = new Provider([rpc]);
  const signer = loadKey(provider, contract);
  const v = await verify(contract, rpc);
  if ((await codeOf(provider, contract, v)) !== 'new') throw new Error('The new code is not live at that address. Nothing was sent.');
  let unsure = false;
  if (!v.live) { unsure = true; console.log('NOT CHECKED  this node cannot show the permission flags. Run this again with https://api.koinos.io (it can).'); }
  else if (v.live !== v.local || !allFlags(v.meta)) { console.log('FAIL  the chain does not show this build with all three permission flags on, so the contract key may still act for the pool. Send Claude this output.'); process.exitCode = 1; return; }
  else console.log('PASS  this build with all three permission flags on: the contract key can NOT move pool funds (only the pool\'s own code can)');
  const c = new Contract({ id: contract, abi: ABI, provider, signer });
  const paid = await poolCannotPay(provider, c);
  if (paid === null) { console.log('NOT CHECKED  the node refused the test transaction for another reason (see "the node answered" above), so this proves nothing either way. Send Claude this output.'); process.exitCode = 2; return; }
  if (!paid) { console.log('FAIL  the chain accepted the pool\'s own mana as payment: the transaction-application flag is not working. Send Claude this output.'); process.exitCode = 1; return; }
  console.log('PASS  the contract key can NOT make the pool pay mana (the chain refused it; the pool\'s transaction count did not change)');
  if (unsure) { console.log('INCONCLUSIVE  one check could not run on this node (see above).'); process.exitCode = 2; }
}

// after another announce_upgrade: prepare the same build again (proves later upgrades still work); confirm checks it
async function reupload(contract, rpc) {
  return gatedPrepare(contract, rpc, 'new', 'reupload');
}

// READ-ONLY (except, on a node that can't show flags, a pool-paid test transaction the chain refuses): after the owner
// sent a prepared file, did the chain take it, and does the contract now run this build with all flags and its owner?
async function confirm(file, rpc) {
  if (!file) throw new Error('Give the prepared file: node deploy.js confirm upgrade-tx.json <rpc>');
  const p = fs.existsSync(file) ? file : path.join(TX_DIR, file);
  if (!fs.existsSync(p)) throw new Error(`No file ${file} here.`);
  const f = JSON.parse(fs.readFileSync(p, 'utf8'));
  const id = f.transaction && f.transaction.id;
  if (!id || !isAddr(f.contract) || !isAddr(f.owner)) throw new Error(`${file} is not a prepared transaction from this script.`);
  const provider = new Provider([rpc]);
  console.log(`Checking ${f.what} transaction ${id}`);
  // 1. is it in a block, and did it go through (a refused upload is kept in a block as "reverted")?
  let found = null, reverted = null;
  try {
    const t = ((await provider.getTransactionsById([id])) || {}).transactions || [];
    found = t.length > 0;
    const bid = found && (t[0].containing_blocks || [])[0];
    if (bid) {
      const b = ((await provider.getBlocksById([bid], { returnReceipt: true })) || {}).block_items || [];
      const r = ((b[0] && b[0].receipt && b[0].receipt.transaction_receipts) || []).find(x => x.id === id);
      if (r) reverted = !!r.reverted;
    }
  } catch (e) { found = null; }
  if (found === null) { // this node has no transaction index: look through the recent blocks (about the last hour)
    try {
      const head = Number((await provider.getHeadInfo()).head_topology.height);
      found = false;
      let h = head;
      for (; h > 0 && h > head - 1200 && !found; h -= 100) {
        const from = Math.max(1, h - 99);
        for (const b of (await provider.getBlocks(from, h - from + 1, undefined, { returnBlock: false, returnReceipt: true })) || []) {
          const r = ((b.receipt && b.receipt.transaction_receipts) || []).find(x => x.id === id);
          if (r) { found = true; reverted = !!r.reverted; break; }
        }
      }
      if (!found && h > 0) found = null; // older than the scan: unknown, not "missing"
    } catch (e) { found = null; }
    if (found === null) console.log('note: this node could not show whether the transaction is in a block');
  }
  if (found === false) { console.log('NOT FOUND  the chain does not have this transaction (yet). If you sent it less than a minute ago, wait and run this again. If the owner panel showed an error, nothing happened.'); process.exitCode = 1; return; }
  if (reverted) { console.log('FAIL  the chain took the transaction but refused the upload (reverted). The contract did not change; the owner wallet paid some mana. Send Claude this output.'); process.exitCode = 1; return; }
  if (found) console.log(`ok    in a block${reverted === false ? ', not reverted' : ''}`);
  // 2. what the chain shows now
  const v = await verify(f.contract, rpc);
  const code = await codeOf(provider, f.contract, v);
  const owner = await retry(async () => (await new Contract({ id: f.contract, abi: ABI, provider }).functions.get_owner()).result?.value || '', 'the owner');
  let flags;
  if (v.live) flags = v.live === f.wasm_sha256 && allFlags(v.meta);
  else { // this node can't show flags: prove the transaction-application flag by behaviour (needs the contract key)
    let key = null; try { key = loadKey(provider, f.contract); } catch (e) {}
    // only the transaction-application flag is proven this way, so the result stays 'partial' (never a full CONFIRMED)
    const pc2 = key && code === 'new' ? await poolCannotPay(provider, new Contract({ id: f.contract, abi: ABI, provider, signer: key })) : null;
    flags = pc2 === true ? 'partial' : pc2 === false ? false : null;
  }
  const codeOk = code === 'new' && f.wasm_sha256 === v.local;
  console.log(`${codeOk ? 'ok  ' : 'FAIL'}  the contract runs this build`);
  console.log(flags === true ? 'ok    all three permission flags on' : flags === false ? 'FAIL  the permission flags are not all on' : flags === 'partial' ? '??    this node cannot show the flags: only the transaction flag was proven (the chain refused a pool-paid transaction). Run confirm again with https://api.koinos.io' : '??    this node cannot show the flags. Run confirm again with https://api.koinos.io');
  console.log(`${owner === f.owner ? 'ok  ' : 'FAIL'}  owner is ${owner || '(none)'}${owner === f.owner ? '' : `, expected ${f.owner}`}`);
  // a re-upload does not change the code, so only the chain's record of the transaction proves it went through
  const sent = found === true || (f.what !== 'reupload' && found === null);
  if (codeOk && flags === true && owner === f.owner && sent) console.log(`\nCONFIRMED  the ${f.what} went through: this build is live at ${f.contract}, all three flags on, owner ${f.owner}.${f.what === 'deploy' ? '' : '\nNow press "Cancel upgrade" in the owner panel.'}`);
  else if (codeOk && owner === f.owner && flags !== false) { console.log('\nINCONCLUSIVE  see the lines above. Send Claude this output.'); process.exitCode = 2; }
  else { console.log('\nNOT CONFIRMED  see the lines above. Send Claude this output.'); process.exitCode = 1; }
}

// The owner panel saved the transaction Kondor signed instead of sending it: Kondor re-made the header (for example its
// own mana limit), so the id changed and the contract key's signature no longer fits. This checks the file as strictly as
// the owner panel does (one upload of THIS build to the contract, all three flags on, paid by the owner, the owner's next
// nonce, this network, an id rebuilt from the contents, a valid owner signature), keeps only the owner's signature, adds
// the contract key's on the final id, sends it to <rpc> only, and writes the sent transaction back into the file so
// confirm checks the right id. The chain itself still refuses it unless the upgrade window is open.
async function sendSigned(file, rpc) {
  if (!file) throw new Error('Give the signed file: node deploy.js send <path to upgrade-tx-signed.json> https://api.koinos.io');
  if (!rpc || !/^https?:\/\//.test(rpc)) throw new Error('Give the node explicitly: node deploy.js send <signed file> https://api.koinos.io');
  const p = fs.existsSync(file) ? file : path.join(TX_DIR, file);
  if (!fs.existsSync(p)) throw new Error(`No file ${file} here. Nothing was sent.`);
  let f = null; try { f = JSON.parse(fs.readFileSync(p, 'utf8')); } catch (e) {}
  const t = f && f.transaction;
  const no = m => { throw new Error(m + ' Nothing was sent.'); };
  if (!t || !t.header || !Array.isArray(t.operations) || !t.id) no(`${file} is not a signed transaction file from the owner panel.`);
  if (f.what !== 'upgrade' && f.what !== 'reupload') no(`${file} is not an upgrade or re-upload (it says "${String(f.what).slice(0, 20)}").`);
  if (!isAddr(f.contract) || !isAddr(f.owner) || f.owner === f.contract) no('The file does not name a contract and a separate owner wallet.');
  const provider = new Provider([rpc]);
  const signer = loadKey(provider, f.contract);
  const h = t.header, bytecode = fs.readFileSync(WASM), local = sha256(bytecode);
  if (h.payer !== f.owner) no('The file is not paid by the owner wallet.');
  if (h.payee && h.payee !== f.owner) no('The file uses another wallet\'s transaction count.');
  // the operations must be EXACTLY the upload deploy.js builds of this build (same bytes, abi, flags, no extra fields),
  // compared as text, and the contract key signs over that locally built operation, never the file's own
  if (f.wasm_sha256 !== local) no(`The file names code ${String(f.wasm_sha256).slice(0, 16)}..., not this build (${local.slice(0, 16)}...).`);
  const expected = (await new Contract({ id: f.contract, abi: ABI, provider, signer, bytecode }).deploy({ abi: JSON.stringify(ABI), authorizesCallContract: true, authorizesTransactionApplication: true, authorizesUploadContract: true, onlyOperation: true })).operation;
  const ops = JSON.parse(JSON.stringify([expected]));
  if (JSON.stringify(t.operations) !== JSON.stringify(ops)) no('The file\'s operation is not exactly the upload of this build with all three permission flags on (code, abi or extra fields differ).');
  const chainId = await retry(() => provider.getChainId(), 'the network id');
  if (h.chain_id !== chainId) no('The file is for another network than this node.');
  const nonce = await retry(() => provider.getNextNonce(f.owner), 'the owner\'s transaction count');
  if (h.nonce !== nonce) no('The file is out of date (the owner wallet sent something since it was made). Prepare it again.');
  const rc = Number(h.rc_limit || 0), have = Number(await retry(() => provider.getAccountRc(f.owner), 'the owner\'s mana'));
  if (!(rc > 0) || rc > have) no(`The mana limit (${(rc / E8).toFixed(2)} KOIN) is not within the owner wallet's mana (${(have / E8).toFixed(2)} KOIN).`);
  // too low a limit would make the chain revert the upload and still take the owner's mana. uploadCost is a high
  // estimate (the CI chain uses about half of it) and Kondor sets its own limit from a simulation, so refuse only below half
  const need = await uploadCost(provider, bytecode.length);
  if (need && rc < need / 2) no(`The mana limit Kondor set (${(rc / E8).toFixed(2)} KOIN) is too low for this upload (it needs about ${(need / 2 / E8).toFixed(2)} to ${(need / E8).toFixed(2)} KOIN).`);
  const rebuilt = await Transaction.prepareTransaction({ header: { chain_id: h.chain_id, rc_limit: h.rc_limit, nonce: h.nonce, payer: h.payer, ...(h.payee ? { payee: h.payee } : {}) }, operations: ops });
  if (rebuilt.id !== t.id) no('The transaction id does not match its contents.');
  // keep the owner's signature only (a stale contract-key signature for an older id would make the chain refuse it)
  const ownerSigs = [];
  for (const s of Array.isArray(t.signatures) ? t.signatures : []) {
    let a = ''; try { [a] = await Signer.recoverAddresses({ ...rebuilt, signatures: [s] }); } catch (e) {}
    if (a === f.owner && !ownerSigs.includes(s)) ownerSigs.push(s);
  }
  if (!ownerSigs.length) no('The file has no valid signature from the owner wallet. Sign it again in the owner panel.');
  // the code must still be the one this was prepared over, and the upload window open
  const code = await codeOf(provider, f.contract, await verify(f.contract, rpc));
  if (code !== (f.what === 'upgrade' ? 'v4' : 'new')) no(`The live code is ${code}, not what this ${f.what} expects.`);
  const pc = new Contract({ id: f.contract, abi: ABI, provider });
  const owner = (await pc.functions.get_owner()).result?.value;
  if (owner !== f.owner) no(`The contract's owner is ${owner}, not the file's ${f.owner}.`);
  const w = (await pc.functions.get_upgrade()).result || {}, now = Date.now();
  if (!Number(w.announced_at || 0) || w.cancelled || now < Number(w.allowed_from) || now > Number(w.allowed_until)) no('The upload window is not open (press "Announce upgrade" in the owner panel).');
  const tx = { ...rebuilt, signatures: [ownerSigs[0]] };
  await signer.signTransaction(tx);
  console.log(`Sending (checked):
  contract          ${f.contract}
  paid by (owner)   ${f.owner}
  code fingerprint  ${local}
  mana limit        ${(rc / E8).toFixed(2)} KOIN
  transaction id    ${tx.id}`);
  const { transaction, receipt } = await provider.sendTransaction(tx, true);
  fs.writeFileSync(p, JSON.stringify({ ...f, sent: new Date().toISOString(), transaction: tx }));
  try { await transaction.wait('byBlock', 120000); } catch (e) { console.log('note: no block seen yet; confirm will tell'); }
  if (receipt && receipt.reverted) { console.log('FAIL  the chain refused the upload (reverted). Send Claude this output.'); process.exitCode = 1; return; }
  console.log(`\nSent. Now run:  node deploy.js confirm "${p}" ${rpc}`);
}

main().catch(e => { console.error(e.message || e); process.exit(1); });
