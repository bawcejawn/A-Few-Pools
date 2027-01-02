// Cold owner kit (Carl 2026-12-15): the owner key of the pool, Baskets and Votes contracts lives on USB sticks and is
// only ever used on a "signing PC" whose network is OFF while the key stick is plugged in.
//
//   On the signing PC, network off:   node cold\cold.js keygen E:\ F:\        (once: encrypted key on E:, address on plain F:)
//   On the normal PC:                 node cold\cold.js prepare pool pause --owner <cold address> --out F:\todo.json
//   On the signing PC, network off:   node cold\cold.js sign F:\todo.json E:\cold-owner.key
//   On the normal PC:                 node cold\cold.js send F:\todo.signed.json
//
// prepare reads the chain (nonce, mana, chain id) and writes an UNSIGNED transaction plus a plain-words summary.
// sign never touches the network: it rebuilds the transaction id from the file itself (an inconsistent file is
// refused), and builds the screen from the decoded operation bytes, so READING THE SCREEN is the real check; asks for YES, and writes the signed copy. send checks the signature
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
// wallets the summary names instead of warning about (anything else gets a loud warning line)
const KNOWN = { '17sSArs9dkLDbDjt9Vj3vjKz3Uw3o7pvQJ': 'the bot wallet' };
for (const [k, v] of Object.entries(TOKENS)) KNOWN[v] = `the ${k} token`;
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

// What sign accepts, rebuilt from the DECODED operation (never from words in the file). Anything else is refused.
const pctOf = b => (Number(b || 0) ? Number(b) / 100 + '%' : 'off');
const SIGNABLE = {
  'pool accept_owner': () => 'Accept the owner role of the pool',
  'pool propose_owner': a => (a.owner ? ['Offer the pool owner role to', a.owner] : 'Cancel a proposed pool owner change'),
  'pool set_paused': a => (a.value ? 'PAUSE swaps and deposits in every pool' : 'RESUME swaps and deposits in every pool'),
  'pool set_token_paused': a => [(a.value ? 'PAUSE' : 'RESUME') + ' every pool that holds token', a.token],
  'pool set_guardian': a => (a.value ? ['Make this wallet the pause-only guardian:', a.value] : 'Remove the guardian'),
  'pool set_limits': a => `Set limits: outflow ${pctOf(a.outflow_bps)}, price move ${pctOf(a.price_bps)}, window ${Number(a.window_s || 0) ? Number(a.window_s) / 60 + ' min' : '60 min'}`,
  'pool set_fee_settings': a => (a.collector || a.fee_to ? ['Auto-claim of owner fees: collector', a.collector || '(none)', 'fees go to', a.fee_to || '(none)'] : 'Turn auto-claim of owner fees off'),
  'pool claim_owner_fees': a => ['Claim the owner fees of the pool with tokens', a.token_a, 'and', a.token_b, 'to', a.to],
  'pool announce_upgrade': () => 'Announce a pool code upgrade (public)',
  'pool cancel_upgrade': () => 'Cancel the announced pool upgrade',
  'pool enable_upgrade_delay': () => 'Switch ON the one-way pool upgrade delay (it can never be switched off)',
  'baskets accept_owner': () => 'Accept the owner role of Baskets',
  'baskets propose_owner': a => (a.value ? ['Offer the Baskets owner role to', a.value] : 'Cancel a proposed Baskets owner change'),
  'baskets set_settings': a => ['Baskets settings: payments go to', a.fee_to, `price per week ${Number(a.price_per_week || 0) / 1e8}, at most ${a.max_active || 0} at once, request fee ${Number(a.request_fee || 0) / 1e8}`],
  'baskets announce_upgrade': () => 'Announce a Baskets code upgrade (public)',
  'baskets cancel_upgrade': () => 'Cancel the announced Baskets upgrade',
  'votes accept_owner': () => 'Accept the owner role of Roadmap votes',
  'votes propose_owner': a => (a.value ? ['Offer the Votes owner role to', a.value] : 'Cancel a proposed Votes owner change'),
  'votes announce_upgrade': () => 'Announce a Votes code upgrade (public)',
  'votes cancel_upgrade': () => 'Cancel the announced Votes upgrade',
};
// Fields each sign screen shows. Any other decoded field must be empty, so nothing can hide behind the screen
// (e.g. claim_owner_fees.hold_token, set_limits.set_at_s).
const SHOWN = {
  'pool propose_owner': ['owner'], 'pool set_paused': ['value'], 'pool set_token_paused': ['token', 'value'],
  'pool set_guardian': ['value'], 'pool set_limits': ['outflow_bps', 'price_bps', 'window_s'],
  'pool set_fee_settings': ['collector', 'fee_to'], 'pool claim_owner_fees': ['token_a', 'token_b', 'to'],
  'baskets propose_owner': ['value'], 'baskets set_settings': ['fee_to', 'price_per_week', 'max_active', 'request_fee'],
  'votes propose_owner': ['value'],
};
const isEmpty = v => v === undefined || v === null || v === false || v === '' || v === 0 || v === '0' || (Array.isArray(v) && !v.length) || (typeof v === 'object' && !Array.isArray(v) && !Object.keys(v).length);
/** Plain-words lines for a decoded call; every address gets its own line, unknown ones a warning. */
function describe(cname, d, signer) {
  const f = SIGNABLE[`${cname} ${d.name}`];
  if (!f) throw new Error(`${cname}.${d.name} is not an owner action this kit signs. Refused.`);
  const shown = SHOWN[`${cname} ${d.name}`] || [];
  for (const [k, v] of Object.entries(d.args || {})) if (!shown.includes(k) && !isEmpty(v)) throw new Error(`The file sets "${k}", which this screen would not show. Refused.`);
  const out = f(d.args || {});
  if (typeof out === 'string') return [out];
  const lines = [];
  for (const part of out) {
    if (isAddr(part)) lines.push(part === signer ? `    ${part}  (this cold wallet)` : KNOWN[part] ? `    ${part}  (${KNOWN[part]})` : `    ${part}  <-- NOT a wallet this kit knows. Only sign if YOU typed this address.`);
    else lines.push(part);
  }
  return lines;
}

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
  const only = (o, keys, what) => { for (const k of Object.keys(o || {})) if (!keys.includes(k)) throw new Error(`Unexpected field "${k}" in the ${what}. Refused.`); };
  only(tx, ['id', 'header', 'operations', 'signatures'], 'transaction');
  only(tx.header, ['chain_id', 'rc_limit', 'nonce', 'operation_merkle_root', 'payer'], 'header (no payee allowed)');
  if (tx.signatures && tx.signatures.length) throw new Error('This file is already signed.');
  if (!/^[1-9]\d*$/.test(String((tx.header || {}).rc_limit || ''))) throw new Error('The mana limit is not a plain positive number. Refused.');
  if (!tx.header || tx.header.chain_id !== MAINNET_CHAIN_ID) throw new Error('This transaction is not for Koinos mainnet. Refused.');
  if (tx.header.payer !== signerAddress) throw new Error(`This transaction is paid by ${tx.header.payer}, not by this key's wallet ${signerAddress}. Refused.`);
  if (BigInt(tx.header.rc_limit || 0) > MAX_RC) throw new Error('This transaction may use more than 20 KOIN of mana. Refused.');
  if (!Array.isArray(tx.operations) || tx.operations.length !== 1) throw new Error('Exactly one operation is expected. Refused.');
  const op = tx.operations[0];
  if (!op || typeof op !== 'object' || Object.keys(op).length !== 1 || !op.call_contract) throw new Error('Only contract calls are signed here (no transfers, no uploads). Refused.');
  only(op.call_contract, ['contract_id', 'entry_point', 'args'], 'contract call');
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
  return c.decodeOperation(op);
}

async function sign(file, wif, confirm) {
  const signer = Signer.fromWif(wif);
  const address = signer.getAddress();
  const { cname, op } = checkUnsigned(file, address);
  const id = await recomputeId(file.transaction);
  if (id !== file.transaction.id) throw new Error('The file was changed after it was prepared (its id does not match). Refused.');
  const d = await decode(cname, op);
  const lines = describe(cname, d, address); // from the signed bytes only, never from words in the file
  const ok = await confirm([`Signing wallet: ${address}`, `Contract: ${cname} (${CONTRACTS[cname].id})`, 'What it does:', ...lines.map(l => '  ' + l), `Mana limit: ${Number(BigInt(file.transaction.header.rc_limit)) / 1e8} KOIN`]);
  if (!ok) throw new Error('Cancelled. Nothing signed.');
  const signed = await signer.signTransaction(JSON.parse(JSON.stringify(file.transaction)));
  return { kind: 'afp-cold-signed', words: lines, contract: cname, transaction: signed };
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
function onlineAdapters(ifaces = os.networkInterfaces()) {
  const names = [];
  for (const [name, list] of Object.entries(ifaces)) for (const a of list || []) {
    if (a.internal) continue;
    const up = (a.family === 'IPv4' || a.family === 4) ? !a.address.startsWith('169.254.') : !/^fe80:/i.test(a.address);
    if (up && !names.includes(name)) names.push(name);
  }
  return names;
}
const looksOnline = ifaces => onlineAdapters(ifaces).length > 0;

// The key file is encrypted with a passphrase (scrypt + AES-256-GCM), so a lost or stolen stick alone is useless.
const SCRYPT = { N: 1 << 17, r: 8, p: 1, maxmem: 512 * 1024 * 1024 };
function encryptKey(wif, pass) {
  const salt = crypto.randomBytes(16), iv = crypto.randomBytes(12);
  const k = crypto.scryptSync(pass, salt, 32, SCRYPT);
  const c = crypto.createCipheriv('aes-256-gcm', k, iv);
  const ct = Buffer.concat([c.update(wif, 'utf8'), c.final()]);
  return JSON.stringify({ kind: 'afp-cold-key', v: 1, salt: salt.toString('hex'), iv: iv.toString('hex'), tag: c.getAuthTag().toString('hex'), ct: ct.toString('hex') });
}
function decryptKey(text, pass) {
  let j; try { j = JSON.parse(text); } catch (e) { throw new Error('This is not a cold key file made by "cold.js keygen".'); }
  if (!j || j.kind !== 'afp-cold-key') throw new Error('This is not a cold key file made by "cold.js keygen".');
  const k = crypto.scryptSync(pass, Buffer.from(j.salt, 'hex'), 32, SCRYPT);
  const d = crypto.createDecipheriv('aes-256-gcm', k, Buffer.from(j.iv, 'hex'));
  d.setAuthTag(Buffer.from(j.tag, 'hex'));
  try { return Buffer.concat([d.update(Buffer.from(j.ct, 'hex')), d.final()]).toString('utf8'); } catch (e) { throw new Error('Wrong passphrase.'); }
}
function keygen(keyDir, addrDir, pass) {
  if (!pass || pass.length < 10) throw new Error('The passphrase must be at least 10 characters.');
  const keyFile = path.join(keyDir, 'cold-owner.key');
  if (fs.existsSync(keyFile)) throw new Error(`${keyFile} already exists. Not overwritten.`);
  if (path.resolve(keyDir) === path.resolve(addrDir)) throw new Error('Put the address file on a different stick from the key.');
  const signer = new Signer({ privateKey: crypto.randomBytes(32).toString('hex') });
  fs.writeFileSync(keyFile, encryptKey(signer.getPrivateKey('wif'), pass) + '\n', { mode: 0o600 });
  fs.writeFileSync(path.join(addrDir, 'cold-owner-address.txt'), signer.getAddress() + '\n');
  return signer.getAddress();
}

const prompt = q => new Promise(res => { const rl = readline.createInterface({ input: process.stdin, output: process.stdout }); rl.question(q, a => { rl.close(); res(a); }); });
// Same, but what you type is not shown (for the passphrase).
const secret = q => new Promise(res => {
  const rl = readline.createInterface({ input: process.stdin, output: process.stdout, terminal: true });
  rl._writeToOutput = str => { if (str.includes(q)) rl.output.write(q); };
  rl.question(q, a => { rl.output.write('\n'); rl.close(); res(a); });
});
const ask = async lines => { console.log('\n' + lines.join('\n') + '\n'); return (await prompt('Sign this? Type YES to sign: ')).trim() === 'YES'; };
// keygen and sign: the network must be off. Adapters that still have an address are listed (a virtual adapter
// such as "vEthernet" or "VirtualBox" may show even with Wi-Fi off); going on needs a typed confirmation.
async function offlineGate() {
  const names = onlineAdapters();
  if (!names.length) return;
  console.log(`These network adapters still have an address: ${names.join(', ')}.\nTurn Wi-Fi off and unplug the cable. If what is left is only a virtual adapter (vEthernet, VirtualBox, VMware), this PC is still offline.`);
  if ((await prompt('Type OFFLINE if the Wi-Fi is off and the cable is unplugged: ')).trim() !== 'OFFLINE') throw new Error('Stopped. Turn the network off first.');
}
const outName = (f, tag) => f.replace(/(\.unsigned)?\.json$/i, '') + `.${tag}.json`;

async function main(argv) {
  const [cmd, ...rest] = argv;
  const flag = k => { const i = rest.indexOf(k); if (i < 0) return null; const v = rest[i + 1]; rest.splice(i, 2); return v; };
  if (cmd === 'keygen' || cmd === 'sign') await offlineGate();
  if (cmd === 'keygen') {
    const [dir, addrDir] = rest;
    if (!dir || !fs.existsSync(dir) || !addrDir || !fs.existsSync(addrDir)) throw new Error('Give the key stick and a different (plain) stick, for example: node cold\\cold.js keygen E:\\ F:\\');
    const p1 = await secret('Choose a passphrase (10+ characters; write it on paper, keep the paper apart from the sticks): ');
    const p2 = await secret('Type it again: ');
    if (p1 !== p2) throw new Error('The two passphrases differ. Nothing made.');
    const a = keygen(dir, addrDir, p1);
    console.log(`Cold owner wallet made: ${a}\nThe encrypted key is on the key stick as cold-owner.key. The address is on the plain stick in cold-owner-address.txt.\nCopy cold-owner.key to your second key stick now and keep it in another place. Never plug a key stick into your normal PC.`);
  } else if (cmd === 'prepare') {
    const owner = flag('--owner'), out = flag('--out');
    if (!out) throw new Error('Say where to save it: --out F:\\todo.json (F: = the plain stick, never a key stick)');
    const [cname, action, ...args] = rest;
    const provider = new Provider(RPC);
    const file = await prepare(cname, action, args, { owner, provider });
    fs.writeFileSync(out, JSON.stringify(file, null, 2));
    console.log(`Saved ${out}\n  ${file.words.join('; ')}\nThe signing PC shows what the file really does: check it matches. Take it to the signing PC (network off) and run: node cold\\cold.js sign ${out} <key file>`);
  } else if (cmd === 'sign') {
    const [f, keyFile] = rest;
    const file = JSON.parse(fs.readFileSync(f, 'utf8'));
    const wif = decryptKey(fs.readFileSync(keyFile, 'utf8').trim(), await secret('Passphrase (not shown as you type): '));
    const signed = await sign(file, wif, ask);
    const out = outName(f, 'signed');
    fs.writeFileSync(out, JSON.stringify(signed, null, 2));
    console.log(`Signed. Saved ${out}\nUnplug the key stick. On the normal PC run: node cold\\cold.js send ${out}`);
  } else if (cmd === 'send') {
    const file = JSON.parse(fs.readFileSync(rest[0], 'utf8'));
    const tx = await checkSigned(file);
    const provider = new Provider(RPC);
    const { transaction } = await provider.sendTransaction(tx);
    console.log(`Sent ${transaction.id}.\nWaiting for the block...`);
    await transaction.wait('byBlock', 120000);
    console.log('Done. It is on the chain.');
  } else {
    console.log('Commands: keygen <key stick> <plain stick> | prepare <pool|baskets|votes> <action> [args] --owner <cold address> --out <file> | sign <file> <key file> | send <signed file>\nActions: ' + Object.keys(ACTIONS).join(' | '));
  }
}

if (require.main === module) main(process.argv.slice(2)).catch(e => { console.error(e.message); process.exit(1); });
module.exports = { ACTIONS, SIGNABLE, CONTRACTS, TOKENS, MAINNET_CHAIN_ID, MAX_RC, prepare, checkUnsigned, recomputeId, sign, checkSigned, looksOnline, onlineAdapters, keygen, encryptKey, decryptKey, outName };
