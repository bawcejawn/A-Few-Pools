// Carl, 2026-12-16: config.json saved by PowerShell 5.1 (Set-Content -Encoding utf8) starts with an invisible
// byte-order mark; JSON.parse refused it and the bot would not start. Every tool reads config.json through readConfig.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { readConfig, parseConfig } = require('../src/config-file');

test('config.json with a byte-order mark (PowerShell 5.1) reads like one without', () => {
  const f = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'kcbot-bom-')), 'config.json');
  fs.writeFileSync(f, '\uFEFF{\n  "mode": "paper",\n  "alerts": { "url": "https://x.example/send" }\n}\n', 'utf8');
  assert.deepStrictEqual(readConfig(f), { mode: 'paper', alerts: { url: 'https://x.example/send' } });
  assert.deepStrictEqual(parseConfig('{"a":1}'), { a: 1 });
  assert.throws(() => parseConfig('\uFEFF\uFEFF{}'), SyntaxError, 'only one leading mark is allowed; real damage still fails');
  assert.throws(() => parseConfig('{"a":\uFEFF1}'), SyntaxError, 'a mark inside the JSON is still an error');
});

test('every bot tool reads config.json through readConfig (none parses it raw)', () => {
  const dir = path.join(__dirname, '..', 'src');
  for (const f of fs.readdirSync(dir).filter(x => x.endsWith('.js'))) {
    const src = fs.readFileSync(path.join(dir, f), 'utf8');
    const raw = src.match(/JSON\.parse\(fs\.readFileSync\([^)]*(config\.json|cfgPath|CFG)\b[^;]*/g) || [];
    for (const r of raw) assert.ok(r.includes(".replace(/^\\uFEFF/, '')"), f + ' parses config.json without allowing a byte-order mark: ' + r);
  }
  const setup = fs.readFileSync(path.join(__dirname, '..', '..', 'workers', 'alerts', 'setup-alerts.mjs'), 'utf8');
  assert.match(setup, /readFileSync\(cfgFile, 'utf8'\)\.replace\(\/\^\\uFEFF\/, ''\)/);
});

test('check-setup.js (runs on its own) reads a config.json that has a byte-order mark', () => {
  const { execFileSync } = require('child_process');
  const bot = fs.mkdtempSync(path.join(os.tmpdir(), 'kcbot-bomsetup-'));
  fs.mkdirSync(path.join(bot, 'src'));
  fs.copyFileSync(path.join(__dirname, '..', 'src', 'check-setup.js'), path.join(bot, 'src', 'check-setup.js'));
  fs.writeFileSync(path.join(bot, 'config.json'), '﻿' + JSON.stringify({ mode: 'paper', loops: {}, vhp: {} }), 'utf8');
  let out = '';
  try { out = execFileSync(process.execPath, [path.join(bot, 'src', 'check-setup.js')], { cwd: bot, encoding: 'utf8' }); } catch (e) { out = String(e.stdout || '') + String(e.stderr || ''); }
  assert.ok(!/Could not read config\.json/.test(out), out.slice(0, 300));
});
