// CI rehearsal of the Harbinger walkthrough: runs contracts/pool/testnet.js step by step, exactly as the owner will,
// against the private local chain left running by run.js. Auto-confirm only works on a localhost node.
const fs = require('fs');
const path = require('path');
const { spawn } = require('child_process');
const { Provider, Signer, Contract, Transaction } = require('koilib');
const { LocalKoinos } = require('@roamin/local-koinos');

const D = JSON.parse(fs.readFileSync(path.join(__dirname, 'deploy.json'), 'utf8'));
const POOL_DIR = path.join(__dirname, '..', 'contracts', 'pool');
const env = { ...process.env, HARBINGER_RPC: D.rpc, TESTNET_CI_YES: '1', TESTNET_KOIN: D.koin };
// async on purpose: this process also produces the local chain's blocks, so it must never block while a step runs
const run = step => new Promise((ok, bad) => {
  console.log(`\n$ node testnet.js ${step}`);
  spawn(process.execPath, ['testnet.js', step], { cwd: POOL_DIR, env, stdio: 'inherit' })
    .on('exit', c => (c === 0 ? ok() : bad(new Error(`step "${step}" failed (exit ${c})`))));
});

(async () => {
  await new LocalKoinos().startBlockProduction();
  for (const f of ['testnet-keys.json', 'testnet-state.json']) fs.rmSync(path.join(POOL_DIR, f), { force: true });
  await run('keys');
  // stand-in for the Discord faucet: the local chain's funded account sends the owner key 1000 tKOIN
  const provider = new Provider([D.rpc]);
  const owner = JSON.parse(fs.readFileSync(path.join(POOL_DIR, 'testnet-keys.json'), 'utf8')).owner;
  const to = Signer.fromWif(owner).address;
  const s = Signer.fromWif(D.owner); s.provider = provider;
  const koin = new Contract({ id: D.koin, abi: require('./fixtures/kcs4-token-abi.json'), provider, signer: s });
  const tx = new Transaction({ signer: s, provider, options: { rcLimit: '1000000000' } });
  await tx.pushOperation(koin.functions.transfer, { from: s.address, to, value: (1000n * 100000000n).toString() });
  await tx.send(); await tx.wait('byBlock', 60000);
  for (const step of ['check', 'fund', 'setup', 'upgrade', 'checks', 'announce', 'reupload', 'cancel', 'delay-on', 'check']) await run(step);
  console.log('\ntestnet rehearsal: all steps passed');
  if (!process.env.KEEP_NODE) { try { new LocalKoinos().stopNode(); } catch (e) {} }
  process.exit(0);
})().catch(e => { console.error('testnet rehearsal FAILED:', e.message || e); process.exit(1); });
