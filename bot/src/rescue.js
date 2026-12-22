// EMERGENCY ONLY: moves everything out of the bot's address to a new address you control.
// Use it if bot.key may have been seen by someone else (see the printed emergency plan).
//   rescue-bot.bat <new address>            move everything now
//   rescue-bot.bat <new address> --watch    then keep sending KOIN as its mana comes back (Ctrl+C to stop)
//   rescue-bot.bat <new address> --dry      only show what it would send
//   add --token <address> for any other token the bot holds (more than one: --token a,b)
// The bot must be closed first. Once you confirm, it leaves a STOP file so the bot does not trade if started again.
// Order: the known tokens (VHP, vETH, vUSDT, vUSDC, UP) in one transaction, then any other token on its own (its code
// runs in a transaction the bot signs, so it goes after the known tokens), then KOIN last. On Koinos, KOIN
// can only move as fast as its mana allows (it refills over about 5 days), for a thief too: --watch keeps sending.
const fs = require('fs');
const { readConfig } = require('./config-file');
const path = require('path');
const readline = require('readline');
const { makeChain, loadSigner, ADDR } = require('./chain');
const { utils } = require('koilib');
const { tokenCodeCheck, readPins } = require('./code-check');
// Hard-coded on purpose: update-bot.bat installs only bot/ plus a few shared files, not js/pools-config.js
// (bot/test/rescue.test.js checks these still match it).
const TOKENS = { vETH: '1Tf1QKv3gVYLjq34yURSHw5ErTYbFjqTG', vUSDT: '12VoHz41a4HtfiyhTWbg9RXqGMRbYk6pXh', vUSDC: '1N8iYrYEJdCVK1rhbqv3qZUzHcpoeKmFnj' };
const RLE = '1Ee4FLRyLWEhmhGZzwiRe82yXtJmq5J7yJ'; // official token, not in KNOWN: its code runs in its own transaction
const POOL_CONTRACT = '17JXKTCKbhAemkUnU7414frEXBj2X6DebR', KOIN_USD_POOL = '1E8AjPZxKLJGFouXtNNkPcYxAgsTh4AUTN';
// the bot's loop start tokens (Carl 2026-12-15): Carl funds the bot with them (withdraw-bot.bat takes them by name)
const START_TOKENS = [{ sym: 'DRUGS', id: '1A7ix1dr77wUVD3XtCwbthbysT5LeB1CeG' }, { sym: 'KOINDX', id: '1DdERbxQte8XCwLQT8KVDyq1NJo5EGhpdg' }, { sym: 'MK', id: '1HMmpaijocfMvTXDZ6hchQdqDfg2YoFdca' }];
const KNOWN = [
  { sym: 'VHP', id: 'vhp' },
  ...Object.entries(TOKENS).map(([sym, id]) => ({ sym, id })),
  { sym: 'UP', id: '17t977jJZ7DYKPQsjqtStbpvmde1DditXW' },
  { sym: 'KOIN', id: 'koin' },
];
const NAMES = Object.fromEntries([...KNOWN, { sym: 'RLE', id: RLE }, ...START_TOKENS].map(t => [t.id, t.sym]));
const name = t => NAMES[t] || t;
const RC_KOIN = 100000000n; // mana ceiling for the KOIN transfer (1 KOIN); the chain charges only what it uses
const MARGIN = 10000000n; // 0.1 KOIN more mana left unused, in case an earlier transfer is still landing
// The mana ceiling for a transaction: measured on the node first (a test run that is not broadcast), then
// doubled plus 0.5 KOIN, so a block that costs a bit more still fits. With the Bot Guard on, even one transfer
// costs several KOIN (it was ~6 KOIN in Dec 2026), so a fixed 1 KOIN ceiling failed with "insufficient rc".
const HEADROOM = 50000000n;
async function manaFor(chain, signer, ops, fallback /* only for test chains that cannot measure */) {
  if (typeof chain.measureMana !== 'function') return fallback;
  let used;
  try { used = await chain.measureMana(signer, ops); }
  catch (e) { throw new Error('Could not measure the mana this needs (' + (e.message || e) + '). Nothing was sent.'); }
  return used * 2n + HEADROOM;
}
const WATCH_MS = 10 * 60e3;
const isAddr = a => typeof a === 'string' && /^1[1-9A-HJ-NP-Za-km-z]{25,34}$/.test(a);
const fmt = v => (Number(v) / 1e8).toLocaleString('en-US', { maximumFractionDigits: 8 });

// null if the destination is fine, else why not
function checkDestination(to, bot) {
  if (!isAddr(to)) return `"${to}" does not look like a Koinos address.`;
  let ok = false; try { ok = utils.isChecksumAddress(to); } catch (e) {}
  if (!ok) return `"${to}" is not a valid Koinos address (a letter is wrong). Copy it again from your new wallet.`;
  if (to === bot) return 'That is the bot\'s own address. Use the address of a NEW wallet.';
  const contracts = new Set([ADDR.KOIN, ADDR.VHP, ADDR.PERIPHERY, ADDR.VHP_PAIR, POOL_CONTRACT, KOIN_USD_POOL,
    ...KNOWN.map(t => t.id)].filter(Boolean));
  if (contracts.has(to)) return 'That is a token or pool contract, not a wallet. Tokens sent there are lost.';
  return null;
}

// AB-056: null if the destination has no contract code (a plain wallet), else why not. Any contract (Baskets, a
// KoinDX pair, another token...) is refused, not only the ones listed above. A failed read refuses too.
// A wallet that has code of its own (a smart-contract wallet) is refused too: use a plain new wallet.
async function checkNotContract(chain, to, wait = ms => new Promise(r => setTimeout(r, ms))) {
  if (!chain || typeof chain.isContract !== 'function') return 'Could not check that the address is a wallet. Nothing was sent.';
  let c;
  for (let i = 0; i < 3 && c === undefined; i++) {
    try { c = await chain.isContract(to); } catch (e) { if (i < 2) await wait(2000); }
  }
  if (c === undefined) return 'Could not check that the address is a wallet (the node did not answer). Nothing was sent. Try again in a minute.';
  return c ? 'That address is a contract (it has code), not a plain wallet. Tokens sent there can be lost. Use the address of a new wallet you control.' : null;
}

// every token to look at: the known ones, RLE, the loop start tokens, every token the loops have traded (data/code-pins.json,
// AB-056/107), every fee token the bot has booked (data/agg-fees.json: waiting, parked, kept and evicted) or claimed
// (data/claimed.json), and extras
function rescueTokens(dataDir, extra = []) {
  const out = KNOWN.map(t => t.id);
  let agg = {};
  try { if (dataDir) agg = JSON.parse(fs.readFileSync(path.join(dataDir, 'agg-fees.json'), 'utf8')); } catch (e) {}
  // fees the bot is still holding (dust it stopped tracking is left out: add it with --token if you want it)
  // AB-056: also the evicted piles (fees pushed out of the owed list when it was full; the bot still holds them)
  for (const part of ['owed', 'parked', 'kept', 'evicted']) for (const k of Object.keys((agg && agg[part]) || {})) if (isAddr(k)) out.push(k);
  let claimed = {};
  try { if (dataDir) claimed = JSON.parse(fs.readFileSync(path.join(dataDir, 'claimed.json'), 'utf8')); } catch (e) {}
  for (const k of Object.keys((claimed && typeof claimed === 'object' && claimed) || {})) if (isAddr(k)) out.push(k);
  out.push(RLE, ...START_TOKENS.map(t => t.id));
  // tokens (not the router/pair contracts) the loops have recorded: the bot may still hold some
  for (const [k, v] of Object.entries(readPins(dataDir))) if (isAddr(k) && !(v && v.kind === 'contract')) out.push(k);
  for (const k of extra) if (isAddr(k)) out.push(k);
  const conv = t => (t === ADDR.KOIN ? 'koin' : t === ADDR.VHP ? 'vhp' : t);
  return [...new Set(out.map(conv))];
}

// what to send now, from balances { token: bigint } and the mana now
function planRescue(bal, mana) {
  const knownIds = new Set(KNOWN.map(t => t.id));
  const known = [], others = [];
  for (const [token, amount] of Object.entries(bal)) {
    if (token === 'koin' || !(amount > 0n)) continue;
    (knownIds.has(token) ? known : others).push({ token, amount });
  }
  const koin = bal.koin || 0n;
  const room = mana > RC_KOIN + MARGIN ? mana - RC_KOIN - MARGIN : 0n;
  const koinNow = koin < room ? koin : room;
  return { known, others, koinNow, koinLater: koin - koinNow };
}

// a read that fails is tried twice more; a token still unreadable is reported, never silently skipped
async function readBalances(chain, tokens, who, unreadable = [], wait = ms => new Promise(r => setTimeout(r, ms))) {
  const bal = {};
  for (const t of tokens) {
    for (let i = 0; i < 3; i++) {
      try { bal[t] = await chain.balance(t, who); break; } catch (e) { if (i < 2) await wait(2000); }
    }
    if (bal[t] === undefined) { bal[t] = 0n; unreadable.push(t); }
  }
  return bal;
}

async function runRescue({ chain, signer, to, tokens, confirm, koinId = 'koin' /* tests: the local chain's KOIN */, log = console.log, dry = false, watch = false, onConfirmed = () => {}, sleep = ms => new Promise(r => setTimeout(r, ms)), dataDir = null, accept = {} }) {
  const bot = signer.getAddress();
  const bad = checkDestination(to, bot) || await checkNotContract(chain, to);
  if (bad) throw new Error(bad);
  const unreadable = [];
  const bal = await readBalances(chain, koinId === 'koin' ? tokens : tokens.filter(t => t !== 'koin'), bot, unreadable, sleep);
  if (koinId !== 'koin') bal.koin = await chain.balance(koinId, bot);
  const plan = planRescue(bal, await chain.mana(bot));
  // AB-107: a token's own code runs with the bot's signature. With the Bot Guard off, a token whose code was not checked
  // (changed since the bot pinned it, or never pinned) could move the bot's KOIN: those go last, only once the KOIN is
  // out, each on its own. Checked again right before sending (the code can change while you type the confirmation).
  const pins = readPins(dataDir);
  plan.late = [];
  const sortOut = async () => {
    let guardOn = false;
    if (typeof chain.guardActive === 'function') { try { guardOn = (await chain.guardActive(bot, { strict: true })) === true; } catch (e) { guardOn = false; } }
    for (const part of ['known', 'others']) {
      const keep = [];
      for (const x of plan[part]) {
        const why = await tokenCodeCheck({ chain, bot, id: x.token, label: name(x.token), pins, accept, guardOn });
        if (why) plan.late.push({ ...x, why }); else keep.push(x);
      }
      plan[part] = keep;
    }
  };
  await sortOut();
  log(`\nFrom the bot ${bot}\nTo            ${to}\n`);
  for (const x of [...plan.known, ...plan.others]) log(`  ${fmt(x.amount).padStart(20)}  ${name(x.token)}`);
  for (const x of plan.late) log(`  ${fmt(x.amount).padStart(20)}  ${name(x.token)}   (sent after the KOIN: ${x.why})`);
  log(`  ${fmt(plan.koinNow).padStart(20)}  KOIN now` + (plan.koinLater > 0n ? `   (${fmt(plan.koinLater)} KOIN must wait for mana${watch ? '; --watch keeps sending it' : '; add --watch to keep sending it'})` : ''));
  if (unreadable.length) log(`  could not read: ${unreadable.map(name).join(', ')} (check these by hand afterwards)`);
  if (dry) { log('\n(dry run: nothing was signed)'); return { done: false, plan, failed: [], unreadable }; }
  if (!(await confirm(to))) { log('Cancelled. Nothing was sent.'); return { done: false, plan, failed: [], unreadable }; }
  onConfirmed();
  await sortOut();
  const failed = [];
  const sendSome = async (list, label) => {
    if (!list.length) return true;
    try {
      const ops = []; for (const x of list) ops.push(await chain.transferOp(x.token, bot, to, x.amount));
      const tx = await chain.send(signer, ops, await manaFor(chain, signer, ops, 300000000n));
      log(`SENT ${label}  tx ${tx.id}`);
      return true;
    } catch (e) { return String(e.message || e); }
  };
  // 1. the known tokens together; if that is refused, one by one so one bad token cannot block the others
  if (plan.known.length) {
    const r = await sendSome(plan.known, plan.known.map(x => `${fmt(x.amount)} ${name(x.token)}`).join(', '));
    if (r !== true) for (const x of plan.known) {
      const r1 = await sendSome([x], `${fmt(x.amount)} ${name(x.token)}`);
      if (r1 !== true) { failed.push(x.token); log(`could not send ${name(x.token)}: ${r1.slice(0, 160)}`); }
    }
  }
  // 2. any other token, each on its own
  for (const x of plan.others) {
    const r = await sendSome([x], `${fmt(x.amount)} ${name(x.token)}`);
    if (r !== true) { failed.push(x.token); log(`could not send ${name(x.token)}: ${r.slice(0, 160)}`); }
  }
  // 3. KOIN last, as far as mana allows; with --watch again whenever mana has come back
  const sendKoin = async () => {
    let koin, mana;
    try { koin = await chain.balance(koinId, bot); mana = await chain.mana(bot); } catch (e) { log(`could not read the KOIN balance: ${String(e.message || e).slice(0, 160)}`); return null; }
    let { koinNow, koinLater } = planRescue({ koin }, mana);
    if (koinNow > 0n) {
      try {
        // what one KOIN transfer really costs (measured with a tiny amount), then send what that leaves room for
        const need = await manaFor(chain, signer, [await chain.transferOp(koinId, bot, to, 1n)], RC_KOIN);
        const room = mana > need + MARGIN ? mana - need - MARGIN : 0n;
        if (koinNow > room) { koinLater += koinNow - room; koinNow = room; }
        if (koinNow <= 0n) { log(`could not send KOIN yet: a transfer needs ${fmt(need)} KOIN of mana`); return koin; }
        const tx = await chain.send(signer, [await chain.transferOp(koinId, bot, to, koinNow)], need);
        log(`SENT ${fmt(koinNow)} KOIN  tx ${tx.id}` + (koinLater > 0n ? `  (${fmt(koinLater)} KOIN still waiting for mana)` : ''));
        return koinLater;
      } catch (e) { log(`could not send KOIN yet: ${String(e.message || e).slice(0, 160)}`); return koin; }
    }
    return koin;
  };
  let left = await sendKoin();
  while (watch && (left === null || left > RC_KOIN)) {
    log(`waiting ${WATCH_MS / 60e3} minutes for mana (${left === null ? 'KOIN balance unknown' : fmt(left) + ' KOIN left'}). Ctrl+C stops; you can run this again any time.`);
    await sleep(WATCH_MS);
    left = await sendKoin();
  }
  // 4. tokens whose code was not checked (Bot Guard off), each on its own, only once the KOIN is out (their code could
  // otherwise reach it). Their code still runs with the bot's key: after this, do not use this bot address again.
  const held = [];
  if (plan.late.length) {
    if (left !== null && left <= RC_KOIN) {
      for (const x of plan.late) {
        const r = await sendSome([x], `${fmt(x.amount)} ${name(x.token)}`);
        if (r !== true) { failed.push(x.token); log(`could not send ${name(x.token)}: ${r.slice(0, 160)}`); }
      }
    } else {
      held.push(...plan.late.map(x => x.token));
      log(`\nNot sent yet (their code was not checked and the KOIN is still in the bot): ${held.map(name).join(', ')}. Run this again once the KOIN is out (--watch), or turn the Bot Guard on first.`);
    }
  }
  if (failed.length || unreadable.length || held.length) log(`\nNOT moved: ${[...failed, ...unreadable, ...held].map(name).join(', ')}. Tell Claude in the project chat.`);
  if (left === null) log('\nCould not check the KOIN. Run this again in a few minutes.');
  else log(left > RC_KOIN ? `\n${fmt(left)} KOIN is still in the bot (needs mana). Run again with --watch.` : `\nDone: the KOIN is out${left > 0n ? ` (${fmt(left)} KOIN stays: a transfer needs that much mana, and KOIN cannot pay for its own last bit)` : ''}.`);
  return { done: true, plan, failed, unreadable, held, koinLeft: left };
}

// the destination is the address that is not the value of --token
function parseArgs(args) {
  const ti = args.indexOf('--token');
  const to = args.find((a, i) => !a.startsWith('--') && !(ti >= 0 && i === ti + 1) && isAddr(a));
  const extra = ti >= 0 ? String(args[ti + 1] || '').split(',').map(s => s.trim()) : [];
  return { to, extra };
}

// AB-094: the person types both ends of the address (rescue and withdraw). The last 6 characters alone can be copied by
// a look-alike address (address poisoning: a stranger sends dust from one, and it is copied from the history by
// mistake); matching both ends is far out of reach. ask(question) -> the typed line.
async function confirmEnds(dest, ask) {
  const first = String(await ask('Look at the address IN YOUR WALLET (not the one above) and type its FIRST 6 characters: ')).trim();
  const last = String(await ask('Now type its LAST 6 characters: ')).trim();
  return dest.length > 12 && first === dest.slice(0, 6) && last === dest.slice(-6);
}

async function main() {
  const args = process.argv.slice(2);
  const { to, extra } = parseArgs(args);
  if (!to) { console.log('Usage: rescue-bot.bat <new wallet address> [--watch] [--dry] [--token <address>]'); process.exit(2); }
  const dir = path.join(__dirname, '..');
  const dataDir = path.join(dir, 'data');
  fs.mkdirSync(dataDir, { recursive: true });
  const { acquireLock } = require('./guard');
  try { acquireLock(dataDir); } catch (e) { console.error(e.message + '\nClose the bot window first, then run this again.'); process.exit(3); }
  const cfg = readConfig(path.join(dir, 'config.json'));
  const signer = loadSigner(fs.readFileSync(path.resolve(dir, cfg.keyFile || 'bot.key'), 'utf8'));
  const confirm = async dest => {
    const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
    const ask = q => new Promise(r => rl.question(q, r));
    console.log('\nCheck the address above letter by letter against your NEW wallet (a wallet with a NEW seed phrase).');
    const ok = await confirmEnds(dest, ask);
    rl.close();
    return ok;
  };
  try {
    await runRescue({ chain: makeChain(cfg.rpc), signer, to, tokens: rescueTokens(dataDir, extra), confirm, dry: args.includes('--dry'), dataDir, accept: (cfg.loops && cfg.loops.codePins) || {},
      onConfirmed: () => { fs.writeFileSync(path.join(dir, 'STOP'), `stopped by rescue ${new Date().toISOString()}\n`); console.log('The bot is now STOPPED (STOP file): it will not trade if started again.'); }, watch: args.includes('--watch') });
  } catch (e) { console.error('Stopped: ' + (e.message || e)); process.exit(1); }
}

if (require.main === module) main();
module.exports = { confirmEnds, START_TOKENS, manaFor, HEADROOM, planRescue, runRescue, rescueTokens, checkDestination, checkNotContract, RLE, parseArgs, KNOWN, RC_KOIN, MARGIN, POOL_CONTRACT, KOIN_USD_POOL };
