// CI rehearsal of the Harbinger walkthrough: runs contracts/pool/testnet.js step by step, exactly as the owner will,
// against the private local chain left running by run.js. Auto-confirm only works on a localhost node.
const fs = require('fs');
const path = require('path');
const { spawn } = require('child_process');
const { Provider, Signer, Contract, Transaction } = require('koilib');
const { LocalKoinos } = require('@roamin/local-koinos');

const D = JSON.parse(fs.readFileSync(path.join(__dirname, 'deploy.json'), 'utf8'));
const POOL_DIR = path.join(__dirname, '..', 'contracts', 'pool');
const env = { ...process.env, HARBINGER_RPC: D.rpc, TESTNET_CI_YES: '1', TESTNET_CI_FILES: '1', TESTNET_KOIN: D.koin };
// async on purpose: this process also produces the local chain's blocks, so it must never block while a step runs
const run = (step, extra = [], e = env, capture = false) => new Promise((ok, bad) => {
  console.log(`\n$ node testnet.js ${[step, ...extra].join(' ')}`);
  let out = '';
  const c = spawn(process.execPath, ['testnet.js', step, ...extra], { cwd: POOL_DIR, env: e, stdio: ['inherit', 'pipe', 'inherit'] });
  c.stdout.on('data', d => { process.stdout.write(d); if (capture) out += d; });
  c.on('exit', code => (code === 0 ? ok(out) : bad(new Error(`step "${step}" failed (exit ${code})`))));
});
const pkoin = (s, provider) => new Contract({ id: D.koin, abi: require('./fixtures/kcs4-token-abi.json'), provider, signer: s });
async function give(provider, to, value) {
  const s = Signer.fromWif(D.owner); s.provider = provider;
  const tx = new Transaction({ signer: s, provider, options: { rcLimit: '1000000000' } });
  await tx.pushOperation(pkoin(s, provider).functions.transfer, { from: s.address, to, value: value.toString() });
  await tx.send(); await tx.wait('byBlock', 60000);
}

(async () => {
  await new LocalKoinos().startBlockProduction();
  for (const f of ['ci-testnet-keys.json', 'ci-testnet-state.json']) fs.rmSync(path.join(POOL_DIR, f), { force: true });
  await run('keys');
  // stand-in for the Discord faucet: the local chain's funded account sends the owner key 1000 tKOIN
  const provider = new Provider([D.rpc]);
  const owner = JSON.parse(fs.readFileSync(path.join(POOL_DIR, 'ci-testnet-keys.json'), 'utf8')).owner;
  const to = Signer.fromWif(owner).address;
  const s = Signer.fromWif(D.owner); s.provider = provider;
  const koin = new Contract({ id: D.koin, abi: require('./fixtures/kcs4-token-abi.json'), provider, signer: s });
  const tx = new Transaction({ signer: s, provider, options: { rcLimit: '1000000000' } });
  await tx.pushOperation(koin.functions.transfer, { from: s.address, to, value: (1000n * 100000000n).toString() });
  await tx.send(); await tx.wait('byBlock', 60000);
  for (const step of ['check', 'fund', 'setup', 'upgrade', 'checks', 'announce', 'reupload', 'cancel', 'delay-on', 'check']) await run(step);
  console.log('\ntestnet rehearsal: all steps passed');

  // the MAINNET PRACTICE mode, on the same private chain (it accepts a non-mainnet node only here, with the CI flag)
  const P = ['--mainnet-practice'], penv = { ...env, KOINOS_RPC: D.rpc };
  for (const f of ['ci-practice-keys.json', 'ci-practice-state.json']) fs.rmSync(path.join(POOL_DIR, f), { force: true });
  await run('keys', P, penv);
  let refusedOk = false; try { await run('check', P, { ...penv, TESTNET_CI_YES: '' }); } catch (e) { refusedOk = true; }
  if (!refusedOk) throw new Error('practice mode ran on a non-mainnet node without the CI flag');
  console.log('PASS  practice mode refuses a node that is not mainnet');
  // fund the practice owner with exactly what "check" asks for (proves the amount it names is enough)
  const ask = await run('check', P, penv, true);
  const m = ask.match(/Send ([\d,.]+) KOIN to the owner key (\S+)/);
  if (!m) throw new Error('check did not say how much KOIN to send');
  const pOwner = m[2], amount = BigInt(Math.round(Number(m[1].replace(/,/g, '')) * 1e8));
  await give(provider, pOwner, amount);
  const keysP = JSON.parse(fs.readFileSync(path.join(POOL_DIR, 'ci-practice-keys.json'), 'utf8'));
  for (const n of ['contract', 'token', 'trader']) {
    const a = Signer.fromWif(keysP[n]).address;
    if (BigInt((await pkoin(null, provider).functions.balance_of({ owner: a })).result?.value || 0) !== 0n) throw new Error(`the practice ${n} key holds KOIN; only the owner should`);
  }
  for (const step of ['fund', 'setup', 'upgrade', 'checks', 'announce', 'reupload', 'cancel', 'delay-on', 'withdraw', 'check']) await run(step, P, penv);
  const back = Signer.fromWif(D.owner).address;
  const before = BigInt((await pkoin(null, provider).functions.balance_of({ owner: back })).result?.value || 0);
  await run('sweep', [back, ...P], penv);
  const got = BigInt((await pkoin(null, provider).functions.balance_of({ owner: back })).result?.value || 0) - before;
  console.log(`practice sweep returned ${Number(got) / 1e8} of the ${Number(amount) / 1e8} KOIN sent`);
  if (got <= 0n) throw new Error('sweep returned nothing');
  console.log('\nmainnet practice rehearsal: all steps passed');
  if (!process.env.KEEP_NODE) { try { new LocalKoinos().stopNode(); } catch (e) {} }
  process.exit(0);
})().catch(e => { console.error('testnet rehearsal FAILED:', e.message || e); process.exit(1); });
