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
  const before = { mode: 'live', reserveKoin: 100, vhp: { enabled: true, minEdgePct: 0.005, slippagePct: 0.5 }, loops: { enabled: true, bankrollKoin: 500, floatKoin: 1000 } };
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
  assert.strictEqual(c.mode, 'live', 'never changes the mode');
  assert.strictEqual(c.vhp.slippagePct, 0.5); assert.strictEqual(c.loops.floatKoin, 1000); assert.strictEqual(c.reserveKoin, 100);
  assert.deepStrictEqual(JSON.parse(fs.readFileSync(path.join(bot, 'config.json.before-check'), 'utf8')), before, 'old settings kept');
  assert.match(out, /VHP buys start at a gap of \(%\): is 0\.005, should be 1/);
  assert.match(out, /OK {4}update-bot\.bat is the verified version/, 'the current update-bot.bat is not reported as old');
  fs.writeFileSync(path.join(bot, 'update-bot.bat'), '@echo off\r\ngit pull\r\n');
  assert.match(execFileSync(process.execPath, [path.join(bot, 'src', 'check-setup.js')], { encoding: 'utf8' }), /TODO {2}update-bot\.bat is old/);
  fs.rmSync(root, { recursive: true, force: true });
});
