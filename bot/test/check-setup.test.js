// check-bot.bat apply writes the agreed settings into config.json for Carl (no hand-editing JSON), keeping a copy.
// Carl's 2026-12-02 choices: VHP buys from a 1% gap down to 0.25% (0.001% when flush), loop bankroll 300.
const test = require('node:test');
const assert = require('node:assert');
const os = require('os');
const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');

test('check-setup --apply sets Carl\'s VHP and bankroll choices, keeps everything else and a backup', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'kcbot-setup-'));
  const bot = path.join(root, 'bot'); fs.mkdirSync(path.join(bot, 'src'), { recursive: true });
  fs.copyFileSync(path.join(__dirname, '..', 'src', 'check-setup.js'), path.join(bot, 'src', 'check-setup.js'));
  const before = { mode: 'live', reserveKoin: 100, vhpManaReserveKoin: 100, vhp: { enabled: true, minEdgePct: 0.005, slippagePct: 0.5 }, loops: { enabled: true, bankrollKoin: 500, floatKoin: 1000 } };
  fs.writeFileSync(path.join(bot, 'config.json'), JSON.stringify(before));
  fs.copyFileSync(path.join(__dirname, '..', 'update-bot.bat'), path.join(bot, 'update-bot.bat'));
  const out = execFileSync(process.execPath, [path.join(bot, 'src', 'check-setup.js'), '--apply'], { encoding: 'utf8' });
  const c = JSON.parse(fs.readFileSync(path.join(bot, 'config.json'), 'utf8'));
  assert.strictEqual(c.vhp.minEdgePct, 1);
  assert.strictEqual(c.vhp.stopEdgePct, 0.25);
  assert.strictEqual(c.vhp.richStopEdgePct, 0.001);
  assert.strictEqual(c.vhp.richManaPct, 70);
  assert.strictEqual(c.vhp.richKoin, 20000);
  assert.strictEqual(c.loops.bankrollKoin, 300);
  for (const id of ['1Tf1QKv3gVYLjq34yURSHw5ErTYbFjqTG', '12VoHz41a4HtfiyhTWbg9RXqGMRbYk6pXh', '1N8iYrYEJdCVK1rhbqv3qZUzHcpoeKmFnj'])
    assert.strictEqual(c.loops.minProfitByToken[id], 0.0005, 'v-token loop minimum');
  assert.strictEqual(c.loops.minProfitByToken['17t977jJZ7DYKPQsjqtStbpvmde1DditXW'], 0.001, 'UP minimum unchanged');
  assert.strictEqual(c.loops.minProfitKoin, 0.0005, 'KOIN loop minimum (Carl, 2026-12-16)');
  assert.strictEqual(c.loops.alsoStart, undefined, 'alsoStart left at its default (vETH, vUSDT, vUSDC on)');
  assert.strictEqual(c.vhpManaReserveKoin, 100, 'Carl keeps 100');
  assert.match(out, /OK {4}Loops also start from vETH, vUSDT, vUSDC: true/);
  assert.strictEqual(c.mode, 'live', 'never changes the mode');
  assert.strictEqual(c.vhp.slippagePct, 0.5); assert.strictEqual(c.loops.floatKoin, 1000); assert.strictEqual(c.reserveKoin, 100);
  assert.deepStrictEqual(JSON.parse(fs.readFileSync(path.join(bot, 'config.json.before-check'), 'utf8')), before, 'old settings kept');
  assert.match(out, /VHP buys start at a gap of \(%\): is 0\.005, should be 1/);
  assert.match(out, /OK {4}update-bot\.bat is the verified version/, 'the current update-bot.bat is not reported as old');
  fs.writeFileSync(path.join(bot, 'update-bot.bat'), '@echo off\r\ngit pull\r\n');
  assert.match(execFileSync(process.execPath, [path.join(bot, 'src', 'check-setup.js')], { encoding: 'utf8' }), /TODO {2}update-bot\.bat is old/);
  fs.rmSync(root, { recursive: true, force: true });
});

test('check-setup: a partial loops.alsoStart gets the missing v-tokens; [] (off on purpose) and null are left alone', () => {
  const VT = ['1Tf1QKv3gVYLjq34yURSHw5ErTYbFjqTG', '12VoHz41a4HtfiyhTWbg9RXqGMRbYk6pXh', '1N8iYrYEJdCVK1rhbqv3qZUzHcpoeKmFnj'];
  const run = alsoStart => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'kcbot-setup-'));
    const bot = path.join(root, 'bot'); fs.mkdirSync(path.join(bot, 'src'), { recursive: true });
    fs.copyFileSync(path.join(__dirname, '..', 'src', 'check-setup.js'), path.join(bot, 'src', 'check-setup.js'));
    fs.writeFileSync(path.join(bot, 'config.json'), JSON.stringify({ vhp: {}, loops: { alsoStart } }));
    execFileSync(process.execPath, [path.join(bot, 'src', 'check-setup.js'), '--apply'], { encoding: 'utf8' });
    const c = JSON.parse(fs.readFileSync(path.join(bot, 'config.json'), 'utf8'));
    fs.rmSync(root, { recursive: true, force: true });
    return c.loops.alsoStart;
  };
  assert.deepStrictEqual([...run([VT[0]])].sort(), [...VT].sort());
  assert.deepStrictEqual(run([]), [], 'off on purpose stays off');
  assert.strictEqual(run(null), null, 'null = default (on), no crash');
});

test('check-setup --apply never writes where money or control goes (pool contract, LP-share wallet, GitHub repo); it only reports them', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'kcbot-setup-'));
  const bot = path.join(root, 'bot'); fs.mkdirSync(path.join(bot, 'src'), { recursive: true });
  fs.copyFileSync(path.join(__dirname, '..', 'src', 'check-setup.js'), path.join(bot, 'src', 'check-setup.js'));
  fs.writeFileSync(path.join(bot, 'config.json'), JSON.stringify({ vhp: {}, loops: {}, fees: { liquidityWallet: '1MyOwnWalletxxxxxxxxxxxxxxxxxxxxx' }, ownPools: {}, github: {} }));
  const out = execFileSync(process.execPath, [path.join(bot, 'src', 'check-setup.js'), '--apply'], { encoding: 'utf8' });
  const c = JSON.parse(fs.readFileSync(path.join(bot, 'config.json'), 'utf8'));
  assert.strictEqual(c.fees.liquidityWallet, '1MyOwnWalletxxxxxxxxxxxxxxxxxxxxx', 'LP-share wallet untouched');
  assert.strictEqual(c.ownPools.contract, undefined, 'pool contract not written');
  assert.strictEqual(c.github.repo, undefined, 'GitHub repo not written');
  assert.match(out, /TODO {2}Reinvested LP shares go to: is "1MyOwnWallet[x]+", expected .* Not changed automatically/);
  assert.strictEqual(c.vhp.minEdgePct, 1, 'ordinary settings are still applied');
  fs.rmSync(root, { recursive: true, force: true });
});

test('check-setup --apply sets the 1 KOIN fee-pile minimum and keeps small piles waiting (Carl 2026-12-04); unset is already right', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'kcbot-setup-'));
  const bot = path.join(root, 'bot'); fs.mkdirSync(path.join(bot, 'src'), { recursive: true });
  fs.copyFileSync(path.join(__dirname, '..', 'src', 'check-setup.js'), path.join(bot, 'src', 'check-setup.js'));
  fs.copyFileSync(path.join(__dirname, '..', 'update-bot.bat'), path.join(bot, 'update-bot.bat'));
  const run = cfg => {
    fs.writeFileSync(path.join(bot, 'config.json'), JSON.stringify(cfg));
    const out = execFileSync(process.execPath, [path.join(bot, 'src', 'check-setup.js'), '--apply'], { encoding: 'utf8' });
    return { out, c: JSON.parse(fs.readFileSync(path.join(bot, 'config.json'), 'utf8')) };
  };
  const set = run({ mode: 'live', vhp: {}, loops: {}, aggFees: { enabled: true, minConvertKoin: 20, dropAfterHours: 24 } });
  assert.strictEqual(set.c.aggFees.minConvertKoin, 1);
  assert.strictEqual(set.c.aggFees.dropAfterHours, 0);
  assert.strictEqual(set.c.aggFees.enabled, true);
  const unset = run({ mode: 'live', vhp: {}, loops: {} });
  // unset already means 1 KOIN and never forget: neither is written (only the DRUGS/KOINDX/MK keep list, Carl 2026-12-18)
  assert.deepStrictEqual(unset.c.aggFees, { keepTokens: ['DRUGS', 'KOINDX', 'MK'] });
  assert.match(unset.out, /OK {4}Sell website fee piles once worth \(KOIN\): 1/);
  fs.rmSync(root, { recursive: true, force: true });
});

test('check-setup --apply adds DRUGS, KOINDX and MK as loop starts and sets the top-up warnings (Carl 2026-12-15)', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'kcbot-setup-'));
  const bot = path.join(root, 'bot'); fs.mkdirSync(path.join(bot, 'src'), { recursive: true });
  fs.copyFileSync(path.join(__dirname, '..', 'src', 'check-setup.js'), path.join(bot, 'src', 'check-setup.js'));
  fs.writeFileSync(path.join(bot, 'config.json'), JSON.stringify({ lowBalanceKoin: 10000, vhp: {}, loops: { starts: ['koin', '17t977jJZ7DYKPQsjqtStbpvmde1DditXW'] } }));
  const out = execFileSync(process.execPath, [path.join(bot, 'src', 'check-setup.js'), '--apply'], { encoding: 'utf8' });
  const c = JSON.parse(fs.readFileSync(path.join(bot, 'config.json'), 'utf8'));
  assert.deepStrictEqual(c.loops.starts, ['koin', '17t977jJZ7DYKPQsjqtStbpvmde1DditXW', '1A7ix1dr77wUVD3XtCwbthbysT5LeB1CeG', '1DdERbxQte8XCwLQT8KVDyq1NJo5EGhpdg', '1HMmpaijocfMvTXDZ6hchQdqDfg2YoFdca']);
  assert.strictEqual(c.lowManaKoin, 300);
  assert.strictEqual(c.lowBalanceKoin, 10000);
  assert.match(out, /FIX {3}Loops also start from DRUGS, KOINDX, MK/);
  const again = execFileSync(process.execPath, [path.join(bot, 'src', 'check-setup.js')], { encoding: 'utf8' });
  assert.match(again, /OK {4}Loops also start from DRUGS, KOINDX, MK: true/);
  fs.rmSync(root, { recursive: true, force: true });
});
