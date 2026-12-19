// Harbinger TESTNET rehearsal of the pool contract upgrade (v1 -> v2), step by step. Run on your PC from this folder.
// It refuses to run against mainnet. Testnet keys live in testnet-keys.json next to this file (never printed,
// never committed, worthless tokens). Every step that sends a transaction says what it will do and asks first.
//
//   node testnet.js keys          make 4 testnet-only keys (owner, contract, token, trader); prints addresses only
//   node testnet.js check         READ-ONLY: which Harbinger node answers, balances and mana of the 4 keys
//   node testnet.js fund          owner sends tKOIN to the other 3 keys (for their mana)
//   node testnet.js setup         deploys a test token and TODAY'S mainnet pool code (v1), fills a tKOIN pool,
//                                 makes a trade, and shows the AB-005 problem with 1 satoshi
//   node testnet.js upgrade       uploads v2 to the same address with the new permission flags, checks storage
//   node testnet.js checks        the v2 safety checklist (refusals, pause, fee changes and caps, exact-output swap,
//                                 price oracle, payouts, no stuck lock)
//   node testnet.js announce      owner announces an upgrade (delay off: uploads open at once, for 24 hours)
//   node testnet.js reupload      inside the open window: the owner pays, the contract key signs, v2 is uploaded again; proves future upgrades still work
//   node testnet.js cancel        owner cancels the announcement (always do this after an upload)
//   node testnet.js delay-on      TESTNET rehearsal of the one-way switch: turns the 24-hour delay on for good,
//                                 then proves an upload right after an announcement is refused
//
// Node: set HARBINGER_RPC to use a specific Harbinger node (for example the one in Kondor's settings).
//
// MAINNET PRACTICE (while Harbinger is down): add --mainnet-practice to every command, e.g.
//   node testnet.js keys --mainnet-practice
// Same steps on MAINNET, but on a brand-new THROWAWAY contract made from keys this script generates (practice-keys.json),
// with tiny amounts (1 KOIN of liquidity). It can never touch the real pool: it only signs with its own new keys, and it
// refuses outright if any of them is the real pool's address. Only the practice OWNER key needs KOIN from you: it pays
// the mana of the contract and token keys (mana is not spent, it recharges), and "fund" gives the trader 3 KOIN for its
// own mana. "check" says exactly how much to send.
// Extra steps: "withdraw" (owner takes the liquidity and fees back) and "sweep <your address>" (sends the KOIN back).
// Node: set KOINOS_RPC to use a specific mainnet node.
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const readline = require('readline');
const { Provider, Signer, Contract, Transaction, utils } = require('koilib');
const E8_ = 100000000n;

const HERE = __dirname;
const PRACTICE = process.argv.includes('--mainnet-practice');
const LIVE_POOL = '17JXKTCKbhAemkUnU7414frEXBj2X6DebR'; // the real A Few Pools contract (js/pools-config.js): never touched
const LIVE_OWNER = '1AWBxG97KSXZmeYKRTX8LnCRY9g3R8wjSU';
const NET = PRACTICE ? 'mainnet (practice contract)' : 'Harbinger';
const CI_FILES = process.env.TESTNET_CI_FILES === '1' ? 'ci-' : ''; // the CI rehearsal uses its own files, never yours
const KEYS = path.join(HERE, CI_FILES + (PRACTICE ? 'practice-keys.json' : 'testnet-keys.json'));
const STATE = path.join(HERE, CI_FILES + (PRACTICE ? 'practice-state.json' : 'testnet-state.json'));
const KOIN_LIQ = PRACTICE ? 1n : 10n;            // KOIN put in the first liquidity
const PRACTICE_TRADER = 3n;                      // practice: KOIN the owner gives the trader for its own mana
const EXACT_OUT = PRACTICE ? E8_ / 100n : E8_;   // the exact-output swap check buys this much KOIN
const FIX = path.join(HERE, '..', '..', 'integration', 'fixtures');
const V1_WASM = fs.readFileSync(path.join(FIX, 'pool-v1.wasm'));
const V1_ABI = require(path.join(FIX, 'pool-v1-abi.json'));
const V2_WASM = fs.readFileSync(path.join(HERE, 'build', 'release', 'pool.wasm'));
// RUN 5 AB-123: from v5 an announcement names the code to upload (sha256, base64url) and the three authorize flags
const ANNOUNCE = { code_sha256: require('crypto').createHash('sha256').update(V2_WASM).digest('base64url'), authorizes_call_contract: true, authorizes_transaction_application: true, authorizes_upload_contract: true };
const V2_ABI = require('./build/pool-abi.json');
const TOKEN_WASM = fs.readFileSync(path.join(FIX, 'kcs4-token.wasm'));
const TOKEN_ABI = require(path.join(FIX, 'kcs4-token-abi.json'));
const KOIN_ABI = TOKEN_ABI; // balance_of / transfer / approve have the same shape
const MAINNET_CHAIN = 'EiBZK_GGVP0H_fXVAM3j6EAuz3-B-l3ejxRSewi7qIBfSA==';
const HARBINGER_CHAIN = 'EiBncD4pKRIQWco_WRqo5Q-xnXR7JuO3PtZv983mKdKHSQ==';
const NODES = PRACTICE ? [process.env.KOINOS_RPC, 'https://api.koinos.io'].filter(Boolean)
  : [process.env.HARBINGER_RPC, 'https://harbinger-api.koinos.io', 'https://api.harbinger.koinos.io'].filter(Boolean);
const SYM = PRACTICE ? 'KOIN' : 'tKOIN';
// practice: every message reads as the practice run (KOIN not tKOIN, the next command carries --mainnet-practice)
const practiceText = t => String(t).replace(/node testnet\.js [a-z-]+[^\n]*/g, m => (m.includes('--mainnet-practice') ? m : m.replace(/^node testnet\.js [a-z-]+/, '$& --mainnet-practice')))
  .replace(/All Harbinger steps passed\. Send me the whole output: mainnet is next\./, 'All practice steps passed. Next: node testnet.js withdraw --mainnet-practice')
  .replace(/on Harbinger/g, 'on the practice contract').replace(/Harbinger/g, NET).replace(/tKOIN/g, 'KOIN')
  .replace(/testnet amounts/g, 'tiny amounts').replace(/TESTNET ONLY/g, 'PRACTICE CONTRACT ONLY').replace(/Last testnet step/g, 'Next');
if (PRACTICE) for (const k of ['log', 'error']) { const f = console[k].bind(console); console[k] = (...a) => f(...a.map(x => (typeof x === 'string' ? practiceText(x) : x))); }
const LOCAL = url => /^http:\/\/(localhost|127\.0\.0\.1)/.test(url || '');
const E8 = 100000000n;
const sha = b => crypto.createHash('sha256').update(b).digest('hex');
const fmt = (raw, d = 8) => (Number(BigInt(raw)) / 10 ** d).toLocaleString('en-US', { maximumFractionDigits: 4 });

let provider, RPC;
async function connect() {
  if (PRACTICE) return connectPractice();
  for (const url of NODES) {
    try {
      const p = new Provider([url]);
      const id = (await p.call('chain.get_chain_id', {})).chain_id;
      if (id === MAINNET_CHAIN) throw new Error(`${url} is MAINNET. This script only runs on Harbinger. Nothing was sent.`);
      if (id !== HARBINGER_CHAIN) console.log(`note: ${url} reports chain id ${id} (Harbinger may have been restarted with a new id). It is not mainnet, so continuing.`);
      // second guard: mainnet's KOIN contract address
      const koin = await p.invokeGetContractAddress('koin').then(r => r.value.address, () => '');
      // mainnet KOIN (current and earlier contract)
      if (['19GYjDBVXU7keLbYvMLazsGQn3GTWHjHkK', '15DJN4a8SgrbGhhGksSBASiSYjGnMU8dGL'].includes(koin)) throw new Error(`${url} looks like MAINNET (mainnet KOIN contract). Nothing was sent.`);
      provider = p; RPC = url; return;
    } catch (e) { if (/MAINNET/.test(e.message)) throw e; }
  }
  throw new Error(`No Harbinger node answered (${NODES.join(', ')}). In Kondor, switch to Harbinger, copy its node URL from the settings, then run:\n  $env:HARBINGER_RPC="<that url>"\nand try again.`);
}
// mainnet practice: mainnet only (or the CI's private chain), and never with a key that is the real pool or its owner
async function connectPractice() {
  for (const url of NODES) {
    try {
      const p = new Provider([url]);
      const id = (await p.call('chain.get_chain_id', {})).chain_id;
      const ci = process.env.TESTNET_CI_YES === '1' && LOCAL(url);
      if (id !== MAINNET_CHAIN && !ci) throw new Error(`${url} is not mainnet (chain id ${id}). The practice run is for mainnet only. Nothing was sent.`);
      provider = p; RPC = url;
      console.log(ci ? 'PRACTICE on the private CI chain' : '*** MAINNET PRACTICE: real KOIN, tiny amounts, throwaway contract (never the real pool) ***');
      return;
    } catch (e) { if (/Nothing was sent/.test(e.message)) throw e; }
  }
  throw new Error(`No mainnet node answered (${NODES.join(', ')}). Try again later, or set $env:KOINOS_RPC to another mainnet node.`);
}
const keys = () => {
  if (!fs.existsSync(KEYS)) throw new Error(`No ${PRACTICE ? 'practice' : 'testnet'} keys yet. Run: node testnet.js keys${PRACTICE ? ' --mainnet-practice' : ''}`);
  const k = JSON.parse(fs.readFileSync(KEYS, 'utf8'));
  const s = w => { const x = Signer.fromWif(w); x.provider = provider; return x; };
  for (const n of Object.keys(k)) if ([LIVE_POOL, LIVE_OWNER].includes(Signer.fromWif(k[n]).address)) throw new Error(`The ${n} key is a REAL A Few Pools address. Refusing to run. Nothing was sent.`);
  const K = { owner: s(k.owner), contract: s(k.contract), token: s(k.token), trader: s(k.trader) };
  if (PRACTICE) { PAYER = K.owner; PAID = [K.contract.address, K.token.address]; }
  return K;
};
// practice: the owner key pays the mana of the contract and token keys' transactions (it signs them too), so those keys
// need no KOIN (KOIN given to the contract key would be stuck once v2 is live). The trader pays for itself: its
// "a stranger is refused" checks would be meaningless with the owner's signature on them.
let PAYER = null, PAID = [];
const payerOf = s => (PAYER && PAID.includes(s.address) ? PAYER : s);
const payFor = (s, by = payerOf(s)) => (by !== s ? { payer: by.address, beforeSend: async tx => { await by.signTransaction(tx); } } : {});
const state = () => (fs.existsSync(STATE) ? JSON.parse(fs.readFileSync(STATE, 'utf8')) : {});
const save = s => { const u = state().uploads || []; if (u.length > (s.uploads || []).length) s.uploads = u; fs.writeFileSync(STATE, JSON.stringify(s, null, 2)); };
const ask = q => new Promise(r => { const rl = readline.createInterface({ input: process.stdin, output: process.stdout }); rl.question(q + ' Type yes to continue: ', a => { rl.close(); r(a.trim().toLowerCase() === 'yes'); }); });
async function confirm(what) { console.log('\n' + what); if (process.env.TESTNET_CI_YES === '1' && LOCAL(RPC)) return; if (!(await ask(PRACTICE ? `\nThis sends MAINNET transactions from the practice keys only (${RPC}). Mana is used, not spent.` : `\nThis sends testnet transactions (${RPC}).`))) { console.log('Stopped. Nothing was sent.'); process.exit(0); } }

const rcOf = async (s, by = payerOf(s)) => String(Math.floor(Number(await provider.getAccountRc(by.address)) * 0.9));
// what an upload of this many bytes needs in mana, from the node's live resource prices (null if the node does not say)
async function uploadCost(bytes) {
  try {
    const r = (await provider.call('chain.get_resource_limits', {})).resource_limit_data;
    const disk = BigInt(r.disk_storage_cost), net = BigInt(r.network_bandwidth_cost), cpu = BigInt(r.compute_bandwidth_cost);
    // stored once (disk) + carried in the transaction (network) + running the upload (measured on the CI chain: far below 1M ticks)
    return BigInt(bytes) * (disk + net) + 2000000n * cpu;
  } catch (e) { return null; }
}
const NO_MANA = 'NOT ENOUGH MANA';
async function manaGuard(s, bytes, label, by) {
  const p = by || payerOf(s), need = await uploadCost(bytes); if (need === null) return;
  const have = BigInt(await provider.getAccountRc(p.address)), want = need + need / 4n;
  if (have < want) throw new Error(`${NO_MANA} for "${label}": ${p.address} has ${fmt(have)} mana, this needs about ${fmt(want)}.\nSend about ${fmt(want - have + E8)} more ${SYM} to ${p.address} (or wait for its mana to recharge), then run this step again. Nothing was sent.`);
}
async function send(s, ops, label) {
  for (let i = 1; ; i++) {
    try {
      const tx = new Transaction({ signer: s, provider, options: { rcLimit: await rcOf(s), ...payFor(s) } });
      for (const [fn, args] of ops) await tx.pushOperation(fn, args);
      const r = await tx.send();
      await tx.wait('byBlock', 120000);
      if (r && r.reverted) throw new Error('reverted');
      if (label) console.log(`  sent: ${label}  (tx ${tx.transaction.id})`);
      return r;
    } catch (e) {
      const m = String(e.message || e);
      if (i < 6 && /pending account resources|insufficient rc/i.test(m)) { console.log(`  node still settling mana, retrying in 15 s (${i}/5)`); await new Promise(r => setTimeout(r, 15000)); continue; }
      throw e;
    }
  }
}
async function deploy(s, bytecode, abi, flags, label) {
  // flags.payer: who pays (and co-signs). Since AB-043 a pool upgrade must be paid by the owner and signed by the contract key.
  const p = flags.payer || payerOf(s);
  if (!flags.expectRefusal) await manaGuard(s, bytecode.length, label, p);
  const before = BigInt(await provider.getAccountRc(p.address));
  for (let i = 1; ; i++) {
    try {
      const c = new Contract({ id: s.address, abi, provider, signer: s, bytecode });
      const d = await c.deploy({ abi: JSON.stringify(abi), authorizesCallContract: !!flags.call, authorizesTransactionApplication: !!(flags.tx ?? flags.upload), authorizesUploadContract: !!flags.upload, rcLimit: await rcOf(s, p), ...payFor(s, p) });
      await d.transaction.wait('byBlock', 120000);
      const used = BigInt((d.receipt && d.receipt.rc_used) || 0), est = await uploadCost(bytecode.length);
      console.log(`  sent: ${label}  (tx ${d.transaction.id})\n        mana used ${fmt(used)} (had ${fmt(before)})${est ? ` (estimate was ${fmt(est)})` : ''}`);
      const st = state(); (st.uploads = st.uploads || []).push({ label, bytes: bytecode.length, rc_used: String(used), estimate: est ? String(est) : null }); save(st);
      return;
    } catch (e) {
      const m = String(e.message || e);
      if (i < 6 && /pending account resources|insufficient rc/i.test(m)) { console.log(`  node still settling mana, retrying in 15 s (${i}/5)`); await new Promise(r => setTimeout(r, 15000)); continue; }
      throw e;
    }
  }
}
async function meta(id) {
  // ask the chain directly; fall back to the meta-store service; some test nodes have neither (then known=false)
  // the chain gives the hash as "0x1220<sha256>" text (a system call) or as base64 (the RPC services); 1220 = sha256 multihash prefix
  const hex = h => (/^0x/i.test(h) ? h.slice(2) : Buffer.from(h, 'base64').toString('hex')).toLowerCase().replace(/^1220/, '');
  const norm = v => ({ known: true, hash: v.hash ? hex(String(v.hash)) : '', call: !!v.authorizes_call_contract, upload: !!v.authorizes_upload_contract, tx: !!v.authorizes_transaction_application });
  try { const r = await provider.invokeGetContractMetadata(id); return norm((r && r.value) || {}); } catch (e) {}
  for (const m of ['contract_meta_store.get_contract_meta', 'chain.get_contract_meta']) { try { return norm((await provider.call(m, { contract_id: id })).meta || {}); } catch (e) {} }
  return { known: false, hash: '', call: false, upload: false, tx: false };
}
async function codeIs(id) { // 'v1' | 'v2' | 'none' | 'other'
  const m = await meta(id);
  if (m.known) return m.hash === sha(V2_WASM) ? 'v2' : m.hash === sha(V1_WASM) ? 'v1' : m.hash ? 'other' : 'none';
  if (await stillV2()) return 'v2';
  try { await new Contract({ id, abi: V1_ABI, provider }).functions.get_owner(); return 'v1'; } catch (e) { return 'none'; }
}
const koinAddr = async () => { try { return (await provider.invokeGetContractAddress('koin')).value.address; } catch (e) { if (process.env.TESTNET_KOIN && /^http:\/\/(localhost|127\.0\.0\.1)/.test(RPC)) return process.env.TESTNET_KOIN; throw e; } };
const tok = (id, s) => new Contract({ id, abi: TOKEN_ABI, provider, signer: s });
// Harbinger and mainnet KOIN have approve; an old local test chain's KOIN does not (then the signed call is enough)
const hasApprove = {};
async function approve(id, s, spender, value) {
  if (hasApprove[id] === undefined) { try { await tok(id, s).functions.allowance({ owner: s.address, spender }); hasApprove[id] = true; } catch (e) { hasApprove[id] = false; } }
  return hasApprove[id] ? [[tok(id, s).functions.approve, { owner: s.address, spender, value }]] : [];
}
const bal = async (id, who) => BigInt((await tok(id).functions.balance_of({ owner: who })).result?.value || 0);
const P = (abi, s) => new Contract({ id: keys().contract.address, abi, provider, signer: s });
let fails = 0;
const check = (name, ok, detail) => { if (!ok) fails++; console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? '  ' + detail : ''}`); };
const refused = async (name, fn) => { try { await fn(); check(name, false, '(it went through)'); } catch (e) { const m = String(e.message || e); if (m.startsWith(NO_MANA)) throw e; if (/insufficient rc|pending account resources|insufficient mana|limit exceeded/i.test(m)) { check(name, false, '(not tested: not enough mana. Add KOIN, or wait a day, and run this step again)'); return; } check(name, true, '(' + String(e.message || e).replace(/\s+/g, ' ').slice(0, 90) + ')'); } };
const stillV2 = async () => { try { await P(V2_ABI, keys().owner).functions.get_upgrade(); return true; } catch (e) { return false; } };

const steps = {
  async keys() {
    if (fs.existsSync(KEYS)) throw new Error(`${path.basename(KEYS)} already exists. Not overwriting it.`);
    const k = {}; for (const n of ['owner', 'contract', 'token', 'trader']) k[n] = Signer.fromSeed(crypto.randomBytes(32).toString('hex')).getPrivateKey('wif');
    fs.writeFileSync(KEYS, JSON.stringify(k, null, 2), { mode: 0o600 });
    const a = n => Signer.fromWif(k[n]).address;
    for (const n of Object.keys(k)) if ([LIVE_POOL, LIVE_OWNER].includes(a(n))) { fs.rmSync(KEYS); throw new Error('A new key matched a real address (practically impossible). Run keys again.'); }
    if (PRACTICE) {
      console.log('Practice keys saved in practice-keys.json. They are throwaway keys for the practice contract only.\n');
      for (const n of Object.keys(k)) console.log(`${n.padEnd(9)} ${a(n)}`);
      console.log('\nNext: node testnet.js check   (it says exactly how much KOIN to send to the owner key)');
      return;
    }
    console.log('Testnet-only keys saved in testnet-keys.json (never use them on mainnet).\n');
    for (const n of Object.keys(k)) console.log(`${n.padEnd(9)} ${a(n)}`);
    console.log(`\nIn the Koinos Discord, channel #faucet, send this a few times (100 tKOIN each; about 700 tKOIN is enough):\n  !faucet ${a('owner')}\nThen run: node testnet.js check`);
  },
  async check() {
    await connect(); const K = keys(), koin = await koinAddr();
    console.log(`${NET} node ${RPC}\n${SYM} contract  ${koin}\n`);
    for (const [n, s] of Object.entries(K)) console.log(`${n.padEnd(9)} ${s.address}  ${SYM} ${fmt(await bal(koin, s.address)).padStart(10)}   mana ${fmt(await provider.getAccountRc(s.address)).padStart(10)}`);
    if (PRACTICE) {
      const up = async b => (await uploadCost(b)) || 0n;
      const [cT, c1, c2] = [await up(TOKEN_WASM.length), await up(V1_WASM.length), await up(V2_WASM.length)];
      console.log(`\nMana one upload needs right now: test token ${fmt(cT)}, pool v1 ${fmt(c1)}, pool v2 ${fmt(c2)}`);
      // the owner pays for: token + v1 (setup), v2 (upgrade), v2 again (reupload) and one more v2 as room for the refused
      // upload tries, plus the 1 KOIN of liquidity, the trader's 3 KOIN and the small calls; mana recharges only about
      // 20% a day, so all of it up front (plus a quarter extra)
      const need = cT + c1 + 3n * c2 + KOIN_LIQ * E8 + PRACTICE_TRADER * E8 + E8;
      const want = ((need + need / 4n) / E8 + 1n) * E8, have = await bal(koin, K.owner.address);
      if (!state().pool) console.log(have >= want ? `\nThe owner key has enough KOIN (${fmt(have)}; about ${fmt(want)} needed). Next: node testnet.js fund`
        : `\nSend ${fmt(want - have)} KOIN to the owner key ${K.owner.address}\n(about ${fmt(want)} in total; you get it back with the sweep step at the end). Then: node testnet.js fund`);
      const used = (state().uploads || []); if (used.length) console.log('\nUploads so far:\n' + used.map(u => `  ${u.label}: ${u.bytes} bytes, mana used ${fmt(u.rc_used)}`).join('\n'));
    }
    const st = state(); if (st.token) console.log(`\ntest token ${st.token}`);
    const code = await codeIs(K.contract.address).catch(() => 'none'), m = await meta(K.contract.address);
    if (code !== 'none') console.log(`pool code  ${code}${m.known ? `  call-flag ${m.call}  upload-flag ${m.upload}` : ''}`);
  },
  async fund() {
    await connect();
    if (PRACTICE) {
      const K = keys(), koin = await koinAddr();
      if ((await bal(koin, K.trader.address)) >= PRACTICE_TRADER * E8) { console.log('The trader already has its KOIN. Next: node testnet.js setup'); return; }
      await confirm(`The practice owner sends ${PRACTICE_TRADER} KOIN to the practice trader key (mana for its own swaps; it comes back with sweep).`);
      await send(K.owner, [[tok(koin, K.owner).functions.transfer, { from: K.owner.address, to: K.trader.address, value: (PRACTICE_TRADER * E8).toString() }]], 'trader funded');
      console.log('\nDone. Next: node testnet.js setup'); return;
    } const K = keys(), koin = await koinAddr();
    const have = await bal(koin, K.owner.address), want = { contract: 250n, token: 100n, trader: 20n };
    const need = Object.values(want).reduce((a, b) => a + b, 0n) * E8 + 220n * E8; // the owner keeps ~220 for its own steps and the owner-paid re-upload (AB-043)
    if (have < need) throw new Error(`The owner key has ${fmt(have)} tKOIN; it needs about ${fmt(need)}. Ask the faucet a few more times, then run fund again.`);
    await confirm(`Owner sends 250 tKOIN to the contract key, 100 to the token key and 20 to the trader (mana for their steps). The owner keeps the rest: it pays for the later re-upload.`);
    await send(K.owner, Object.entries(want).map(([n, v]) => [tok(koin, K.owner).functions.transfer, { from: K.owner.address, to: K[n].address, value: (v * E8).toString() }]), 'funding');
    console.log('\nDone. Next: node testnet.js setup');
  },
  async setup() {
    await connect(); const K = keys(), koin = await koinAddr(), st = state();
    await confirm(`1. Upload a test token (tTEST) to ${K.token.address} and mint some to the owner and trader.
2. Upload TODAY'S mainnet pool code (v1, ${sha(V1_WASM).slice(0, 12)}…) to ${K.contract.address}, owner = ${K.owner.address}.
3. Owner creates a tKOIN / tTEST pool (1% fee) and adds the first liquidity. The trader makes a swap.
4. Show the AB-005 problem: the contract key moves 1 satoshi of tTEST out of the pool, and it is sent back.`);
    if (!st.token) { await deploy(K.token, TOKEN_WASM, TOKEN_ABI, {}, 'test token uploaded'); st.token = K.token.address; save(st); }
    const T = st.token;
    if ((await bal(T, K.owner.address)) === 0n) await send(K.token, [K.owner, K.trader].map(s => [tok(T, K.token).functions.mint, { to: s.address, value: (1000000n * E8).toString() }]), 'tTEST minted');
    if ((await codeIs(K.contract.address)) === 'none') {
      await deploy(K.contract, V1_WASM, V1_ABI, {}, 'pool v1 uploaded (flags off, as on mainnet today)');
      await send(K.contract, [[P(V1_ABI, K.contract).functions.initialize, { owner: K.owner.address }]], 'initialize(owner)');
    }
    const A = koin, B = T, pv1 = P(V1_ABI, K.owner);
    if (!st.pool) {
      await send(K.owner, [[pv1.functions.create_pool, { token_a: A, token_b: B, fee_bps: 100 }]], 'create_pool tKOIN/tTEST 1%');
      await send(K.owner, [
        ...(await approve(A, K.owner, K.contract.address, (KOIN_LIQ * E8).toString())),
        [tok(B, K.owner).functions.approve, { owner: K.owner.address, spender: K.contract.address, value: (10000n * E8).toString() }],
        [pv1.functions.add_liquidity, { from: K.owner.address, token_a: A, token_b: B, amount_a: (KOIN_LIQ * E8).toString(), amount_b: (10000n * E8).toString(), min_shares: '1' }],
      ], `first liquidity: ${KOIN_LIQ} ${SYM} + 10,000 tTEST`);
      st.pool = { a: A, b: B }; save(st);
    }
    await send(K.trader, [
      [tok(B, K.trader).functions.approve, { owner: K.trader.address, spender: K.contract.address, value: (100n * E8).toString() }],
      [P(V1_ABI, K.trader).functions.swap, { from: K.trader.address, token_in: B, token_out: A, amount_in: (100n * E8).toString(), min_out: '1' }],
    ], 'trader swap: 100 tTEST -> tKOIN');
    const before = await bal(B, K.contract.address);
    let moved = false;
    try { await send(K.contract, [[tok(B, K.contract).functions.transfer, { from: K.contract.address, to: K.trader.address, value: '1' }]], 'contract key moves 1 satoshi of tTEST'); moved = (await bal(B, K.contract.address)) === before - 1n; } catch (e) {}
    if (moved) await send(K.trader, [[tok(B, K.trader).functions.transfer, { from: K.trader.address, to: K.contract.address, value: '1' }]], 'satoshi sent back');
    console.log('');
    check('v1 (today\'s mainnet code): the contract key CAN move pool tokens - this is what the upgrade fixes', moved);
    const p = (await pv1.functions.get_pool({ token_a: A, token_b: B })).result;
    st.v1 = { reserve_a: p.reserve_a, reserve_b: p.reserve_b, total_shares: p.total_shares }; save(st);
    console.log(`pool: ${fmt(p.reserve_a)} tKOIN, ${fmt(p.reserve_b)} tTEST, ${p.total_shares} shares\n\nNext: node testnet.js upgrade`);
  },
  async upgrade() {
    await connect(); const K = keys(), st = state();
    const code = await codeIs(K.contract.address);
    if (code === 'v2') { console.log('v2 is already live here. Next: node testnet.js checks'); return; }
    if (code !== 'v1') throw new Error('The contract does not run v1. Run setup first.');
    const { a, b } = st.pool;
    const pre = (await P(V1_ABI, K.owner).functions.get_pool({ token_a: a, token_b: b })).result;
    const sharesPre = (await P(V1_ABI, K.owner).functions.get_shares({ token_a: a, token_b: b, account: K.owner.address })).result?.value;
    await confirm(`Upload v2 (${sha(V2_WASM).slice(0, 12)}…) to ${K.contract.address} with authorizes_call_contract and authorizes_upload_contract ON.\nThis is exactly what the mainnet upgrade will do.`);
    await deploy(K.contract, V2_WASM, V2_ABI, { call: true, upload: true }, 'pool v2 uploaded');
    const m2 = await meta(K.contract.address);
    const post = (await P(V2_ABI, K.owner).functions.get_pool({ token_a: a, token_b: b })).result;
    const sharesPost = (await P(V2_ABI, K.owner).functions.get_shares({ token_a: a, token_b: b, account: K.owner.address })).result?.value;
    const owner = (await P(V2_ABI, K.owner).functions.get_owner()).result?.value;
    console.log('');
    if (m2.known) {
      check('v2 code is live (fingerprint matches the build)', m2.hash === sha(V2_WASM), m2.hash.slice(0, 12) + '…');
      check('call and upload permission flags are on', m2.call && m2.upload && !m2.tx);
    } else {
      check('v2 code is live (answers v2-only calls)', await stillV2());
      console.log('note: this node cannot show code fingerprints or flags; the checks step proves the flags by their effect');
    }
    check('owner unchanged', owner === K.owner.address);
    check('pool reserves and shares unchanged', post.reserve_a === pre.reserve_a && post.reserve_b === pre.reserve_b && post.total_shares === pre.total_shares && sharesPost === sharesPre);
    console.log(fails ? '\nSomething is off. Stop here and send me the output.' : '\nUpgrade worked. Next: node testnet.js checks');
  },
  async checks() {
    await connect(); const K = keys(), st = state(); const { a: A, b: B } = st.pool;
    if (!(await stillV2())) throw new Error('v2 is not live yet. Run: node testnet.js upgrade');
    await confirm('Runs the v2 checklist: swaps, a withdrawal, a fee claim, the refusals, and pause on/off. Uses small testnet amounts.');
    const pv = s => P(V2_ABI, s);
    const swap = (s, amt = 10n) => send(s, [
      [tok(B, s).functions.approve, { owner: s.address, spender: K.contract.address, value: (amt * E8).toString() }],
      [pv(s).functions.swap, { from: s.address, token_in: B, token_out: A, amount_in: (amt * E8).toString(), min_out: '1' }]]);
    let x = await bal(A, K.trader.address); await swap(K.trader);
    check('a swap pays out (the pool can still move its own tokens)', (await bal(A, K.trader.address)) > x);
    const shares = BigInt((await pv(K.owner).functions.get_shares({ token_a: A, token_b: B, account: K.owner.address })).result?.value || 0);
    x = await bal(B, K.owner.address);
    await send(K.owner, [[pv(K.owner).functions.remove_liquidity, { from: K.owner.address, token_a: A, token_b: B, shares: (shares / 20n).toString(), min_a: '1', min_b: '1' }]]);
    check('a withdrawal pays out', (await bal(B, K.owner.address)) > x);
    await send(K.owner, [[pv(K.owner).functions.claim_owner_fees, { token_a: A, token_b: B, to: K.owner.address }]]);
    check('owner fee claim goes through', true);
    x = await bal(B, K.contract.address);
    await refused('a transfer of pool tokens signed with the contract key is REFUSED (AB-005 fixed)', () => send(K.contract, [[tok(B, K.contract).functions.transfer, { from: K.contract.address, to: K.trader.address, value: '1' }]]));
    check('pool tokens unchanged after that', (await bal(B, K.contract.address)) === x);
    check('the 24-hour upgrade delay starts OFF', !((await pv(K.owner).functions.get_upgrade_delay()).result || {}).value);
    await refused('an upload with no announcement is REFUSED, even signed by the contract key', async () => { await deploy(K.contract, V2_WASM, V2_ABI, { call: true, upload: true, expectRefusal: true, payer: K.owner }, 'upload'); });
    const feesNow = async () => { const r = (await pv(K.owner).functions.get_pool({ token_a: A, token_b: B })).result; return `${r.fee_bps || 0}/${r.owner_share_bps || 0}`; };
    const setFees = (s, fee_bps, owner_share_bps) => send(s, [[pv(s).functions.set_pool_fees, { token_a: A, token_b: B, fee_bps, owner_share_bps }]]);
    await setFees(K.owner, 300, 2000);
    check('the owner raises the fee to 3% and the owner cut to 20%', (await feesNow()) === '300/2000');
    await setFees(K.owner, 30, 500);
    check('the owner lowers the fee to 0.3% and the owner cut to 5%', (await feesNow()) === '30/500');
    await refused('a fee above 3% is REFUSED', () => setFees(K.owner, 301, 1000));
    await refused('an owner cut above 20% of the fee is REFUSED', () => setFees(K.owner, 100, 2001));
    await refused('a stranger (the trader) cannot change fees', () => setFees(K.trader, 300, 2000));
    await setFees(K.owner, 100, 1000);
    check('fees set back to 1% / 10%', (await feesNow()) === '100/1000');
    const want = EXACT_OUT; // exactly 1 tKOIN (practice: 0.01 KOIN)
    const qin = BigInt(((await pv(K.owner).functions.get_quote_in({ token_in: B, token_out: A, amount_out: want.toString() })).result || {}).value || 0);
    x = await bal(A, K.trader.address);
    await send(K.trader, [
      [tok(B, K.trader).functions.approve, { owner: K.trader.address, spender: K.contract.address, value: qin.toString() }],
      [pv(K.trader).functions.swap_exact_out, { from: K.trader.address, token_in: B, token_out: A, amount_out: want.toString(), max_in: qin.toString() }]]);
    check(`an exact-output swap pays exactly ${fmt(want)} ${SYM}`, (await bal(A, K.trader.address)) - x === want);
    await refused('an exact-output swap that would cost more than max_in is REFUSED', () => send(K.trader, [[pv(K.trader).functions.swap_exact_out, { from: K.trader.address, token_in: B, token_out: A, amount_out: (want / 100n).toString(), max_in: '1' }]]));
    const o = (await pv(K.owner).functions.get_oracle({ token_a: A, token_b: B })).result || {};
    check('the price oracle is running (it has a start time)', BigInt(o.time_s || 0) > 0n);
    await refused('a stranger (the trader) cannot announce an upgrade', () => send(K.trader, [[pv(K.trader).functions.announce_upgrade, ANNOUNCE]]));
    await refused('a stranger cannot pause', () => send(K.trader, [[pv(K.trader).functions.set_paused, { value: true }]]));
    await send(K.owner, [[pv(K.owner).functions.set_paused, { value: true }]]);
    await refused('while paused, a swap is refused', () => swap(K.trader));
    x = await bal(B, K.owner.address);
    await send(K.owner, [[pv(K.owner).functions.remove_liquidity, { from: K.owner.address, token_a: A, token_b: B, shares: (shares / 20n).toString(), min_a: '1', min_b: '1' }]]);
    check('while paused, a withdrawal still works', (await bal(B, K.owner.address)) > x);
    await send(K.owner, [[pv(K.owner).functions.set_paused, { value: false }]]);
    await refused('a swap with a missing token is refused', () => send(K.trader, [[pv(K.trader).functions.swap, { from: K.trader.address, token_out: A, amount_in: '1000', min_out: '0' }]]));
    x = await bal(A, K.trader.address); await swap(K.trader);
    check('the next swap works (nothing gets stuck)', (await bal(A, K.trader.address)) > x);
    console.log(fails ? `\n${fails} check(s) failed. Stop here and send me the output.` : '\nAll v2 checks passed on Harbinger.\nNext (to prove a later upgrade still works): node testnet.js announce');
  },
  async announce() {
    await connect(); const K = keys();
    const on = !!((await P(V2_ABI, K.owner).functions.get_upgrade_delay()).result || {}).value;
    await confirm(on ? 'The owner announces an upgrade. Uploads become possible after 24 hours, for 7 days.'
      : 'The owner announces an upgrade. The delay is off, so the contract key may upload at once, within 24 hours.');
    await send(K.owner, [[P(V2_ABI, K.owner).functions.announce_upgrade, ANNOUNCE]], 'announce_upgrade');
    const u = (await P(V2_ABI, K.owner).functions.get_upgrade()).result || {};
    const when = t => new Date(Number(t)).toLocaleString();
    if (on) {
      check('the 24-hour delay is recorded', BigInt(u.allowed_from || 0) - BigInt(u.announced_at || 0) === 24n * 3600000n);
      await refused('an upload right after the announcement is REFUSED (delay on)', async () => { await deploy(K.contract, V2_WASM, V2_ABI, { call: true, upload: true, expectRefusal: true, payer: K.owner }, 'upload'); });
    } else {
      check('no waiting while the delay is off; the window is 24 hours', u.allowed_from === u.announced_at && BigInt(u.allowed_until || 0) - BigInt(u.announced_at || 0) === 24n * 3600000n);
    }
    console.log(`\nUploads allowed from ${when(u.allowed_from)} until ${when(u.allowed_until)}.\n${on ? `After ${when(u.allowed_from)}, run` : 'Now run'}: node testnet.js reupload`);
  },
  async reupload() {
    await connect(); const K = keys(), st = state();
    const u = (await P(V2_ABI, K.owner).functions.get_upgrade()).result || {};
    if (!u.allowed_from) throw new Error('No upgrade is announced. Run: node testnet.js announce');
    if (Date.now() < Number(u.allowed_from)) throw new Error(`Too early: uploads open at ${new Date(Number(u.allowed_from)).toLocaleString()}.`);
    await confirm('Uploads v2 again (same code) inside the open window, then checks the pool still works.');
    // AB-043: the upload is paid by the owner key and signed by the contract key; it uses the announcement up
    await deploy(K.contract, V2_WASM, V2_ABI, { call: true, upload: true, payer: K.owner }, 'v2 re-uploaded inside the window');
    const m = await meta(K.contract.address);
    check('inside the window, an upload paid by the owner and signed by the contract key goes through', m.known ? (m.hash === sha(V2_WASM) && m.call && m.upload) : await stillV2());
    check('the upload used the announcement up (a second upload needs a new announcement)', !BigInt(((await P(V2_ABI, K.owner).functions.get_upgrade()).result || {}).announced_at || 0));
    const { a: A, b: B } = st.pool; const x = await bal(A, K.trader.address);
    await send(K.trader, [
      [tok(B, K.trader).functions.approve, { owner: K.trader.address, spender: K.contract.address, value: (10n * E8).toString() }],
      [P(V2_ABI, K.trader).functions.swap, { from: K.trader.address, token_in: B, token_out: A, amount_in: (10n * E8).toString(), min_out: '1' }]]);
    check('the pool still trades after the re-upload', (await bal(A, K.trader.address)) > x);
    console.log(fails ? '\nSomething failed. Send me the output.' : '\nA later upgrade works end to end on Harbinger. Next: node testnet.js cancel (always close the window after an upload)');
  },
  async cancel() {
    await connect(); const K = keys();
    await confirm('The owner cancels the announced upgrade (closes the upload window).');
    await send(K.owner, [[P(V2_ABI, K.owner).functions.cancel_upgrade, {}]], 'cancel_upgrade');
    check('no upgrade is announced any more', !BigInt(((await P(V2_ABI, K.owner).functions.get_upgrade()).result || {}).announced_at || 0));
    console.log(fails ? '\nSomething failed. Send me the output.' : '\nWindow closed. Last testnet step: node testnet.js delay-on');
  },
  async 'delay-on'() {
    await connect(); const K = keys();
    const pv = s => P(V2_ABI, s);
    const on = async () => !!((await pv(K.owner).functions.get_upgrade_delay()).result || {}).value;
    if (!(await on())) {
      await refused('a stranger (the trader) cannot switch the delay on', () => send(K.trader, [[pv(K.trader).functions.enable_upgrade_delay, {}]]));
      await confirm('TESTNET ONLY: the owner switches the 24-hour upgrade delay ON for this test contract. It can never be switched off again.\n(On mainnet you will do this later, only when you decide the pool code is finished.)');
      await send(K.owner, [[pv(K.owner).functions.enable_upgrade_delay, {}]], 'enable_upgrade_delay');
    }
    check('the 24-hour delay is on', await on());
    await refused('switching it on a second time is REFUSED (one way)', () => send(K.owner, [[pv(K.owner).functions.enable_upgrade_delay, {}]]));
    check('it is still on', await on());
    await send(K.owner, [[pv(K.owner).functions.announce_upgrade, ANNOUNCE]], 'announce_upgrade');
    const u = (await pv(K.owner).functions.get_upgrade()).result || {};
    check('the announcement now records the 24-hour wait', BigInt(u.allowed_from || 0) - BigInt(u.announced_at || 0) === 24n * 3600000n);
    await refused('an upload right after the announcement is now REFUSED', async () => { await deploy(K.contract, V2_WASM, V2_ABI, { call: true, upload: true, expectRefusal: true, payer: K.owner }, 'upload'); });
    await send(K.owner, [[pv(K.owner).functions.cancel_upgrade, {}]], 'cancel_upgrade');
    const { a: A, b: B } = state().pool;
    await send(K.owner, [[pv(K.owner).functions.set_pool_fees, { token_a: A, token_b: B, fee_bps: 200, owner_share_bps: 1500 }]], 'set_pool_fees 2% / 15%');
    const r = (await pv(K.owner).functions.get_pool({ token_a: A, token_b: B })).result;
    check('with the delay on, fee changes still work within the caps', Number(r.fee_bps) === 200 && Number(r.owner_share_bps) === 1500);
    await refused('with the delay on, a fee above 3% is still REFUSED', () => send(K.owner, [[pv(K.owner).functions.set_pool_fees, { token_a: A, token_b: B, fee_bps: 301, owner_share_bps: 1000 }]]));
    console.log(fails ? '\nSomething failed. Send me the output.' : '\nAll Harbinger steps passed. Send me the whole output: mainnet is next.');
  },
  // practice: the owner takes all its liquidity and the owner fees back out of the practice pool
  async withdraw() {
    await connect(); const K = keys(), st = state();
    if (!st.pool) throw new Error('There is no practice pool yet, so there is nothing to withdraw.');
    const { a: A, b: B } = st.pool, pc = P((await stillV2()) ? V2_ABI : V1_ABI, K.owner);
    const sharesOf = async () => BigInt((await pc.functions.get_shares({ token_a: A, token_b: B, account: K.owner.address })).result?.value || 0);
    const shares = await sharesOf(), x = await bal(A, K.owner.address);
    await confirm(`The owner takes back all of its liquidity (${shares} shares) and claims the owner fees.`);
    if (shares > 0n) await send(K.owner, [[pc.functions.remove_liquidity, { from: K.owner.address, token_a: A, token_b: B, shares: shares.toString(), min_a: '1', min_b: '1' }]], 'all liquidity removed');
    try { await send(K.owner, [[pc.functions.claim_owner_fees, { token_a: A, token_b: B, to: K.owner.address }]], 'owner fees claimed'); } catch (e) { console.log('  owner fee claim did not go through: ' + String(e.message || e).replace(/\s+/g, ' ').slice(0, 120)); }
    check('the owner holds no pool shares any more', (await sharesOf()) === 0n);
    const p = (await pc.functions.get_pool({ token_a: A, token_b: B })).result || {};
    console.log(`\nThe owner got back ${fmt((await bal(A, K.owner.address)) - x)} tKOIN. Left in the pool for good: ${p.reserve_a || 0} satoshi (the locked minimum, as designed).`);
    console.log(fails ? '\nSomething failed. Send me the output.' : '\nNext: node testnet.js sweep <your Kondor address>   (sends the KOIN back to you)');
  },
  // practice: send the KOIN of the practice keys back to the address given; the owner key pays the mana
  async sweep() {
    if (!PRACTICE) throw new Error('sweep is only for the practice run (add --mainnet-practice).');
    const to = process.argv.slice(2).filter(x => !x.startsWith('--'))[1] || '';
    let okAddr = false; try { okAddr = utils.isChecksumAddress(to); } catch (e) {}
    if (!okAddr) throw new Error('Give the address the KOIN goes back to (your own Kondor address), for example:\n  node testnet.js sweep 1YourKondorAddress --mainnet-practice\nNothing was sent.');
    await connect(); const K = keys(), koin = await koinAddr();
    if (Object.values(K).some(s => s.address === to)) throw new Error('That is one of the practice keys. Give your own Kondor address. Nothing was sent.');
    if (to === LIVE_POOL) throw new Error('That is the real pool contract. KOIN sent there would be stuck. Give your own Kondor address. Nothing was sent.');
    const fee = ((await uploadCost(1000)) || 2500000n) * 2n; // mana one transfer may use, with room to spare
    const plan = [];
    for (const n of ['trader', 'token', 'owner']) {
      const s = K[n], b = await bal(koin, s.address), m = BigInt(await provider.getAccountRc(s.address));
      let v = b < m ? b : m; if (payerOf(s) === s) v = v > fee ? v - fee : 0n; // a key that pays its own mana keeps a little for it
      if (v > 0n) plan.push([n, s, v, b]);
    }
    if (!plan.length) { console.log('Nothing to send right now (no KOIN, or mana still recharging). Try again in a day.'); return; }
    await confirm(`Send back to ${to}:\n${plan.map(([n, , v]) => `  ${n.padEnd(7)} ${fmt(v)} KOIN`).join('\n')}\n(The contract key is the pool itself: its KOIN is the pool's and is not touched.)`);
    let left = 0n;
    for (const [n, s, v, b] of plan) {
      const tx = new Transaction({ signer: s, provider, options: { rcLimit: fee.toString(), ...payFor(s) } });
      await tx.pushOperation(tok(koin, s).functions.transfer, { from: s.address, to, value: v.toString() });
      const r = await tx.send(); await tx.wait('byBlock', 120000);
      if (r && r.reverted) throw new Error(`The transfer from the ${n} key was reverted; its KOIN is still there. Send me the output.`);
      console.log(`  sent: ${fmt(v)} KOIN from the ${n} key  (tx ${tx.transaction.id})`); left += b - v;
    }
    console.log(left > 0n ? `\n${fmt(left)} KOIN is still on the practice keys (it needs its mana to recharge, or it pays for this step). Run sweep again in a few days to get most of it back.` : '\nAll the practice KOIN is back.');
  },
};

const cmd = process.argv.slice(2).find(x => !x.startsWith('--'));
if (!steps[cmd]) { const L = fs.readFileSync(__filename, 'utf8').split('\n'); console.log(L.slice(0, L.findIndex(l => !l.startsWith('//'))).join('\n')); process.exit(1); }
steps[cmd]().then(() => process.exit(fails ? 1 : 0)).catch(e => { console.error('\n' + (e.message || e)); process.exit(1); });
