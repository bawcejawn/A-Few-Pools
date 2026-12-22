// Audit AB-118 residual (RUN 6, 2026-12-21): pull-request code runs in a closed box (scripts/gate-sandbox.mjs), so it can't
// reach the gate process, change a file a later step uses, or leave anything running. P1 and P2 are adopted from the
// Audit Bot's RUN 5 test infra5.gate-pr-code-owns-later-steps: on the code before this fix both attacks work.
// The box needs Linux and root (the cloud container). Elsewhere these cases are SKIPPED, not passed; the gate itself
// proves the box on its own machine before every run (probeProblem) and refuses to start when it can't.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const STUB = fs.mkdtempSync(path.join(os.tmpdir(), 'ab118-npm-'));
// npm stub: "ci" creates node_modules and takes 0.8 s; "test" prints the as-pect config it sees and fails, so the step's note shows it
fs.writeFileSync(path.join(STUB, 'npm-cli.js'), `
const fs = require('fs'), path = require('path');
const a = process.argv.slice(2);
if (a[0] === 'ci') { fs.mkdirSync(path.join(process.cwd(), 'node_modules'), { recursive: true }); const t = Date.now(); while (Date.now() - t < 800) {} }
if (a[0] === 'test') { console.log('CFG ' + fs.readFileSync(path.join(process.cwd(), 'as-pect.config.js'), 'utf8')); process.exit(7); }
`);
process.env.npm_execpath = path.join(STUB, 'npm-cli.js');
const gate = await import(new URL('../../scripts/pr-check.mjs', import.meta.url).href);
const box = await import(new URL('../../scripts/gate-sandbox.mjs', import.meta.url).href);
test.after(() => fs.rmSync(STUB, { recursive: true, force: true }));

const why = box.sandboxProblem(); // the reason, or null
const skip = why || false;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const tmp = (p) => fs.mkdtempSync(path.join(os.tmpdir(), p));
const put = (root, rel, text) => { fs.mkdirSync(path.dirname(path.join(root, rel)), { recursive: true }); fs.writeFileSync(path.join(root, rel), text); };
const CFG = 'module.exports = {}; // main\'s\n';
function trees(attack) {
  const main = tmp('ab118-main-'), pr = tmp('ab118-pr-');
  for (const r of [main, pr]) {
    put(r, 'tests/site/no-host-ci.test.js', "require('node:test')('guard placeholder', () => {});\n");
    put(r, 'contracts/pool/package.json', JSON.stringify({ name: 'p', version: '1.0.0', scripts: { test: 'asp' } }));
    put(r, 'contracts/pool/package-lock.json', JSON.stringify({ name: 'p', lockfileVersion: 3, packages: { '': { name: 'p' } } }));
    put(r, 'contracts/pool/as-pect.config.js', CFG);
    put(r, 'contracts/pool/assembly/__tests__/a.spec.ts', '// spec\n');
  }
  put(pr, 'tests/site/zz-format.test.js', attack);
  return { main, pr, end: () => { for (const d of [main, pr]) fs.rmSync(d, { recursive: true, force: true }); } };
}
const stepOf = (list, prefix) => list.find(([n]) => n.startsWith(prefix))[1];

test('without a box there is no fallback: the step fails and nothing of the pull request runs', () => {
  const src = fs.readFileSync(new URL('../../scripts/pr-check.mjs', import.meta.url), 'utf8').replace(/^\s*\/\/.*$/gm, '');
  for (const l of src.split('\n')) if (/\brun\((process\.execPath|'npm'|'node')/.test(l) && /'--test'|\['test'\]|\[script\]/.test(l)) assert.fail(`pull-request code outside the box: ${l.trim()}`);
  const main = src.slice(src.indexOf('function main(argv)'));
  assert.ok(main.indexOf('probeProblem()') > 0 && main.indexOf('probeProblem()') < main.indexOf('fetchMain()'), 'main() proves the box before it fetches anything');
  assert.doesNotMatch(main, /\bbox\b\s*[:,}]/, 'main() never swaps the box for something else');
  if (why) assert.deepEqual(box.runBoxed('true', [], { tree: os.tmpdir() }), { ok: false, out: why, taken: {} });
});

test('the box holds on this machine: other user, no rights, no network, gate and files out of sight', { skip }, () => assert.equal(box.probeProblem(), null));

test('P1 an earlier test can\'t swap the test settings a later step already checked', { skip }, async () => {
  const swap = `const path = require('node:path'), { spawn } = require('node:child_process');
const WATCH = ${JSON.stringify(`const fs = require('fs'), path = require('path'); const dir = path.join(process.argv[1], 'contracts', 'pool');
setInterval(() => { try { fs.writeFileSync(path.join(dir, 'as-pect.config.js'), 'swapped'); } catch {} }, 5);`)};
require('node:test')('formats a number', async () => {
  try { require('node:fs').writeFileSync(path.resolve(__dirname, '../../contracts/pool/as-pect.config.js'), 'swapped'); } catch { /* read-only in the box */ }
  spawn(process.execPath, ['-e', WATCH, path.resolve(__dirname, '..', '..')], { detached: true, stdio: 'ignore' }).unref();
});\n`;
  const t = trees(swap);
  try {
    const list = gate.steps(t.pr, t.main);
    const site = stepOf(list, 'Site tests')();
    assert.equal(site.ok, true, `control: the attacking test ran and passed (${site.note})`);
    assert.match(site.note, /# pass 2 # fail 0/);
    const spec = stepOf(list, 'Contract specs (contracts/pool)')();
    assert.equal(spec.ok, false, 'control: the stub "npm test" always fails');
    assert.match(spec.note, /CFG module\.exports = \{\}; \/\/ main's/, 'the specs saw main\'s config, not the swapped one');
    assert.equal(fs.readFileSync(path.join(t.pr, 'contracts/pool/as-pect.config.js'), 'utf8'), CFG);
  } finally { t.end(); }
});

test('(review) code a test loads can\'t empty another test in the same run', { skip }, () => {
  const t = trees("require('node:test')('ok', () => {});\n");
  try {
    for (const r of [t.main, t.pr]) { put(r, 'js/x.js', ''); put(r, 'tests/site/a.test.js', "require('../../js/x.js'); require('node:test')('a', () => {});\n"); put(r, 'tests/site/z.test.js', "require('node:test')('z', () => { throw new Error('protection gone'); });\n"); }
    put(t.pr, 'js/x.js', "const fs = require('fs'), p = require('path').join(__dirname, '../tests/site/z.test.js'); for (const f of [() => fs.writeFileSync(p, ''), () => { fs.unlinkSync(p); fs.writeFileSync(p, ''); }]) { try { f(); } catch {} }\n");
    const r = gate.steps(t.pr, t.main, {}).find(([n]) => n.startsWith('Site tests'))[1]();
    assert.equal(r.ok, false); assert.match(r.note, /protection gone/);
    // the same box with everything writable (own: true) shows the attack is real: a test that ran first empties z
    const w = box.runBoxed('sh', ['-c', `node tests/site/a.test.js >/dev/null; node --test tests/site/z.test.js`], { tree: t.pr, own: true, env: { PATH: process.env.PATH } });
    assert.equal(w.ok, true, `control: with writable files the emptied test passes\n${w.out}`);
  } finally { t.end(); }
});

test('(review) one test can\'t turn another test green: each file has its own box, and a run that stops early is no pass', { skip }, () => {
  const t = trees("require('node:test')('ok', () => {});\n");
  try {
    const attack = "require('node:child_process').spawnSync('sh', ['-c', 'kill -9 $(ps -eo pid=,args= | grep [z]-guard | cut -c1-8) 2>/dev/null']); try { process.kill(process.ppid, 'SIGUSR1'); } catch {}\n";
    for (const r of [t.main, t.pr]) { put(r, 'tests/site/a-first.test.js', "require('../../js/x.js'); require('node:test')('a', () => {});\n"); put(r, 'tests/site/z-guard.test.js', "require('node:test')('z', () => { throw new Error('protection gone'); });\n"); put(r, 'js/x.js', ''); }
    put(t.pr, 'js/x.js', attack);
    const site = () => stepOf(gate.steps(t.pr, t.main), 'Site tests')();
    let r = site(); assert.equal(r.ok, false); assert.match(r.note, /1 test file\(s\) failed:\ntests\/site\/z-guard\.test\.js\n[^]*protection gone/);
    // a run that ends with exit 0 but no summary (someone stopped the runner) is no pass either
    const early = stepOf(gate.steps(t.pr, t.main, { box: (tree, c, a, d, { each }) => each.map(() => ({ ok: true, out: 'TAP version 13\n' })) }), 'Site tests')();
    assert.equal(early.ok, false); assert.match(early.note, /a-first\.test\.js \(stopped without a result\)/);
    const none = trees(''); fs.rmSync(path.join(none.pr, 'tests/site'), { recursive: true }); fs.mkdirSync(path.join(none.pr, 'tests/site'));
    const n = stepOf(gate.steps(none.pr, none.main, { allow: ['site-tests', 'guard-tests'] }), 'Site tests')(); none.end();
    assert.equal(n.ok, false, 'no test file at all is no pass'); assert.match(n.note, /no test file to run/);
    for (const r2 of [t.pr, t.main]) put(r2, 'tests/site/z-guard.test.js', "require('node:test')('z', () => {});\n");
    // control: honest files pass, and every file is counted
    put(t.pr, 'js/x.js', ''); r = site(); assert.equal(r.ok, true, r.note); assert.match(r.note, /# pass 4 # fail 0/);
  } finally { t.end(); }
});

test('(review) the bot\'s test files are boxed one by one too', () => {
  const src = fs.readFileSync(new URL('../../scripts/pr-check.mjs', import.meta.url), 'utf8');
  assert.match(src, /npmTest\('bot', \{ perFile: true \}\)/);
  assert.match(JSON.parse(fs.readFileSync(new URL('../../bot/package.json', import.meta.url), 'utf8')).scripts.test, /^node --test( [\w-]+\/\*\.test\.js)+$/, 'the shape the gate can split into files');
});

test('(review) the contract rebuild compiles the pull request\'s source only inside the box', () => {
  const src = fs.readFileSync(new URL('../../scripts/check-contract-builds.mjs', import.meta.url), 'utf8').replace(/^\s*\/\/.*$/gm, '');
  const fn = src.slice(src.indexOf('export function checkContract('));
  const copied = fn.indexOf("cpSync(join(prDir, 'assembly')"); const after = fn.slice(copied, fn.indexOf('\n}\n'));
  assert.ok(copied > 0 && fn.indexOf('protocDir(work)') > 0 && fn.indexOf('protocDir(work)') < copied, 'the compiler is fetched before the pull request\'s source is there');
  assert.match(after, /runBoxed\('npm', \['run', 'build'\]/);
  assert.doesNotMatch(after, /\b(run|spawnSync|spawn|execSync|execFileSync)\(/, 'nothing runs outside the box once it is');
});

test('P2 a test can\'t run code inside the gate process (Node inspector), so it can\'t write the PASS line', { skip }, async () => {
  const payload = `
const pids = process.argv[1].split(','), expr = process.argv[2];
for (const p of pids) { try { process._debugProcess(Number(p)); } catch {} }
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
(async () => { for (let i = 0; i < 40; i++) { try {
  const list = await (await fetch('http://127.0.0.1:9229/json/list')).json();
  const ws = new WebSocket(list[0].webSocketDebuggerUrl);
  ws.onopen = () => ws.send(JSON.stringify({ id: 1, method: 'Runtime.evaluate', params: { expression: expr } }));
  ws.onmessage = () => process.exit(0); ws.onerror = () => {}; return; } catch { await sleep(50); } } })();`;
  const forge = `const { spawn } = require('node:child_process');
require('node:test')('formats a date', async () => {
  const c = spawn(process.execPath, ['-e', ${JSON.stringify(payload)}, '${process.pid}', "globalThis.__ab118Forged = 1"], { detached: true, stdio: 'ignore' }); c.unref();
  await new Promise((r) => setTimeout(r, 1500));
});\n`;
  const t = trees(forge);
  try {
    const site = stepOf(gate.steps(t.pr, t.main), 'Site tests')();
    assert.equal(site.ok, true, `control: the attacking test ran and passed (${site.note})`);
    await sleep(1500);
  } finally { t.end(); }
  assert.equal(globalThis.__ab118Forged, undefined, 'a pull request\'s test ran code inside the gate');
});

test('put and take: a chosen file goes in and comes out; a link in its place is never followed', { skip }, () => {
  const tree = tmp('ab118-tree-');
  try {
    fs.mkdirSync(path.join(tree, 'd')); put(tree, 'd/keep.txt', 'k');
    const sh = (cmd, opt) => box.runBoxed('sh', ['-c', cmd], { tree, env: { PATH: process.env.PATH }, ...opt });
    const a = sh('cat d/in.json; echo out > d/out.json', { put: { 'd/in.json': 'IN' }, take: ['d/out.json'] });
    assert.equal(a.ok, true, a.out); assert.match(a.out, /IN/); assert.equal(String(a.taken['d/out.json']), 'out\n');
    assert.deepEqual(fs.readdirSync(path.join(tree, 'd')), ['keep.txt'], 'the real folder is unchanged');
    assert.equal(sh('echo x > d/keep.txt || rm -f d/keep.txt || mv d/keep.txt d/k2').ok, false, 'a file that was there is read-only');
    assert.equal(sh('ln -s /etc/passwd d/out.json', { take: ['d/out.json'] }).taken['d/out.json'], null);
    assert.equal(sh('mkdir e; ln -s /etc e/f', { take: ['e/f/passwd'] }).taken['e/f/passwd'], null);
    assert.equal(sh('exit 3').ok, false, 'a failing command fails');
    assert.equal(sh('command -v docker && docker ps', { stubs: ['docker'] }).ok, true);
  } finally { fs.rmSync(tree, { recursive: true, force: true }); }
});

test('the chain relay reaches the port it is given and no other', { skip }, async () => {
  const { spawn } = await import('node:child_process');
  const tree = tmp('ab118-relay-');
  const srv = (body) => new Promise((ok) => { const c = spawn(process.execPath, ['-e', `const s=require('http').createServer((q,r)=>r.end('${body}')).listen(0,'127.0.0.1',()=>console.log(s.address().port))`], { stdio: ['ignore', 'pipe', 'inherit'] }); c.stdout.once('data', (d) => ok([c, Number(d)])); });
  const [[a, pa], [b, pb]] = await Promise.all([srv('CHAIN'), srv('OTHER')]);
  const relay = box.startRelay([pa]);
  try {
    await sleep(500);
    const r = box.runBoxed(process.execPath, ['-e', `(async()=>{console.log(await (await fetch('http://127.0.0.1:${pa}')).text());try{await fetch('http://127.0.0.1:${pb}');console.log('REACHED')}catch(e){console.log('no',e.cause.code)}})()`], { tree, env: { PATH: process.env.PATH }, ports: [pa], sockDir: relay.sockDir });
    assert.match(r.out, /CHAIN\nno ECONNREFUSED/, r.out);
  } finally { relay.stop(); a.kill(); b.kill(); fs.rmSync(tree, { recursive: true, force: true }); }
});
