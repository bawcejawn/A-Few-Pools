// Cold owner kit (Carl 2026-12-15): the owner key of the pool, Baskets and Votes contracts lives on USB sticks and is
// only ever used on a "signing PC" whose network is OFF while the key stick is plugged in.
//
//   On the signing PC, network off:   node cold\cold.js keygen E:\            (once: makes the cold owner key)
//   On the normal PC:                 node cold\cold.js prepare pool pause --owner <cold address> --out E:\todo.json
//   On the signing PC, network off:   node cold\cold.js sign E:\todo.json E:\cold-owner.key
//   On the normal PC:                 node cold\cold.js send E:\todo.signed.json
//
// prepare reads the chain (nonce, mana, chain id) and writes an UNSIGNED transaction plus a plain-words summary.
// sign never touches the network: it rebuilds the transaction id from the file itself (so an edited file is
// refused), shows what each operation does, asks for YES, and writes the signed copy. send checks the signature
// belongs to the cold owner and broadcasts it. Only our own contracts and mainnet are accepted.
//
// The key file is read only by `sign` and written only by `keygen`; no command prints it.
'use strict';
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const readline = require('readline');
const { Contract, Provider, Signer, Transaction, utils } = require('koilib');

const MAINNET_CHAIN_ID = 'EiBZK_GGVP0H_fXVAM3j6EAuz3-B-l3ejxRSewi7qIBfSA==';
// the same addresses as js/pools-config.js (a test keeps them equal)
const CONTRACTS = {
  pool: { id: '17JXKTCKbhAemkUnU7414frEXBj2X6DebR', abi: '../../contracts/pool/build/pool-abi.json' },
  baskets: { id: '175Wqv9SybhhC4j27wRYqFGRHmQ3k153Ch', abi: '../../contracts/baskets/build/baskets-abi.json' },
  votes: { id: '13MaPxYJYkmbjthL9X9JCmXfjS5Gi1yr24', abi: '../../contracts/votes/build/votes-abi.json' },
};
const TOKENS = {
  KOIN: '19GYjDBVXU7keLbYvMLazsGQn3GTWHjHkK', vETH: '1Tf1QKv3gVYLjq34yURSHw5ErTYbFjqTG', vUSDT: '12VoHz41a4HtfiyhTWbg9RXqGMRbYk6pXh',
  vUSDC: '1N8iYrYEJdCVK1rhbqv3qZUzHcpoeKmFnj', UP: '17t977jJZ7DYKPQsjqtStbpvmde1DditXW', VHP: '12Y5vW6gk8GceH53YfRkRre2Rrcsgw7Naq',
};
const RPC = ['https://api.koinos.io', 'https://api.koinosblocks.com'];
const MAX_RC = 20n * 100000000n; // never let one owner action use more than 20 KOIN of mana
const isAddr = a => /^1[1-9A-HJ-NP-Za-km-z]{25,34}$/.test(a || '');
const abiOf = name => require(path.join(__dirname, CONTRACTS[name].abi));
const contractOf = (name, provider) => new Contract({ id: CONTRACTS[name].id, abi: abiOf(name), provider });
const nameOfContract = id => Object.keys(CONTRACTS).find(k => CONTRACTS[k].id === id) || null;

function tokenId(x) {
  if (TOKENS[x]) return TOKENS[x];
  if (isAddr(x)) return x;
  throw new Error(`Unknown token "${x}". Use one of ${Object.keys(TOKENS).join(', ')} or a token address.`);
}
function addrOrNone(x, what) {
  if (x === 'none') return '';
  if (!isAddr(x)) throw new Error(`${what}: give a Koinos address (starts with 1) or the word none.`);
  return x;
}
function pct(x, what) {
  const n = Number(x);
  if (!Number.isFinite(n) || !(n === 0 || (n >= 5 && n <= 90))) throw new Error(`${what} must be 0 (off) or 5 to 90 (percent).`);
  return Math.round(n * 100);
}

// action -> [contract, entry point, args builder, plain words]. The builder may read the chain (async).
const ACTIONS = {
  'pool accept-owner': () => ['pool', 'accept_owner', {}, 'Accept the owner role of the pool (this cold wallet becomes the owner)'],
  'pool propose-owner': ([a]) => ['pool', 'propose_owner', { owner: addrOrNone(a, 'propose-owner') }, a === 'none' ? 'Cancel a proposed pool owner change' : `Offer the pool owner role to ${a}`],
  'pool pause': () => ['pool', 'set_paused', { value: true }, 'Pause swaps and deposits in every pool'],
  'pool resume': () => ['pool', 'set_paused', { value: false }, 'Resume swaps and deposits in every pool'],
  'pool pause-token': ([t]) => ['pool', 'set_token_paused', { token: tokenId(t), value: true }, `Pause every pool that holds ${t}`],
  'pool resume-token': ([t]) => ['pool', 'set_token_paused', { token: tokenId(t), value: false }, `Resume every pool that holds ${t}`],
  'pool set-guardian': ([a]) => ['pool', 'set_guardian', { value: addrOrNone(a, 'set-guardian') }, a === 'none' ? 'Remove the guardian' : `Make ${a} the pause-only guardian`],
  'pool set-limits': ([o, p, w]) => {
    const win = Number(w || 0);
    if (!Number.isInteger(win) || !(win === 0 || (win >= 5 && win <= 1440))) throw new Error('window must be 0 (one hour) or 5 to 1440 minutes.');
    return ['pool', 'set_limits', { outflow_bps: pct(o, 'outflow limit'), price_bps: pct(p, 'price limit'), window_s: String(win * 60) }, `Set limits: outflow ${Number(o) || 'off'}%, price move ${Number(p) || 'off'}%, window ${win || 60} min`];
  },
  'pool set-fee-collector': ([a]) => {
    const v = addrOrNone(a, 'set-fee-collector');
    return ['pool', 'set_fee_settings', { fee_to: v, collector: v }, v ? `Let ${a} auto-claim the owner fees (and receive them)` : 'Turn auto-claim off'];
  },
  'pool claim-fees': ([x, y], ctx) => ['pool', 'claim_owner_fees', { token_a: tokenId(x), token_b: tokenId(y), to: ctx.owner }, `Claim the owner fees of ${x}/${y} to this cold wallet`],
  'pool announce-upgrade': () => ['pool', 'announce_upgrade', {}, 'Announce a pool code upgrade (public)'],
  'pool cancel-upgrade': () => ['pool', 'cancel_upgrade', {}, 'Cancel the announced pool upgrade'],
  'pool enable-delay': () => ['pool', 'enable_upgrade_delay', {}, 'Switch ON the one-way upgrade delay (can never be switched off)'],
  'baskets accept-owner': () => ['baskets', 'accept_owner', {}, 'Accept the owner role of Baskets'],
  'baskets propose-owner': ([a]) => ['baskets', 'propose_owner', { value: addrOrNone(a, 'propose-owner') }, a === 'none' ? 'Cancel a proposed Baskets owner change' : `Offer the Baskets owner role to ${a}`],
  'baskets fee-to': async ([a], ctx) => {
    if (!isAddr(a)) throw new Error('fee-to: give the wallet that should receive Baskets payments.');
    const s = (await contractOf('baskets', ctx.provider).functions.get_settings()).result || {};
    return ['baskets', 'set_settings', { fee_to: a, price_per_week: s.price_per_week, max_active: s.max_active, request_fee: s.request_fee }, `Send Baskets payments to ${a} (price, limit and request fee unchanged)`];
  },
  'baskets announce-upgrade': () => ['baskets', 'announce_upgrade', {}, 'Announce a Baskets code upgrade (public)'],
  'baskets cancel-upgrade': () => ['baskets', 'cancel_upgrade', {}, 'Cancel the announced Baskets upgrade'],
  'votes accept-owner': () => ['votes', 'accept_owner', {}, 'Accept the owner role of Roadmap votes'],
  'votes propose-owner': ([a]) => ['votes', 'propose_owner', { value: addrOrNone(a, 'propose-owner') }, a === 'none' ? 'Cancel a proposed Votes owner change' : `Offer the Votes owner role to ${a}`],
  'votes announce-upgrade': () => ['votes', 'announce_upgrade', {}, 'Announce a Votes code upgrade (public)'],
  'votes cancel-upgrade': () => ['votes', 'cancel_upgrade', {}, 'Cancel the announced Votes upgrade'],
};

/** Build the unsigned transaction file for one action (online). */
async function prepare(contractName, action, rest, { owner, provider }) {
  if (!isAddr(owner)) throw new Error('Give the cold owner address with --owner 1...');
  const f = ACTIONS[`${contractName} ${action}`];
  if (!f) throw new Error(`Unknown action "${contractName} ${action}". Known: ${Object.keys(ACTIONS).join(' | ')}`);
  const [cname, entry, args, words] = await f(rest, { owner, provider });
  const { operation } = await contractOf(cname, provider).functions[entry](args, { onlyOperation: true });
  const tx = { header: { payer: owner }, operations: [operation] };
  const chainId = await provider.getChainId();
  if (chainId !== MAINNET_CHAIN_ID) throw new Error('The node is not on Koinos mainnet. Nothing prepared.');
  const rc = BigInt(await provider.getAccountRc(owner));
  if (rc < 100000000n) throw new Error(`The cold wallet ${owner} has less than 1 KOIN of mana. Send it about 20 KOIN first.`);
  tx.header.rc_limit = String(rc < MAX_RC ? rc : MAX_RC);
  tx.header.chain_id = chainId;
  const prepared = await Transaction.prepareTransaction(tx, provider, owner);
  return { kind: 'afp-cold-unsigned', words: [words], contract: cname, transaction: prepared };
}

/** Everything sign checks before it asks for YES. Throws with plain words on any problem. Returns what to show. */
function checkUnsigned(file, signerAddress) {
  if (!file || file.kind !== 'afp-cold-unsigned' || !file.transaction) throw new Error('This is not an unsigned file made by "cold.js prepare".');
  const tx = file.transaction;
  if (tx.signatures && tx.signatures.length) throw new Error('This file is already signed.');
  if (!tx.header || tx.header.chain_id !== MAINNET_CHAIN_ID) throw new Error('This transaction is not for Koinos mainnet. Refused.');
  if (tx.header.payer !== signerAddress) throw new Error(`This transaction is paid by ${tx.header.payer}, not by this key's wallet ${signerAddress}. Refused.`);
  if (BigInt(tx.header.rc_limit || 0) > MAX_RC) throw new Error('This transaction may use more than 20 KOIN of mana. Refused.');
  if (!Array.isArray(tx.operations) || tx.operations.length !== 1) throw new Error('Exactly one operation is expected. Refused.');
  const op = tx.operations[0];
  if (!op.call_contract) throw new Error('Only contract calls are signed here (no transfers, no uploads). Refused.');
  const cname = nameOfContract(op.call_contract.contract_id);
  if (!cname) throw new Error(`Contract ${op.call_contract.contract_id} is not one of ours. Refused.`);
  return { cname, op };
}

/** Rebuild the id from the file's own header and operations: an edited file no longer matches. */
async function recomputeId(tx) {
  const copy = JSON.parse(JSON.stringify(tx));
  delete copy.id;
  delete copy.header.operation_merkle_root;
  const again = await Transaction.prepareTransaction(copy, undefined, copy.header.payer);
  return again.id;
}

async function decode(cname, op) {
  const c = new Contract({ id: CONTRACTS[cname].id, abi: abiOf(cname) });
  const d = await c.decodeOperation(op);
  return `${cname}.${d.name}(${JSON.stringify(d.args || {})})`;
}

async function sign(file, wif, confirm) {
  const signer = Signer.fromWif(wif);
  const address = signer.getAddress();
  const { cname, op } = checkUnsigned(file, address);
  const id = await recomputeId(file.transaction);
  if (id !== file.transaction.id) throw new Error('The file was changed after it was prepared (its id does not match). Refused.');
  const what = await decode(cname, op);
  const ok = await confirm([`Wallet: ${address}`, `Action: ${(file.words || []).join('; ')}`, `Exactly: ${what}`, `Mana limit: ${Number(BigInt(file.transaction.header.rc_limit)) / 1e8} KOIN`]);
  if (!ok) throw new Error('Cancelled. Nothing signed.');
  const signed = await signer.signTransaction(JSON.parse(JSON.stringify(file.transaction)));
  return { kind: 'afp-cold-signed', words: file.words, contract: cname, transaction: signed };
}

/** The signature must recover to the payer, and the id must still match (online, before sending). */
async function checkSigned(file) {
  if (!file || file.kind !== 'afp-cold-signed' || !file.transaction) throw new Error('This is not a signed file made by "cold.js sign".');
  const tx = file.transaction;
  if (!tx.signatures || tx.signatures.length !== 1) throw new Error('Exactly one signature is expected.');
  checkUnsigned({ kind: 'afp-cold-unsigned', transaction: { ...tx, signatures: [] } }, tx.header.payer);
  if (await recomputeId(tx) !== tx.id) throw new Error('The file was changed after it was prepared. Refused.');
  const signers = await Signer.recoverAddresses(tx);
  if (!signers.includes(tx.header.payer)) throw new Error('The signature is not from the paying wallet. Refused.');
  return tx;
}

// signing must happen with the network off: any non-internal IPv4/IPv6 address other than link-local means online
function looksOnline(ifaces = os.networkInterfaces()) {
  for (const list of Object.values(ifaces)) for (const a of list || []) {
    if (a.internal) continue;
    if (a.family === 'IPv4' || a.family === 4) { if (!a.address.startsWith('169.254.')) return true; }
    else if (!/^fe80:/i.test(a.address)) return true;
  }
  return false;
}

function keygen(dir) {
  const keyFile = path.join(dir, 'cold-owner.key');
  if (fs.existsSync(keyFile)) throw new Error(`${keyFile} already exists. Not overwritten.`);
  const signer = new Signer({ privateKey: crypto.randomBytes(32).toString('hex') });
  fs.writeFileSync(keyFile, signer.getPrivateKey('wif') + '\n', { mode: 0o600 });
  fs.writeFileSync(path.join(dir, 'cold-owner-address.txt'), signer.getAddress() + '\n');
  return signer.getAddress();
}

const ask = lines => new Promise(res => {
  console.log('\n' + lines.join('\n') + '\n');
  const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
  rl.question('Sign this? Type YES to sign: ', a => { rl.close(); res(a.trim() === 'YES'); });
});
const outName = (f, tag) => f.replace(/(\.unsigned)?\.json$/i, '') + `.${tag}.json`;

async function main(argv) {
  const [cmd, ...rest] = argv;
  const flag = k => { const i = rest.indexOf(k); if (i < 0) return null; const v = rest[i + 1]; rest.splice(i, 2); return v; };
  const offlineOk = rest.includes('--network-is-off') ? (rest.splice(rest.indexOf('--network-is-off'), 1), true) : false;
  if (cmd === 'keygen' || cmd === 'sign') {
    if (looksOnline() && !offlineOk) throw new Error('This PC looks connected to a network. Turn Wi-Fi off and unplug the cable, then run this again. (If it really is off, add --network-is-off.)');
  }
  if (cmd === 'keygen') {
    const dir = rest[0]; if (!dir || !fs.existsSync(dir)) throw new Error('Give the USB folder, for example: node cold\\cold.js keygen E:\\');
    const a = keygen(dir);
    console.log(`Cold owner wallet made: ${a}\nKey saved on the stick as cold-owner.key; the address is in cold-owner-address.txt.\nCopy BOTH files to your second stick now, and keep it in another place.`);
  } else if (cmd === 'prepare') {
    const owner = flag('--owner'), out = flag('--out');
    if (!out) throw new Error('Say where to save it: --out E:\\todo.json');
    const [cname, action, ...args] = rest;
    const provider = new Provider(RPC);
    const file = await prepare(cname, action, args, { owner, provider });
    fs.writeFileSync(out, JSON.stringify(file, null, 2));
    console.log(`Saved ${out}\n  ${file.words.join('; ')}\nTake it to the signing PC (network off) and run: node cold\\cold.js sign ${out} <key file>`);
  } else if (cmd === 'sign') {
    const [f, keyFile] = rest;
    const file = JSON.parse(fs.readFileSync(f, 'utf8'));
    const signed = await sign(file, fs.readFileSync(keyFile, 'utf8').trim(), ask);
    const out = outName(f, 'signed');
    fs.writeFileSync(out, JSON.stringify(signed, null, 2));
    console.log(`Signed. Saved ${out}\nUnplug the key stick. On the normal PC run: node cold\\cold.js send ${out}`);
  } else if (cmd === 'send') {
    const file = JSON.parse(fs.readFileSync(rest[0], 'utf8'));
    const tx = await checkSigned(file);
    const provider = new Provider(RPC);
    const { transaction } = await provider.sendTransaction(tx);
    console.log(`Sent ${transaction.id}: ${(file.words || []).join('; ')}\nWaiting for the block...`);
    await transaction.wait('byBlock', 120000);
    console.log('Done. It is on the chain.');
  } else {
    console.log('Commands: keygen <usb folder> | prepare <pool|baskets|votes> <action> [args] --owner <cold address> --out <file> | sign <file> <key file> | send <signed file>\nActions: ' + Object.keys(ACTIONS).join(' | '));
  }
}

if (require.main === module) main(process.argv.slice(2)).catch(e => { console.error(e.message); process.exit(1); });
module.exports = { ACTIONS, CONTRACTS, TOKENS, MAINNET_CHAIN_ID, MAX_RC, prepare, checkUnsigned, recomputeId, sign, checkSigned, looksOnline, keygen, outName };
