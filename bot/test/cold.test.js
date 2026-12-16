// Cold owner kit (bot/cold/cold.js): prepare online, sign offline (refuses edited files, other chains, other
// contracts, other payers, transfers and big mana limits), send only a signature from the paying wallet.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const { Signer } = require('koilib');
const cold = require('../cold/cold');

const key = new Signer({ privateKey: crypto.randomBytes(32).toString('hex') });
const OWNER = key.getAddress();
const other = new Signer({ privateKey: crypto.randomBytes(32).toString('hex') });
const fakeProvider = (over = {}) => ({
  getChainId: async () => cold.MAINNET_CHAIN_ID,
  getAccountRc: async () => '500000000000',
  getNextNonce: async () => 'KAE=',
  ...over,
});
const yes = async () => true;

test('the contract addresses match js/pools-config.js', () => {
  const cfg = fs.readFileSync(path.join(__dirname, '..', '..', 'js', 'pools-config.js'), 'utf8');
  assert.ok(cfg.includes(`contract: '${cold.CONTRACTS.pool.id}'`));
  assert.ok(cfg.includes(`baskets: '${cold.CONTRACTS.baskets.id}'`));
  assert.ok(cfg.includes(`votes: '${cold.CONTRACTS.votes.id}'`));
});

test('prepare -> sign -> checkSigned round trip for a pause, mana capped at 20 KOIN', async () => {
  const f = await cold.prepare('pool', 'pause', [], { owner: OWNER, provider: fakeProvider() });
  assert.strictEqual(f.kind, 'afp-cold-unsigned');
  assert.strictEqual(f.transaction.header.rc_limit, String(cold.MAX_RC));
  let shown;
  const s = await cold.sign(f, key.getPrivateKey('wif'), async lines => { shown = lines.join('\n'); return true; });
  assert.match(shown, /PAUSE swaps and deposits in every pool/);
  const tx = await cold.checkSigned(s);
  assert.strictEqual(tx.header.payer, OWNER);
});

test('every action builds; the limits and addresses are checked before anything is prepared', async () => {
  const p = fakeProvider();
  for (const [a, args] of [['pool pause-token', ['vUSDT']], ['pool set-guardian', ['none']], ['pool set-limits', ['25', '0', '60']], ['pool accept-owner', []], ['pool claim-fees', ['KOIN', 'UP']], ['votes accept-owner', []], ['baskets accept-owner', []]]) {
    const [c, act] = a.split(' ');
    const f = await cold.prepare(c, act, args, { owner: OWNER, provider: p });
    assert.ok(f.transaction.id, a);
  }
  await assert.rejects(cold.prepare('pool', 'set-limits', ['3', '0', '0'], { owner: OWNER, provider: p }), /0 \(off\) or 5 to 90/);
  await assert.rejects(cold.prepare('pool', 'set-guardian', ['nope'], { owner: OWNER, provider: p }), /Koinos address/);
  await assert.rejects(cold.prepare('pool', 'transfer', [], { owner: OWNER, provider: p }), /Unknown action/);
  await assert.rejects(cold.prepare('pool', 'pause', [], { owner: OWNER, provider: fakeProvider({ getChainId: async () => 'other' }) }), /not on Koinos mainnet/);
  await assert.rejects(cold.prepare('pool', 'pause', [], { owner: OWNER, provider: fakeProvider({ getAccountRc: async () => '1000' }) }), /less than 1 KOIN of mana/);
});

test('claim-fees always pays the cold owner itself', async () => {
  const f = await cold.prepare('pool', 'claim-fees', ['KOIN', 'UP'], { owner: OWNER, provider: fakeProvider() });
  let shown;
  await cold.sign(f, key.getPrivateKey('wif'), async l => { shown = l.join('\n'); return false; }).catch(() => {});
  assert.ok(shown.includes(`${OWNER}  (this cold wallet)`), shown);
});

test('sign refuses an edited file, another payer, another chain, another contract, a transfer and a big mana limit', async () => {
  const base = await cold.prepare('pool', 'pause', [], { owner: OWNER, provider: fakeProvider() });
  const clone = () => JSON.parse(JSON.stringify(base));
  const wif = key.getPrivateKey('wif');
  // edited operation (resume instead of pause) with the old id kept
  const edited = clone();
  const resume = await cold.prepare('pool', 'resume', [], { owner: OWNER, provider: fakeProvider() });
  edited.transaction.operations = resume.transaction.operations;
  await assert.rejects(cold.sign(edited, wif, yes), /changed after it was prepared/);
  // signed by a key that is not the payer
  await assert.rejects(cold.sign(clone(), other.getPrivateKey('wif'), yes), /not by this key's wallet/);
  const chain = clone(); chain.transaction.header.chain_id = 'x';
  await assert.rejects(cold.sign(chain, wif, yes), /not for Koinos mainnet/);
  const notOurs = clone(); notOurs.transaction.operations[0].call_contract.contract_id = '1Fck65EpAr8za7FAHipC3wKdZswabGHHNM';
  await assert.rejects(cold.sign(notOurs, wif, yes), /not one of ours/);
  const transfer = clone(); transfer.transaction.operations = [{ upload_contract: { contract_id: OWNER } }];
  await assert.rejects(cold.sign(transfer, wif, yes), /Only contract calls/);
  const two = clone(); two.transaction.operations[0].set_system_call = { call_id: 1 };
  await assert.rejects(cold.sign(two, wif, yes), /Only contract calls/);
  const payee = clone(); payee.transaction.header.payee = OWNER;
  await assert.rejects(cold.sign(payee, wif, yes), /no payee allowed/);
  const neg = clone(); neg.transaction.header.rc_limit = '-1';
  await assert.rejects(cold.sign(neg, wif, yes), /not a plain positive number/);
  const extra = clone(); extra.transaction.operations[0].call_contract.extra = 1;
  await assert.rejects(cold.sign(extra, wif, yes), /Unexpected field "extra"/);
  await assert.rejects(cold.sign(transfer, wif, yes), /Only contract calls/);
  const big = clone(); big.transaction.header.rc_limit = String(cold.MAX_RC + 1n);
  await assert.rejects(cold.sign(big, wif, yes), /more than 20 KOIN/);
  await assert.rejects(cold.sign(clone(), wif, async () => false), /Cancelled/);
});

test('send refuses a signature that is not from the payer', async () => {
  const f = await cold.prepare('pool', 'pause', [], { owner: OWNER, provider: fakeProvider() });
  const s = await cold.sign(f, key.getPrivateKey('wif'), yes);
  const bad = JSON.parse(JSON.stringify(s));
  bad.transaction.signatures = (await other.signTransaction(JSON.parse(JSON.stringify(f.transaction)))).signatures;
  await assert.rejects(cold.checkSigned(bad), /not from the paying wallet/);
});

test('keygen and sign need the network off; keygen never overwrites a key', () => {
  assert.strictEqual(cold.looksOnline({ lo: [{ internal: true, family: 'IPv4', address: '127.0.0.1' }] }), false);
  assert.strictEqual(cold.looksOnline({ eth0: [{ internal: false, family: 'IPv4', address: '169.254.3.4' }, { internal: false, family: 'IPv6', address: 'fe80::1' }] }), false);
  assert.strictEqual(cold.looksOnline({ wifi: [{ internal: false, family: 'IPv4', address: '192.168.1.5' }] }), true);
  assert.deepStrictEqual(cold.onlineAdapters({ 'Wi-Fi': [{ internal: false, family: 'IPv4', address: '10.0.0.2' }], lo: [{ internal: true, family: 'IPv4', address: '127.0.0.1' }] }), ['Wi-Fi']);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cold-')), adir = fs.mkdtempSync(path.join(os.tmpdir(), 'cold-addr-'));
  assert.throws(() => cold.keygen(dir, adir, 'short'), /at least 10/);
  assert.throws(() => cold.keygen(dir, dir, 'a long passphrase'), /different stick/);
  const a = cold.keygen(dir, adir, 'a long passphrase');
  assert.match(a, /^1/);
  assert.strictEqual(fs.readFileSync(path.join(adir, 'cold-owner-address.txt'), 'utf8').trim(), a);
  assert.ok(!fs.existsSync(path.join(dir, 'cold-owner-address.txt')), 'the address goes on the plain stick, not the key stick');
  const enc = fs.readFileSync(path.join(dir, 'cold-owner.key'), 'utf8');
  assert.doesNotMatch(enc, /"ct":"(?![0-9a-f]+")/);
  const wif = cold.decryptKey(enc.trim(), 'a long passphrase');
  assert.strictEqual(Signer.fromWif(wif).getAddress(), a);
  assert.ok(!enc.includes(wif), 'the key file is encrypted');
  assert.throws(() => cold.decryptKey(enc.trim(), 'wrong passphrase!'), /Wrong passphrase/);
  assert.throws(() => cold.keygen(dir, adir, 'a long passphrase'), /already exists/);
  fs.rmSync(dir, { recursive: true, force: true }); fs.rmSync(adir, { recursive: true, force: true });
  const src = fs.readFileSync(path.join(__dirname, '..', 'cold', 'cold.js'), 'utf8');
  assert.doesNotMatch(src, /console\.log\([^)]*(wif|getPrivateKey)/, 'the key is never printed');
});

test('the screen comes from the signed bytes: lying words can not hide a fee redirect; unlisted calls are refused', async () => {
  const { Contract } = require('koilib');
  const abi = require('../../contracts/pool/build/pool-abi.json');
  const pool = new Contract({ id: cold.CONTRACTS.pool.id, abi });
  const ATTACKER = '1Fck65EpAr8za7FAHipC3wKdZswabGHHNM';
  const mk = async (entry, args) => {
    const { Transaction } = require('koilib');
    const { operation } = await pool.functions[entry](args, { onlyOperation: true });
    const tx = await Transaction.prepareTransaction({ header: { payer: OWNER, rc_limit: '100000000', nonce: 'KAE=', chain_id: cold.MAINNET_CHAIN_ID }, operations: [operation] });
    return { kind: 'afp-cold-unsigned', words: ['Pause swaps and deposits in every pool'], contract: 'pool', transaction: tx };
  };
  let shown = '';
  await cold.sign(await mk('set_fee_settings', { fee_to: ATTACKER, collector: ATTACKER }), key.getPrivateKey('wif'), async l => { shown = l.join('\n'); return false; }).catch(() => {});
  assert.doesNotMatch(shown, /Pause swaps/);
  assert.match(shown, /Auto-claim of owner fees/);
  assert.match(shown, new RegExp(ATTACKER + '  <-- NOT a wallet this kit knows'));
  await assert.rejects(cold.sign(await mk('claim_owner_fees', { token_a: cold.TOKENS.KOIN, token_b: cold.TOKENS.UP, to: OWNER, hold_token: cold.TOKENS.KOIN }), key.getPrivateKey('wif'), yes), /would not show/);
  await assert.rejects(cold.sign(await mk('set_limits', { outflow_bps: 2500, price_bps: 1500, window_s: '3600', set_at_s: '5' }), key.getPrivateKey('wif'), yes), /would not show/);
  const two = await mk('set_paused', { value: true });
  two.transaction.operations.push(two.transaction.operations[0]);
  await assert.rejects(cold.sign(two, key.getPrivateKey('wif'), yes));
  const extra = await mk('set_paused', { value: true });
  extra.transaction.signatures = [];
  extra.transaction.surprise = 1;
  await assert.rejects(cold.sign(extra, key.getPrivateKey('wif'), yes), /Unexpected field|Refused/);
  await assert.rejects(cold.sign(await mk('remove_liquidity', { from: OWNER, token_a: cold.TOKENS.KOIN, token_b: cold.TOKENS.UP, shares: '1', min_a: '0', min_b: '0' }), key.getPrivateKey('wif'), yes), /not an owner action this kit signs/);
});

test('every action prepare offers is one sign accepts', async () => {
  const ARGS = { 'pool pause-token': ['vUSDT'], 'pool resume-token': ['vUSDT'], 'pool set-limits': ['25', '15', '60'], 'pool claim-fees': ['KOIN', 'UP'] };
  const ctx = { owner: OWNER };
  for (const k of Object.keys(cold.ACTIONS)) {
    if (k === 'baskets fee-to') continue; // reads the live Baskets settings; its entry point is checked below
    const args = ARGS[k] || (/owner|guardian|collector/.test(k) ? [OWNER] : []);
    const [c, entry] = await cold.ACTIONS[k](args, ctx);
    assert.ok(cold.SIGNABLE[`${c} ${entry}`], `${k} -> ${c} ${entry} has no sign screen`);
  }
  assert.ok(cold.SIGNABLE['baskets set_settings']);
});

test('examples never put a todo file on a key stick', () => {
  const src = fs.readFileSync(path.join(__dirname, '..', 'cold', 'cold.js'), 'utf8') + fs.readFileSync(path.join(__dirname, '..', 'cold', 'README.md'), 'utf8');
  assert.doesNotMatch(src, /--out E:|send E:|sign E:\\+todo/);
});
