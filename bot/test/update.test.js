const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { verify, plan, isCommit, isSha256, sha256 } = require('../src/update');

test('updater: refuses a download whose SHA-256 differs from the approved one', () => {
  const zip = Buffer.from('the real release');
  assert.strictEqual(verify(zip, sha256(zip)), sha256(zip));
  assert.strictEqual(verify(zip, sha256(zip).toUpperCase()), sha256(zip), 'upper-case hash accepted');
  assert.throws(() => verify(Buffer.from('a tampered release'), sha256(zip)), /REFUSED/);
  assert.throws(() => verify(zip, ''), /64 hexadecimal/);
  assert.throws(() => verify(zip, 'abc'), /64 hexadecimal/);
});

test('updater: only a full commit id and a full SHA-256 are accepted (no branch names like main)', () => {
  assert.ok(isCommit('c2bb52f0c2bb52f0c2bb52f0c2bb52f0c2bb52f0'));
  for (const bad of ['main', 'refs/heads/main', 'c2bb52f', 'C2BB52F0C2BB52F0C2BB52F0C2BB52F0C2BB52F0', '', undefined]) assert.ok(!isCommit(bad), String(bad));
  assert.ok(isSha256('a'.repeat(64)));
  assert.ok(!isSha256('a'.repeat(63)) && !isSha256('g'.repeat(64)));
});

test('updater: installs the bot and its three outside files, never keys, config, data, backups or node_modules', () => {
  const src = fs.mkdtempSync(path.join(os.tmpdir(), 'upd-src-'));
  const put = (r, s = 'x') => { const p = path.join(src, ...r.split('/')); fs.mkdirSync(path.dirname(p), { recursive: true }); fs.writeFileSync(p, s); };
  for (const r of ['bot/src/bot.js', 'bot/package.json', 'bot/guard/bot-guard.wasm', 'js/abi.js', 'js/loopcore.js', 'js/pools.js', 'contracts/pool/build/pool-abi.json', 'contracts/pool/deploy.js', 'index.html',
    'bot/bot.key', 'bot/config.json', 'bot/data/ledger.jsonl', 'bot/backups/b.zip', 'bot/node_modules/x/index.js', 'bot/STOP', 'bot/other.key', 'contracts/pool/pool-contract.key']) put(r);
  const files = plan(src, '/install').map(([r]) => r).sort();
  assert.deepStrictEqual(files, ['bot/guard/bot-guard.wasm', 'bot/package.json', 'bot/src/bot.js', 'contracts/pool/build/pool-abi.json', 'js/abi.js', 'js/loopcore.js']);
});

test('npm ci runs without shell: true (no DEP0190 warning); on Windows this same node.exe runs npm-cli.js by full path', () => {
  const { npmCiCommand } = require('../src/update');
  const [c, a] = npmCiCommand('win32', 'C:\\Program Files\\nodejs\\node.exe');
  assert.strictEqual(c, 'C:\\Program Files\\nodejs\\node.exe', 'full path, never a bare name looked up in the bot folder');
  assert.deepStrictEqual(a, ['C:\\Program Files\\nodejs\\node_modules\\npm\\bin\\npm-cli.js', 'ci', '--workspaces=false', '--ignore-scripts', '--no-audit', '--no-fund']);
  assert.deepStrictEqual(npmCiCommand('linux'), ['npm', ['ci', '--workspaces=false', '--ignore-scripts', '--no-audit', '--no-fund']]);
  const src = require('fs').readFileSync(require('path').join(__dirname, '..', 'src', 'update.js'), 'utf8');
  assert.doesNotMatch(src, /shell:\s*(true|process\.platform)/, 'no shell option anywhere in the updater');
});
