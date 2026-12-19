// AB-109 / AB-063 rest (15 Dec audit, RUN 1):
// - the EVM escrow's whole CREATION code (kt/tools/escrow/evm/EscrowFee.json "bytecode", one of our own kt/ files the
//   kt/ gate does not judge) is pinned by sha256 in shipped code, and the page refuses to put any other build on a
//   chain; before, only the runtime it returns was pinned, so changed set-up code (planting a deal in storage, the
//   AB-101 pattern) passed every check;
// - kt-sync refuses a kt/SOURCE older than main's (kt/ never moves back to Koinos Tools code fixed since).
// Run: node --test tests/site/ab109-escrow-creation-pin.test.js
'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const vm = require('node:vm');
const { execFileSync } = require('node:child_process');
const { pathToFileURL } = require('node:url');

const ROOT = path.join(__dirname, '..', '..');
const read = (p) => fs.readFileSync(path.join(ROOT, p), 'utf8');
globalThis.window = globalThis;
globalThis.self = globalThis;
for (const f of ['vendor/long-5.3.2.js', 'vendor/koilib-10.0.0.min.js']) vm.runInThisContext(read(f));
const imp = (p) => import(pathToFileURL(path.join(ROOT, p)).href);

test('the shipped EscrowFee.json creation code is exactly the pinned build', async () => {
  const { ESCROW_CREATION } = await imp('js/escrow-evm.js');
  const build = JSON.parse(read('kt/tools/escrow/evm/EscrowFee.json'));
  const sha = crypto.createHash('sha256').update(Buffer.from(String(build.bytecode).replace(/^0x/, ''), 'hex')).digest('hex');
  assert.strictEqual(ESCROW_CREATION[sha], 'afp-escrow-fee/3', `sha256(creation code) ${sha} is not pinned`);
  assert.strictEqual(build.template, 'afp-escrow-fee/3');
  assert.strictEqual(Object.keys(ESCROW_CREATION).length, 1, 'one build may be put on a chain');
  assert.ok(Object.isFrozen(ESCROW_CREATION));
});

test('the owner deploy refuses any creation code but the pinned one, before the wallet is asked', () => {
  const js = read('js/escrow-evm.js');
  const fn = js.slice(js.indexOf('async function deploy()'), js.indexOf('async function deploy()') + 2500);
  const check = fn.indexOf('ESCROW_CREATION[creationSha] !== TAKES_DEALS');
  assert.ok(check > 0, 'deploy checks the creation pin');
  assert.match(fn, /const creationSha = await sha256Hex\(hexToBytes\(String\(build\.bytecode \|\| ''\)\)\);/);
  assert.ok(check < fn.indexOf('sendWalletTx('), 'the check comes before anything is sent');
});

function gitRepo() {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'ab109-kt-'));
  const g = (...a) => execFileSync('git', ['-C', d, ...a], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
  g('init', '-q');
  g('config', 'user.email', 't@t');
  g('config', 'user.name', 't');
  const commit = (n) => { fs.writeFileSync(path.join(d, 'f'), String(n)); g('add', 'f'); g('commit', '-q', '-m', String(n)); return g('rev-parse', 'HEAD'); };
  return { d, commit };
}

test('kt-sync: kt/SOURCE may stay or move forward, never back to an older Koinos Tools commit', async () => {
  const { notOlder } = await imp('scripts/kt-sync.mjs');
  const { d, commit } = gitRepo();
  try {
    const a = commit(1), b = commit(2), c = commit(3);
    assert.strictEqual(notOlder(d, b, b), '', 'same commit');
    assert.strictEqual(notOlder(d, b, c), '', 'newer');
    assert.match(notOlder(d, b, a), /not the same as or newer than main's/, 'older');
    assert.strictEqual(notOlder(d, '', a), '', 'no base yet (a first sync)');
    assert.match(notOlder(d, b, 'f'.repeat(40)), /not the same as or newer/, 'unknown commit: refused');
    assert.match(notOlder(d, 'e'.repeat(40), b), /is not in the Koinos Tools checkout/, 'a base the checkout lacks: refused, and said so');
  } finally { fs.rmSync(d, { recursive: true, force: true }); }
  // the gate runs main's kt-sync with --repo <PR>: the base is main's own kt/SOURCE
  assert.match(read('scripts/kt-sync.mjs'), /const base = r >= 0 \? readSource\(path\.join\(ROOT, 'kt'\)\) : committedSource\(\);[\s\S]{0,300}?if \(r >= 0 && !\/\^\[0-9a-f\]\{40\}\$\/\.test\(base\)\) throw[^\n]*\n\s*const back = notOlder\(kt, base, sha\);\s*if \(back\) throw new Error\(back\);/);
});
