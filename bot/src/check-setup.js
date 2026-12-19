// Checks the bot's setup on this PC against what we agreed, and (with --apply) fixes the settings.
//   node src/check-setup.js          report only
//   node src/check-setup.js --apply  also set the agreed values in config.json (keeps a copy first)
// It never prints or changes your keys.
const fs = require('fs');
const path = require('path');
const { execSync } = require('child_process');

const DIR = path.join(__dirname, '..');
const ROOT = path.join(DIR, '..');
const CFG = path.join(DIR, 'config.json');
const UP = '17t977jJZ7DYKPQsjqtStbpvmde1DditXW';
// Carl 2026-12-15: loops also start from these (he funds the bot with them himself; the bot never buys them with KOIN).
// DRUGS and MK run the checked KoinCity token code (read on chain 2026-12-15), KOINDX is on the KoinDX list; each still
// passes the bot's code/list checks before every trade.
const NEW_STARTS = [['DRUGS', '1A7ix1dr77wUVD3XtCwbthbysT5LeB1CeG'], ['KOINDX', '1DdERbxQte8XCwLQT8KVDyq1NJo5EGhpdg'], ['MK', '1HMmpaijocfMvTXDZ6hchQdqDfg2YoFdca']];
const VTOKENS = [['vETH', '1Tf1QKv3gVYLjq34yURSHw5ErTYbFjqTG'], ['vUSDT', '12VoHz41a4HtfiyhTWbg9RXqGMRbYk6pXh'], ['vUSDC', '1N8iYrYEJdCVK1rhbqv3qZUzHcpoeKmFnj']];
const apply = process.argv.includes('--apply');
const MONEY = true;

const ok = m => console.log('  OK    ' + m);
const fix = m => console.log('  FIX   ' + m);
const todo = m => console.log('  TODO  ' + m);

let c;
try { c = JSON.parse(fs.readFileSync(CFG, 'utf8').replace(/^\uFEFF/, '')) /* a byte-order mark (PowerShell 5.1) is allowed; this file runs on its own */; } catch (e) { console.log('Could not read config.json: ' + e.message); process.exit(1); }
c.vhp = c.vhp || {}; c.loops = c.loops || {}; c.fees = c.fees || {}; c.ownPools = c.ownPools || {};

// is this token on the website-fee keep list (by address, or by name as the bot also reads it)?
const keepHas = (sym, id) => (Array.isArray((c.aggFees || {}).keepTokens) ? c.aggFees.keepTokens : []).some(x => String(x || '').trim() === id || String(x || '').trim().toLowerCase() === sym.toLowerCase());

// what we agreed: [label, current value, wanted value, setter]
const wanted = [
  // MONEY = where money or control goes: never written by --apply (only reported), so code can't redirect it (AB-022)
  ['Pool contract', c.ownPools.contract, '17JXKTCKbhAemkUnU7414frEXBj2X6DebR', v => { c.ownPools.contract = v; }, MONEY],
  ['Reinvested LP shares go to', c.fees.liquidityWallet, '18FJuoSUyrEXjWjmYzTcfd4ANPwY2vrxjR', v => { c.fees.liquidityWallet = v; }, MONEY],
  ['Claim owner fees from ($)', c.fees.claimUsd, 1, v => { c.fees.claimUsd = v; }],
  // 100 (Carl's live value, kept 2026-12-02): 2000 held loops back for VHP buys
  ['Mana kept for VHP buys (KOIN)', c.vhpManaReserveKoin, 100, v => { c.vhpManaReserveKoin = v; }],
  // Carl, 2026-12-16: KOIN loops worth taking from 0.0005 KOIN profit (was 0.001)
  ['Loop minimum profit (KOIN)', c.loops.minProfitKoin, 0.0005, v => { c.loops.minProfitKoin = v; }],
  ['Loop mana kept back (KOIN)', c.loops.loopManaKoin, 0, v => { c.loops.loopManaKoin = v; }],
  ['UP loop minimum (KOIN value)', (c.loops.minProfitByToken || {})[UP], 0.001, v => { c.loops.minProfitByToken = Object.assign(c.loops.minProfitByToken || {}, { [UP]: v }); }],
  // Carl, 2026-12-02: start VHP buys at a 1% gap, buy down to 0.25%; when flush (mana over 70% and KOIN over 20,000)
  // buy down to 0.001%; loop bankroll 500 -> 300 KOIN
  ['VHP buys start at a gap of (%)', c.vhp.minEdgePct, 1, v => { c.vhp.minEdgePct = v; }],
  ['VHP buys stop at a gap of (%)', c.vhp.stopEdgePct, 0.25, v => { c.vhp.stopEdgePct = v; }],
  ['When flush, VHP buys stop at (%)', c.vhp.richStopEdgePct, 0.001, v => { c.vhp.richStopEdgePct = v; }],
  ['Flush means mana over (% of KOIN)', c.vhp.richManaPct, 70, v => { c.vhp.richManaPct = v; }],
  ['Flush means KOIN over', c.vhp.richKoin, 20000, v => { c.vhp.richKoin = v; }],
  ['KOIN kept for loops (bankroll)', c.loops.bankrollKoin, 300, v => { c.loops.bankrollKoin = v; }],
  // vETH, vUSDT, vUSDC loops are on by default (loops.alsoStart); Carl, 2026-12-02: their minimum is 0.0005 KOIN value
  ...VTOKENS.map(([sym, id]) => [`${sym} loop minimum (KOIN value)`, (c.loops.minProfitByToken || {})[id], 0.0005, v => { c.loops.minProfitByToken = Object.assign(c.loops.minProfitByToken || {}, { [id]: v }); }]),
  // unset = on (the default); [] = turned off on purpose, left alone; a partial list gets the missing ones added
  ['Loops also start from vETH, vUSDT, vUSDC', c.loops.alsoStart == null || (Array.isArray(c.loops.alsoStart) && (c.loops.alsoStart.length === 0 || VTOKENS.every(([, id]) => c.loops.alsoStart.includes(id)))), true,
    () => { c.loops.alsoStart = [...new Set([...(Array.isArray(c.loops.alsoStart) ? c.loops.alsoStart : []), ...VTOKENS.map(([, id]) => id)])]; }],
  // Carl, 2026-12-04: sell website fee piles (not UP) once worth 1 KOIN, and keep small piles waiting instead of
  // forgetting them after a day (unset = these values)
  ['Sell website fee piles once worth (KOIN)', (c.aggFees || {}).minConvertKoin ?? 1, 1, v => { c.aggFees = Object.assign(c.aggFees || {}, { minConvertKoin: v }); }],
  ['Forget small fee piles after (hours, 0 = never)', (c.aggFees || {}).dropAfterHours ?? 0, 0, v => { c.aggFees = Object.assign(c.aggFees || {}, { dropAfterHours: v }); }],
  // Carl, 2026-12-18: website fees in DRUGS, KOINDX and MK are kept, never sold, while he decides what to do with them
  // (UP, vETH, vUSDT, vUSDC are always kept by the bot itself). Entries already there are left as they are.
  ['Website fees never sold in DRUGS, KOINDX, MK', NEW_STARTS.every(([sym, id]) => keepHas(sym, id)), true,
    () => { c.aggFees = c.aggFees || {}; c.aggFees.keepTokens = [...(Array.isArray(c.aggFees.keepTokens) ? c.aggFees.keepTokens : []), ...NEW_STARTS.filter(([sym, id]) => !keepHas(sym, id)).map(([sym]) => sym)]; }],
  ['Loops also start from DRUGS, KOINDX, MK', NEW_STARTS.every(([, id]) => (c.loops.starts || []).includes(id)), true,
    () => { c.loops.starts = [...new Set([...(c.loops.starts || ['koin']), ...NEW_STARTS.map(([, id]) => id)])]; }],
  // the top-up warnings (bot window + alert email, at most every 6 hours): KOIN below 10,000, mana below 300 KOIN
  ['Warn when the bot\'s KOIN is below', c.lowBalanceKoin, 10000, v => { c.lowBalanceKoin = v; }],
  ['Warn when the bot\'s mana is below (KOIN)', c.lowManaKoin, 300, v => { c.lowManaKoin = v; }],
  ['Loops start from KOIN and UP', (c.loops.starts || []).includes('koin') && (c.loops.starts || []).includes(UP), true, () => { c.loops.starts = [...new Set([...(c.loops.starts || ['koin']), 'koin', UP])]; }],
];

console.log('\nSettings (config.json)');
let changes = 0;
for (const [label, cur, want, set, money] of wanted) {
  if (cur === want) ok(`${label}: ${want}`);
  else if (money) todo(`${label}: is ${cur === undefined ? '(not set)' : JSON.stringify(cur)}, expected ${JSON.stringify(want)}. Not changed automatically: compare it with the chat or afewpools.com and change it in config.json yourself if it is really wrong`);
  else { (apply ? fix : todo)(`${label}: is ${cur === undefined ? '(not set)' : JSON.stringify(cur)}, should be ${JSON.stringify(want)}`); if (apply) { set(want); changes++; } }
}
if (apply && changes) {
  fs.copyFileSync(CFG, CFG + '.before-check');
  fs.writeFileSync(CFG, JSON.stringify(c, null, 2));
  console.log(`  Saved ${changes} change(s). Old settings kept in config.json.before-check. Restart the bot to use them.`);
}

console.log('\nFiles on this PC');
const upd = fs.existsSync(path.join(DIR, 'update-bot.bat')) ? fs.readFileSync(path.join(DIR, 'update-bot.bat'), 'utf8') : '';
// the verified updater (update-bot.bat runs src\update.js, which checks the SHA-256); update-bot.bat itself comes with each update
/src[\\/]update\.js/.test(upd) ? ok('update-bot.bat is the verified version (checks the SHA-256)') : todo('update-bot.bat is old: download the new one (see the chat) before updating');
fs.existsSync(path.join(DIR, 'src', 'report.js')) ? ok('report-bot.bat / report.js present') : todo('report.js missing: run update-bot.bat');
fs.existsSync(path.join(DIR, 'bot.key')) ? ok('bot.key present (keep it backed up)') : todo('bot.key missing');
const pk = path.join(ROOT, 'contracts', 'pool', 'pool-contract.key');
fs.existsSync(pk) ? todo('pool-contract.key is still on this PC: copy it to the USB stick, check the copy, then delete it here') : ok('pool-contract.key is not on this PC');
const backups = fs.existsSync(path.join(DIR, 'backups')) ? fs.readdirSync(path.join(DIR, 'backups')).filter(f => f.endsWith('.kcbak')) : [];
backups.length ? ok(`${backups.length} backup file(s) in bot\\backups (copy the newest to the USB stick)`) : todo('no backup yet: run backup-bot.bat');

console.log('\nWindows');
let auto = false;
try { execSync('schtasks /query /tn "A Few Pools bot"', { stdio: 'ignore' }); auto = true; } catch (e) {}
if (!auto) { try { execSync('schtasks /query /tn "Koin-chart bot"', { stdio: 'ignore' }); auto = 'old'; } catch (e) {} }
if (auto !== true) { try { execSync('reg query "HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Run" /v "A Few Pools bot"', { stdio: 'ignore' }); auto = true; } catch (e) {} }
  if (auto !== true) { const lnk = path.join(process.env.APPDATA || '', 'Microsoft', 'Windows', 'Start Menu', 'Programs', 'Startup', 'A Few Pools bot.lnk'); if (fs.existsSync(lnk)) auto = true; }
auto === true ? ok('starts by itself at login') : auto === 'old' ? todo('autostart uses the old name: run install-autostart.bat once to rename it') : todo('not set to start at login: run install-autostart.bat');
console.log('');
