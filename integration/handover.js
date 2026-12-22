// v3 owner handover on a REAL local Koinos chain, left running by run.js (KEEP_NODE=1). A fresh v3 pool, set up the
// way deploy.js does it, then: a stranger and the contract key can't propose; only the proposed wallet can accept; a
// cancelled proposal can't be accepted; after the handover the old owner can do nothing an owner can, the new owner
// can pause, resume, announce and cancel an upgrade, and the old owner's announcement and fee collector are gone.
const fs = require('fs');
const path = require('path');
const { Provider, Signer, Contract, Transaction } = require('koilib');
const { LocalKoinos } = require('@roamin/local-koinos');

const D = JSON.parse(fs.readFileSync(path.join(__dirname, 'deploy.json'), 'utf8'));
const provider = new Provider([D.rpc]);
const POOL_WASM = fs.readFileSync(path.join(__dirname, '..', 'contracts', 'pool', 'build', 'release', 'pool.wasm'));
// AB-123 (pool v5): an announcement names the new code's sha256 (base64url, koilib's plain bytes) and all three flags
const announceFor = wasm => ({ code_sha256: require('crypto').createHash('sha256').update(wasm).digest('base64url'), authorizes_call_contract: true, authorizes_transaction_application: true, authorizes_upload_contract: true });

const POOL_ABI = require('../contracts/pool/build/pool-abi.json');
const TOKEN_ABI = require('./fixtures/kcs4-token-abi.json');
const E8 = 100000000n;

let failures = 0;
const check = (name, ok, detail) => { if (!ok) failures++; console.log(`${ok ? 'PASS' : 'FAIL'}  handover: ${name}${detail !== undefined ? '  ' + JSON.stringify(detail) : ''}`); };
const rcOf = async s => String(Math.floor(Number(await provider.getAccountRc(s.address)) * 0.9));
const signerOf = w => { const s = Signer.fromWif(w); s.provider = provider; return s; };
const send = async (s, ops, rc = '1000000000') => {
  const tx = new Transaction({ signer: s, provider, options: { rcLimit: rc } });
  for (const [fn, args] of ops) await tx.pushOperation(fn, args);
  const r = await tx.send();
  await tx.wait('byBlock', 60000);
  if (r && r.reverted) throw new Error('reverted');
  return r;
};
const refused = async fn => { try { await fn(); return false; } catch (e) { return true; } };

async function main() {
  await new LocalKoinos().startBlockProduction();
  const owner = signerOf(D.owner), next = signerOf(D.lp), stranger = signerOf(D.trader);
  const fund = async who => send(owner, [[new Contract({ id: D.koin, abi: TOKEN_ABI, provider, signer: owner }).functions.transfer, { from: owner.address, to: who.address, value: (3000n * E8).toString() }]]);
  const pk = Signer.fromSeed('a-few-pools-handover-pool-' + Date.now()); pk.provider = provider; await fund(pk);
  const pool = new Contract({ id: pk.address, abi: POOL_ABI, provider, signer: pk, bytecode: POOL_WASM });
  const up = async on => (await pool.deploy({ abi: JSON.stringify(POOL_ABI), authorizesCallContract: on, authorizesTransactionApplication: on, authorizesUploadContract: on, rcLimit: await rcOf(pk) })).transaction.wait('byBlock', 60000);
  await up(false);
  await send(pk, [[pool.functions.initialize, { owner: owner.address }]], await rcOf(pk));
  await up(true);
  const P = s => new Contract({ id: pk.address, abi: POOL_ABI, provider, signer: s }).functions;
  const ownerNow = async () => (await P(owner).get_owner()).result?.value || '';
  const pendingNow = async () => (await P(owner).get_pending_owner()).result?.value || '';

  check('a stranger can not propose', await refused(() => send(stranger, [[P(stranger).propose_owner, { owner: stranger.address }]])));
  const pkRc = await rcOf(pk);
  check('the contract key can not propose', await refused(() => send(pk, [[P(pk).propose_owner, { owner: pk.address }]], pkRc)));
  check('the owner can not propose the pool itself', await refused(() => send(owner, [[P(owner).propose_owner, { owner: pk.address }]])));
  check('nothing pending yet', (await pendingNow()) === '');

  await send(owner, [[P(owner).propose_owner, { owner: next.address }]]);
  check('owner proposes the next wallet', (await pendingNow()) === next.address && (await ownerNow()) === owner.address);
  check('a stranger can not accept', await refused(() => send(stranger, [[P(stranger).accept_owner, {}]])));
  check('the old owner can not accept for the new one', await refused(() => send(owner, [[P(owner).accept_owner, {}]])));

  await send(owner, [[P(owner).propose_owner, { owner: '' }]]);
  check('owner cancels the proposal', (await pendingNow()) === '');
  check('a cancelled proposal can not be accepted', await refused(() => send(next, [[P(next).accept_owner, {}]])));

  await send(owner, [[P(owner).announce_upgrade, announceFor(POOL_WASM)]]);
  check('old owner announced an upgrade', Number((await P(owner).get_upgrade()).result?.announced_at || 0) > 0);
  await send(owner, [[P(owner).set_fee_settings, { collector: stranger.address, fee_to: stranger.address }]]);
  await send(owner, [[P(owner).propose_owner, { owner: next.address }]]);
  await send(next, [[P(next).accept_owner, {}]]);
  const fs0 = (await P(owner).get_fee_settings()).result || {}, w0 = (await P(owner).get_pending_fee_settings()).result || {};
  check('the old owner\'s waiting fee settings are dropped (AB-211)', !Number(w0.allowed_from || 0) && await refused(() => send(next, [[P(next).accept_fee_settings, {}]])), w0);
  check('the old owner\'s fee collector and fee destination are switched off', !fs0.collector && !fs0.fee_to, fs0);
  check('the proposed wallet accepts and is the owner', (await ownerNow()) === next.address && (await pendingNow()) === '');
  check('the old owner\'s announcement is gone', Number((await P(owner).get_upgrade()).result?.announced_at || 0) === 0);

  check('old owner can not pause', await refused(() => send(owner, [[P(owner).set_paused, { value: true }]])));
  check('old owner can not announce an upgrade', await refused(() => send(owner, [[P(owner).announce_upgrade, announceFor(POOL_WASM)]])));
  check('old owner can not propose itself back', await refused(() => send(owner, [[P(owner).propose_owner, { owner: owner.address }]])));
  check('old owner can not change fee settings', await refused(() => send(owner, [[P(owner).set_fee_settings, { collector: owner.address, fee_to: owner.address }]])));

  await send(next, [[P(next).set_paused, { value: true }]]);
  check('new owner pauses', !!(await P(owner).get_paused()).result?.value);
  await send(next, [[P(next).set_paused, { value: false }]]);
  check('new owner resumes', !(await P(owner).get_paused()).result?.value);
  await send(next, [[P(next).announce_upgrade, announceFor(POOL_WASM)]]);
  await send(next, [[P(next).cancel_upgrade, {}]]);
  check('new owner announces and cancels an upgrade', Number((await P(owner).get_upgrade()).result?.announced_at || 0) === 0);

  console.log(failures ? `HANDOVER TEST: ${failures} FAILED` : 'HANDOVER TEST: PASS');
  if (!process.env.KEEP_NODE) await new LocalKoinos().stopNode();
  process.exit(failures ? 1 : 0);
}
main().catch(e => { console.error('FATAL', e); process.exit(1); });
