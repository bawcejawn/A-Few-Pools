// Take some tokens out of the bot (withdraw-bot.bat), e.g. UP to your own wallet. The key never leaves the bot folder.
//   withdraw-bot.bat <token> <amount|all> <your wallet address>          e.g.  withdraw-bot.bat UP 100 1AbC...
//   add --dry to only show what it would send
// <token> is KOIN, VHP, vETH, vUSDT, vUSDC, UP, RLE, DRUGS, KOINDX or MK (any other token address only with --any-token). The bot window must be closed first
// (the same lock the bot uses). Unlike rescue-bot.bat it sends only this one token and does not stop the bot.
// It asks you to type the first 6 and the last 6 characters of the address before it signs. With the Bot Guard off it sends a token
// only while it runs the contract code the bot checked (AB-107, code-check.js); KOIN and VHP always.
const fs = require('fs');
const { readConfig } = require('./config-file');
const path = require('path');
const readline = require('readline');
const { Provider, Contract } = require('koilib');
const { makeChain, loadSigner, ADDR } = require('./chain');
const { checkDestination, checkNotContract, confirmEnds, KNOWN, START_TOKENS, RC_KOIN, MARGIN, manaFor } = require('./rescue');
const { tokenCodeCheck, readPins } = require('./code-check');

const RLE = '1Ee4FLRyLWEhmhGZzwiRe82yXtJmq5J7yJ';
// the bot's loop start tokens (DRUGS, KOINDX, MK; in rescue.js) can be taken out by name too
const LIST = [...KNOWN.map(t => ({ sym: t.sym, id: t.id })), { sym: 'RLE', id: RLE }, ...START_TOKENS];
const isAddr = a => typeof a === 'string' && /^1[1-9A-HJ-NP-Za-km-z]{25,34}$/.test(a);
const fmt = (v, dec) => { const s = v.toString().padStart(dec + 1, '0'); const w = s.slice(0, s.length - dec), f = s.slice(s.length - dec).replace(/0+$/, ''); return BigInt(w).toLocaleString('en-US') + (f ? '.' + f : ''); };

// symbol or address -> { id, label } (id is 'koin'/'vhp' for those two, as in rescue.js)
function resolveToken(arg) {
  const a = String(arg || '').trim();
  const bySym = LIST.find(t => t.sym.toUpperCase() === a.toUpperCase());
  if (bySym) return { id: bySym.id, label: bySym.sym };
  if (!isAddr(a)) return null;
  const id = a === ADDR.KOIN ? 'koin' : a === ADDR.VHP ? 'vhp' : a;
  const k = LIST.find(t => t.id === id);
  return { id, label: k ? k.sym : a };
}

// "12.5" -> 1250000000n with 8 decimals; null if not a plain positive number with at most `dec` decimals
function parseAmount(s, dec) {
  const m = /^(\d{1,30})(?:\.(\d+))?$/.exec(String(s || '').trim().replace(/,/g, ''));
  if (!m || (m[2] && m[2].length > dec)) return null;
  const v = BigInt(m[1] + (m[2] || '').padEnd(dec, '0'));
  return v > 0n ? v : null;
}

// how much to send, or { error }
function planWithdraw({ token, amountArg, balance, mana, dec }) {
  const all = String(amountArg).trim().toLowerCase() === 'all';
  const want = all ? balance : parseAmount(amountArg, dec);
  if (want === null) return { error: `"${amountArg}" is not an amount. Type a number like 100 or 0.5, or the word all.` };
  if (!(balance > 0n)) return { error: 'The bot holds none of this token.' };
  if (want > balance) return { error: `The bot holds only ${fmt(balance, dec)}.` };
  if (token === 'koin') {
    // KOIN pays for its own transfer with mana, and the bot keeps a little back
    const room = mana > RC_KOIN + MARGIN ? mana - RC_KOIN - MARGIN : 0n;
    if (want > room) return { error: `Not enough mana to move that much KOIN now: at most ${fmt(room, dec)} KOIN. Mana refills over about 5 days.` };
  } else if (mana < RC_KOIN) return { error: 'The bot has under 1 KOIN of mana. Wait a few hours and try again.' };
  return { value: want };
}

async function runWithdraw({ chain, signer, tokenArg, amountArg, to, confirm, anyToken = false, decimals = async () => 8, koinId = 'koin' /* tests: the local chain's KOIN */, log = console.log, dry = false, dataDir = null, accept = {} }) {
  const bot = signer.getAddress();
  const t = resolveToken(tokenArg);
  if (!t) throw new Error(`"${tokenArg}" is not a token. Use KOIN, VHP, vETH, vUSDT, vUSDC, UP, RLE, DRUGS, KOINDX, MK or a token address.`);
  if (to === bot) throw new Error('That is the bot\'s own address. Use your own wallet\'s address.');
  if (LIST.some(k => k.id === to)) throw new Error('That is a token contract, not a wallet. Tokens sent there are lost.');
  const bad = checkDestination(to, bot) || await checkNotContract(chain, to);
  if (bad) throw new Error(bad);
  // another token's own code runs in a transaction the bot signs: only on purpose
  if (!LIST.some(k => k.id === t.id) && !anyToken) throw new Error(`${t.id} is not one of the bot's usual tokens (KOIN, VHP, vETH, vUSDT, vUSDC, UP, RLE, DRUGS, KOINDX, MK). Its own code would run with the bot's signature. If you are sure, add --any-token.`);
  const id = t.id === 'koin' ? koinId : t.id;
  // AB-107: the token's code runs with the bot's signature. Guard on, or the code the bot checked (as the loops do);
  // read right before anything is signed. Even with --any-token: an unchecked token is never sent while the Guard is off.
  const codeBad = await tokenCodeCheck({ chain, bot, id: t.id, label: t.label, pins: readPins(dataDir), accept });
  if (codeBad) throw new Error(`Nothing was sent: ${codeBad} Turn the Bot Guard on first (install-guard.bat), or tell Claude in the project chat.`);
  const dec = await decimals(id);
  if (!Number.isInteger(dec) || dec < 0 || dec > 18) throw new Error('Could not read how many decimals this token has. Nothing was sent.');
  const balance = await chain.balance(id, bot), mana = await chain.mana(bot);
  const plan = planWithdraw({ token: t.id, amountArg, balance, mana, dec });
  if (plan.error) throw new Error(plan.error);
  log(`\nSend  ${fmt(plan.value, dec)} ${t.label}\nFrom  the bot ${bot}\nTo    ${to}\n(the bot holds ${fmt(balance, dec)} ${t.label})`);
  if (dry) { log('\n(dry run: nothing was signed)'); return { sent: false, value: plan.value }; }
  if (!(await confirm(to))) { log('Cancelled. Nothing was sent.'); return { sent: false, value: plan.value }; }
  // read again after the confirmation: the token's code could have changed while you typed
  const codeNow = await tokenCodeCheck({ chain, bot, id: t.id, label: t.label, pins: readPins(dataDir), accept });
  if (codeNow) throw new Error(`Nothing was sent: ${codeNow} Turn the Bot Guard on first (install-guard.bat), or tell Claude in the project chat.`);
  const ops = [await chain.transferOp(id, bot, to, plan.value)];
  // the real mana this transfer needs (a test run on the node, not broadcast), with headroom
  const need = await manaFor(chain, signer, t.id === 'koin' ? [await chain.transferOp(id, bot, to, 1n)] : ops, RC_KOIN);
  const left = t.id === 'koin' ? mana - plan.value : mana;
  if (need + MARGIN > left) throw new Error(`Not enough mana: this transfer needs about ${fmt(need, 8)} KOIN of mana${t.id === 'koin' ? ' left after the KOIN goes out' : ''}. Nothing was sent. Mana refills over about 5 days.`);
  const tx = await chain.send(signer, ops, need);
  log(`SENT ${fmt(plan.value, dec)} ${t.label}  tx ${tx.id}\nYou can start the bot again now.`);
  return { sent: true, value: plan.value, tx: tx.id };
}

async function main() {
  const args = process.argv.slice(2);
  const pos = args.filter(a => !a.startsWith('--'));
  if (pos.length !== 3) { console.log('Usage: withdraw-bot.bat <token> <amount|all> <your wallet address> [--dry]\n  e.g. withdraw-bot.bat UP 100 1AbC...'); process.exit(2); }
  const bad = args.filter(a => a.startsWith('--') && a !== '--dry' && a !== '--any-token');
  if (bad.length) { console.log(`Unknown option ${bad.join(' ')}. Only --dry and --any-token exist. Nothing was sent.`); process.exit(2); }
  const [tokenArg, amountArg, to] = pos;
  const dir = path.join(__dirname, '..');
  const dataDir = path.join(dir, 'data');
  fs.mkdirSync(dataDir, { recursive: true });
  const { acquireLock } = require('./guard');
  try { acquireLock(dataDir); } catch (e) { console.error(e.message + '\nClose the bot window first, then run this again.'); process.exit(3); }
  const cfg = readConfig(path.join(dir, 'config.json'));
  const signer = loadSigner(fs.readFileSync(path.resolve(dir, cfg.keyFile || 'bot.key'), 'utf8'));
  const provider = new Provider(cfg.rpc);
  const DEC_ABI = { methods: { decimals: { argument: 'd.empty', return: 'd.u32', entry_point: 0xee80fd2f, read_only: true } },
    koilib_types: { nested: { d: { nested: { empty: { fields: {} }, u32: { fields: { value: { type: 'uint32', id: 1 } } } } } } } };
  const decimals = async id => {
    const cid = id === 'koin' ? ADDR.KOIN : id === 'vhp' ? ADDR.VHP : id;
    const { result } = await new Contract({ id: cid, abi: DEC_ABI, provider }).functions.decimals();
    return Number(result && result.value);
  };
  const confirm = async dest => {
    const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
    console.log('\nCheck the address above against your wallet.');
    const ok = await confirmEnds(dest, q => new Promise(r => rl.question(q, r)));
    rl.close();
    return ok;
  };
  try {
    await runWithdraw({ chain: makeChain(cfg.rpc), signer, tokenArg, amountArg, to, confirm, decimals, dry: args.includes('--dry'), anyToken: args.includes('--any-token'),
      dataDir, accept: (cfg.loops && cfg.loops.codePins) || {} });
  } catch (e) { console.error('Stopped: ' + (e.message || e)); process.exit(1); }
}

if (require.main === module) main();
module.exports = { resolveToken, parseAmount, planWithdraw, runWithdraw };
