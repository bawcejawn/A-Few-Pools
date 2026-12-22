// Installs the Bot Guard on the bot's own address (run once, from the bot folder: install-guard.bat).
// The guard is koinosbox's SmartWalletAllowance contract (MIT, by Julian Gonzalez). After this, contracts can
// only move the bot's tokens with a one-time allowance the bot itself adds to each transaction.
// Upgrades or removal need the bot's key, same as today.
const fs = require('fs');
const { readConfig } = require('./config-file');
const path = require('path');
const crypto = require('crypto');
const readline = require('readline');
const { Provider, Contract } = require('koilib');
const { loadSigner, makeChain, MAINNET_ID } = require('./chain');

const WASM = path.join(__dirname, '..', 'guard', 'bot-guard.wasm');
const ABI = require('../guard/bot-guard-abi.json');
const PINNED = 'ff6e6e153ff2ef1126ba379936f538dc077623feed8a46ff1544f28ec592eb16'; // sha256 of the reviewed build

(async () => {
  const cfg = readConfig(path.join(__dirname, '..', 'config.json'));
  const bytes = fs.readFileSync(WASM);
  const hash = crypto.createHash('sha256').update(bytes).digest('hex');
  if (hash !== PINNED) throw new Error(`guard/bot-guard.wasm does not match the reviewed build (${hash}). Not installing.`);
  const signer = loadSigner(fs.readFileSync(path.join(__dirname, '..', 'bot.key'), 'utf8').trim());
  const provider = new Provider(cfg.rpc);
  signer.provider = provider;
  const chain = makeChain(cfg.rpc);
  // strict: a node that can't answer stops here (never offers a second upload because of a failed read)
  if (await chain.guardActive(signer.address, { strict: true })) { console.log(`The Bot Guard is already on for ${signer.address}.`); return; }
  const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
  const ans = await new Promise(r => rl.question(`Install the Bot Guard on ${signer.address}? Type YES to continue: `, r));
  rl.close();
  if (ans.trim() !== 'YES') { console.log('Cancelled.'); return; }
  // Uploading a contract (~65 KB) costs a lot of mana once (it recharges afterwards). Allow up to 95% of what's there.
  const rc = Number(await provider.getAccountRc(signer.address));
  console.log(`Mana available: ${(rc / 1e8).toFixed(2)} KOIN (uploading uses part of it once; it recharges over ~5 days)`);
  const c = new Contract({ id: signer.address, abi: ABI, provider, signer, bytecode: bytes });
  const { transaction } = await c.deploy({ chainId: MAINNET_ID, abi: JSON.stringify(ABI), authorizesCallContract: true, authorizesTransactionApplication: true, authorizesUploadContract: true, rcLimit: String(Math.floor(rc * 0.95)) });
  console.log('Sent', transaction.id, '- waiting for the block...');
  try { const used = rc - Number(await provider.getAccountRc(signer.address)); if (used > 0) console.log(`(used about ${(used / 1e8).toFixed(2)} KOIN of mana)`); } catch (e) {}
  await transaction.wait('byBlock', 120000);
  console.log((await chain.guardActive(signer.address)) ? 'Bot Guard is ON.' : 'Sent, but the guard does not show as active yet. Run this again in a minute to check.');
})().catch(e => { console.error(e.message); process.exit(1); });
