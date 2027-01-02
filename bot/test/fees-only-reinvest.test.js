// Carl 2026-12-18: "nothing but fees earned should be going back into the pools", and KOIN, UP, vETH, vUSDT, vUSDC
// fees are always kept (never sold). Loop profit is never earned KOIN for the KOIN side of a reinvest; an earned.json
// written before this change (fees + loop profits) is cut back to its fee part from the ledger.
const test = require('node:test');
const assert = require('node:assert');
const os = require('os');
const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');
const { Bot } = require('../src/bot');
const { ADDR } = require('../src/chain');

const E8 = 100000000n;
const UP = '17t977jJZ7DYKPQsjqtStbpvmde1DditXW';
const VETH = '1Tf1QKv3gVYLjq34yURSHw5ErTYbFjqTG', VUSDT = '12VoHz41a4HtfiyhTWbg9RXqGMRbYk6pXh', VUSDC = '1N8iYrYEJdCVK1rhbqv3qZUzHcpoeKmFnj';
const DRUGS = '1A7ix1dr77wUVD3XtCwbthbysT5LeB1CeG', KOINDX = '1DdERbxQte8XCwLQT8KVDyq1NJo5EGhpdg', MK = '1HMmpaijocfMvTXDZ6hchQdqDfg2YoFdca';
const notifier = { async send() { return true; }, dailyDue() { return null; } };

function mkBot(dir, extra = {}) {
  dir = dir || fs.mkdtempSync(path.join(os.tmpdir(), 'feesonly-'));
  const bot = new Bot({
    mode: 'live', rpc: [], producerAddress: '1DAHmrQJMAbn4FmMMrew78wPUizjVdbBrd', reserveKoin: 100, lowBalanceKoin: 150, pollMs: 3000, remotePause: false,
    vhp: { enabled: false }, loops: { enabled: false, includeUnlisted: false, allowTokens: [] }, paper: { startKoin: 1000 }, ...extra,
  }, { chain: {}, dataDir: dir, notifier, signer: { getAddress: () => '1Bot' }, stopFile: path.join(dir, 'STOP') });
  return { bot, dir };
}
const row = r => JSON.stringify({ t: '2026-12-17T00:00:00Z', mode: 'live', ...r });

test('an old earned.json (fees + loop profits) keeps only the fee KOIN not yet reinvested', () => {
  const { dir } = mkBot();
  fs.writeFileSync(path.join(dir, 'earned.json'), JSON.stringify({ koin: (613500n * E8).toString() }));
  fs.writeFileSync(path.join(dir, 'ledger.jsonl'), [
    row({ kind: 'earned', koin: 613000, why: 'loop' }),
    row({ kind: 'earned', koin: 300, why: 'fees' }),
    row({ kind: 'earned', koin: 2, why: 'aggregator fee' }),
    row({ kind: 'compound', tokenA: ADDR.KOIN, tokenB: UP, a: 100, b: 5000 }),
    row({ kind: 'compound', tokenA: UP, tokenB: ADDR.KOIN, a: 10, b: 50 }),
    row({ kind: 'earned', koin: 999, why: 'fees', mode: 'paper' }), // other mode: not counted
    'not json',
  ].join('\n') + '\n');
  const { bot } = mkBot(dir);
  assert.strictEqual(bot.earned, 152n * E8, '302 KOIN of fees minus 150 reinvested; the 613,000 loop KOIN is not reinvestable');
  const saved = JSON.parse(fs.readFileSync(path.join(dir, 'earned.json'), 'utf8'));
  assert.strictEqual(saved.feesOnly, true);
  assert.strictEqual(saved.koin, (152n * E8).toString());
  // read again: already fees-only, so the value is taken as it is
  assert.strictEqual(mkBot(dir).bot.earned, 152n * E8);
});

test('the fee part is never more than the old total, and an unreadable ledger gives 0 (fail closed)', () => {
  const { dir } = mkBot();
  fs.writeFileSync(path.join(dir, 'earned.json'), JSON.stringify({ koin: (10n * E8).toString() }));
  fs.writeFileSync(path.join(dir, 'ledger.jsonl'), row({ kind: 'earned', koin: 300, why: 'fees' }) + '\n');
  assert.strictEqual(mkBot(dir).bot.earned, 10n * E8);
  const d2 = mkBot().dir;
  fs.writeFileSync(path.join(d2, 'earned.json'), JSON.stringify({ koin: (500n * E8).toString() }));
  assert.strictEqual(mkBot(d2).bot.earned, 0n, 'no ledger: nothing is reinvestable');
});

test('fee KOIN is still earned; loop profit is not', () => {
  const { bot } = mkBot();
  bot.addEarned(3n * E8, 'fees');
  assert.strictEqual(bot.earned, 3n * E8);
  const src = fs.readFileSync(path.join(__dirname, '..', 'src', 'bot.js'), 'utf8');
  assert.ok(!/addEarned\([^)]*'loop'\)/.test(src), 'no loop profit is booked as earned KOIN');
});

test('UP, vETH, vUSDT, vUSDC, DRUGS, KOINDX, MK fees are always kept, also without keepTokens (B-05)', () => {
  const keep = mkBot().bot.aggKeep();
  for (const t of [UP, VETH, VUSDT, VUSDC]) assert.ok(keep.has(t), t);
  for (const t of [DRUGS, KOINDX, MK]) assert.ok(keep.has(t), 'kept without keepTokens too (B-05): ' + t);
  const k2 = mkBot(null, { aggFees: { keepTokens: ['DRUGS', 'koindx', MK] } }).bot.aggKeep();
  for (const t of [UP, VETH, VUSDT, VUSDC, DRUGS, KOINDX, MK]) assert.ok(k2.has(t), t);
  const k3 = mkBot(null, { aggFees: { keepTokens: [] } }).bot.aggKeep();
  for (const t of [UP, VETH, VUSDT, VUSDC]) assert.ok(k3.has(t), 'an empty list still keeps ' + t);
});

test('check-bot apply adds DRUGS, KOINDX, MK to keepTokens and keeps what was there', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'feesonly-setup-'));
  fs.mkdirSync(path.join(dir, 'src'));
  fs.copyFileSync(path.join(__dirname, '..', 'src', 'check-setup.js'), path.join(dir, 'src', 'check-setup.js'));
  const cfg = path.join(dir, 'config.json');
  fs.writeFileSync(cfg, JSON.stringify({ mode: 'live', aggFees: { keepTokens: [UP, 'mk'] } }));
  let out = '';
  try { out = execFileSync(process.execPath, [path.join(dir, 'src', 'check-setup.js')], { cwd: dir, encoding: 'utf8' }); } catch (e) { out = String(e.stdout || ''); }
  assert.match(out, /Website fees never sold in DRUGS, KOINDX, MK: is false, should be true/);
  try { execFileSync(process.execPath, [path.join(dir, 'src', 'check-setup.js'), '--apply'], { cwd: dir, encoding: 'utf8' }); } catch (e) {}
  const c = JSON.parse(fs.readFileSync(cfg, 'utf8'));
  assert.deepStrictEqual(c.aggFees.keepTokens, [UP, 'mk', 'DRUGS', 'KOINDX']);
  out = '';
  try { out = execFileSync(process.execPath, [path.join(dir, 'src', 'check-setup.js')], { cwd: dir, encoding: 'utf8' }); } catch (e) { out = String(e.stdout || ''); }
  assert.match(out, /Website fees never sold in DRUGS, KOINDX, MK: true/);
});
