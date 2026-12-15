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
  assert.match(shown, /pool\.set_paused\(\{"value":true\}\)/);
  assert.match(shown, /Pause swaps and deposits in every pool/);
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
  assert.ok(shown.includes(`"to":"${OWNER}"`), shown);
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
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cold-'));
  const a = cold.keygen(dir);
  assert.match(a, /^1/);
  assert.strictEqual(fs.readFileSync(path.join(dir, 'cold-owner-address.txt'), 'utf8').trim(), a);
  assert.throws(() => cold.keygen(dir), /already exists/);
  fs.rmSync(dir, { recursive: true, force: true });
  const src = fs.readFileSync(path.join(__dirname, '..', 'cold', 'cold.js'), 'utf8');
  assert.doesNotMatch(src, /console\.log\([^)]*(wif|getPrivateKey)/, 'the key is never printed');
});
