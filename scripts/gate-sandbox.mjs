// Where the merge gate (scripts/pr-check.mjs) runs pull-request code (audit AB-118 residual, RUN 6, 2026-12-21).
// A pull request's test once reached the gate process itself (Node's inspector, same user) and could have written the
// PASS line. Now every command that runs pull-request code gets its own closed box, thrown away when the command ends:
//   - another user (BOX_UID) with no capabilities and no way to gain any (setpriv --no-new-privs)
//   - its own process list: it can't see or signal the gate, and nothing it starts outlives the command
//   - its own network with only 127.0.0.1: no internet, no agent proxy, no other local service
//   - a copy-on-write view of the pull request's folder: it may add files, but every file that was there is read-only
//     (one test can't empty another), and nothing reaches the real folder, so each step starts from the checked files
//   - empty /tmp, /home, /root, /mnt, /run...: the judging snapshot, main's checkout, keys and logins are not there
// Linux as root only (the cloud container). Anywhere else sandboxProblem() says why and the gate refuses: there is no
// "run it without the box" fallback. Zero dependencies.
// The site and bot tests get one box PER TEST FILE (runBoxedEach): in a shared one, code loaded by any single test could
// take over the test runner and turn every other test green too.
// What a box can't do: a test that loads the pull request's code runs it in its own process, so code written to cheat
// could still fake the result of the test files that load it. A PASS is about honest mistakes and hidden changes; Carl
// and the reviewer still read the code.
import { chmodSync, closeSync, existsSync, lstatSync, mkdirSync, mkdtempSync, openSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { spawn, spawnSync } from 'node:child_process';
import { connect, createServer } from 'node:net';
import { availableParallelism, tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

export const BOX_UID = 61234; // no such account: owns nothing outside the pull request's folder
const HIDE = ['/tmp', '/var/tmp', '/dev/shm', '/home', '/root', '/mnt', '/media', '/srv', '/run', '/old_root'];
const SELF = fileURLToPath(import.meta.url);
const q = (s) => `'${String(s).replace(/'/g, `'\\''`)}'`;
const under = (p, d) => p === d || p.startsWith(`${d}/`);

/** The shell script (run as root inside new namespaces) that builds the box and then drops to BOX_UID. */
function boxScript({ tree, cwd, cmd, args, env, upper, ports, sockDir, bind, stubs }) {
  const tmp = realpathSync(tmpdir());
  const hide = [...new Set([...HIDE, tmp])].filter((d) => existsSync(d) && realpathSync(d) === d);
  const l = ['set -eu', 'umask 022',
    // the box's own work area; every path needed from outside is bound here before the folders are hidden
    'S=/var/lib/afp-box; mkdir -p $S; mount -t tmpfs -o mode=0700 none $S; mkdir $S/low $S/up $S/sock $S/bind',
    `mount --bind ${q(tree)} $S/low`,
    upper ? `mount --bind ${q(upper)} $S/up` : ':', 'mkdir -p $S/up/u $S/up/w',
    `chown --reference=${q(tree)} $S/up/u; chmod --reference=${q(tree)} $S/up/u`,
    sockDir ? `mount --bind ${q(sockDir)} $S/sock` : ':'];
  bind.forEach((f, i) => l.push(`touch $S/bind/${i}; mount --bind ${q(f)} $S/bind/${i}`));
  l.push(`cp ${q(SELF)} $S/self.mjs`);
  for (const d of hide) l.push(`mount -t tmpfs -o mode=${['/tmp', '/var/tmp', '/dev/shm', tmp].includes(d) ? '1777' : '0755'} none ${q(d)}`);
  l.push(`mkdir -p ${q(tree)}`, `mount -t overlay overlay -o lowerdir=$S/low,upperdir=$S/up/u,workdir=$S/up/w ${q(tree)}`);
  bind.forEach((f, i) => l.push(`mkdir -p ${q(dirname(f))}; [ -e ${q(f)} ] || touch ${q(f)}; mount --bind $S/bind/${i} ${q(f)}`));
  l.push(`install -d -m 0700 -o ${BOX_UID} -g ${BOX_UID} /tmp/home`, 'mkdir /tmp/stub-bin');
  for (const s of stubs) l.push(`printf '#!/bin/sh\\nexit 0\\n' > /tmp/stub-bin/${s}; chmod 0755 /tmp/stub-bin/${s}`);
  l.push('(ip link set lo up || ifconfig lo up || python3 -I -c \'import socket,fcntl,struct; s=socket.socket(); fcntl.ioctl(s,0x8914,struct.pack("16sH14x",b"lo",0x49))\') 2>/dev/null');
  for (const p of ports) l.push(`${q(process.execPath)} $S/self.mjs --relay tcp:${Number(p)} unix:$S/sock/${Number(p)}.sock &`);
  if (ports.length) l.push(`${q(process.execPath)} $S/self.mjs --wait ${ports.map(Number).join(' ')}`);
  l.push(`cd ${q(cwd)}`,
    // a session of its own: no terminal, so nothing it prints can get past the gate
    `setsid setpriv --reuid ${BOX_UID} --regid ${BOX_UID} --clear-groups --no-new-privs --bounding-set=-all --inh-caps=-all env -i ${Object.entries(env).map(([k, v]) => q(`${k}=${v}`)).join(' ')} ${[cmd, ...args].map(q).join(' ')} &`,
    'C=$!; set +e; wait $C; exit $?'); // this shell stays process 1; when it exits the kernel ends everything in the box
  return l.join('\n');
}

const NETWORK_ENV = /proxy$|^NODE_EXTRA_CA_CERTS$|^SSL_CERT|^CURL_CA|^GIT_SSL|^DOCKER_|^XDG_|^npm_config_(https?_|no_?)?proxy|^AFP_GATE_|^AFP_CHAIN_OK$/i;
/** The environment inside the box: no proxy, no Docker, its own home and temp folder. */
export function boxEnv(env, stubs = []) {
  const out = {};
  for (const [k, v] of Object.entries(env)) if (/^[A-Za-z_][A-Za-z0-9_]*$/.test(k) && !NETWORK_ENV.test(k)) out[k] = v;
  return { ...out, PATH: `${stubs.length ? '/tmp/stub-bin:' : ''}${env.PATH || '/usr/bin:/bin'}`, HOME: '/tmp/home', TMPDIR: '/tmp', TMP: '/tmp', TEMP: '/tmp',
    USER: 'afp-box', LOGNAME: 'afp-box', npm_config_cache: '/tmp/home/.npm', npm_config_offline: 'true', npm_config_audit: 'false',
    GIT_CONFIG_COUNT: '1', GIT_CONFIG_KEY_0: 'safe.directory', GIT_CONFIG_VALUE_0: '*' }; // the files are root's
}

/**
 * Runs cmd inside the box. tree: the pull request's folder (absolute; it becomes root's, folders open for new files
 * only). own: true makes every file the box's instead (a build that rewrites its own work folder). cwd: inside tree.
 * put: { 'relative/path': text } written into the view first (never into the real folder). take: relative files read
 * back from the view afterwards. bind: single files outside tree the command needs (read as they are). ports + sockDir:
 * relay these 127.0.0.1 ports to startRelay()'s sockets. stubs: command names that do nothing.
 * Returns { ok, out, taken } (taken: Buffers, or null).
 */
export function runBoxed(cmd, args, opt) {
  const p = prepareTree(opt); if (p) return p;
  const b = openBox(cmd, args, opt);
  try { return b.result(spawnSync(b.cmd, b.args, { ...b.opt, encoding: 'utf8', maxBuffer: 64 << 20 })); } finally { b.close(); }
}
/**
 * Runs cmd once per entry of `each` (added as the last argument), every one in a box of its own, a few at a time.
 * Returns [{ ok, out }] in the same order. `out` keeps its last 100,000 characters.
 */
export function runBoxedEach(cmd, args, { each, ...opt }) {
  const p = prepareTree(opt); if (p) return each.map(() => p);
  const r = spawnSync(process.execPath, [SELF, '--each'], { input: JSON.stringify({ cmd, args, each, opt }), encoding: 'utf8', maxBuffer: 256 << 20 });
  try { const l = JSON.parse(r.stdout); if (l.length === each.length) return l; } catch { /* below */ }
  return each.map(() => ({ ok: false, out: `the closed boxes did not finish: ${String(r.stderr || r.error).slice(-300)}` }));
}
const spawnBoxed = (cmd, args, opt) => new Promise((done) => {
  const b = openBox(cmd, args, opt); let out = '';
  const c = spawn(b.cmd, b.args, b.opt);
  for (const s of [c.stdout, c.stderr]) { s.setEncoding('utf8'); s.on('data', (d) => { out = (out + d).slice(-100000); }); }
  const end = (status, error) => { b.close(); done({ ok: status === 0, out: out + (error ? error.message : '') }); };
  c.once('error', (e) => end(1, e)); c.once('close', (code) => end(code));
});
/** Checks the options and sets the rights of the pull request's folder, once before its boxes open. A failed result, or null. */
function prepareTree({ tree, cwd = tree, own = false }) {
  const why = sandboxProblem();
  if (why) return { ok: false, out: why, taken: {} };
  tree = realpathSync(resolve(tree));
  if (!under(resolve(cwd), tree)) return { ok: false, out: `${cwd} is outside the pull request's folder`, taken: {} };
  // root's files can't be changed, and in a sticky folder (1777) not renamed or deleted either; new files can be added
  const who = own ? `${BOX_UID}:${BOX_UID}` : '0:0';
  const set = spawnSync('bash', ['-c', `set -e; chown -R -h -P ${who} "$1"; find "$1" -type d -exec chmod ${own ? '0755' : '1777'} {} +; find "$1" -type f -perm /022 -exec chmod go-w {} +`, 'box', tree], { encoding: 'utf8' });
  return set.status === 0 ? null : { ok: false, out: `could not set the folder's rights: ${set.stderr}`, taken: {} };
}
/** One box, ready to start: { cmd, args, opt } for spawn, result(r) for what it left, close() when it is done. */
function openBox(cmd, args, { tree, cwd = tree, env = {}, put = {}, take = [], bind = [], ports = [], sockDir = null, stubs = [], timeout = 40 * 60e3 }) {
  tree = realpathSync(resolve(tree)); cwd = resolve(cwd);
  const hold = mkdtempSync(join(tmpdir(), 'afp-box-')); // 0700, root
  const upper = join(hold, 'up');
  const close = () => rmSync(hold, { recursive: true, force: true });
  try {
    mkdirSync(join(upper, 'u'), { recursive: true });
    for (const [rel, text] of Object.entries(put)) { mkdirSync(dirname(join(upper, 'u', rel)), { recursive: true }); writeFileSync(join(upper, 'u', rel), text); }
    if (Object.keys(put).length) spawnSync('bash', ['-c', `chown -R ${BOX_UID}:${BOX_UID} "$1"; find "$1" -mindepth 1 -type d -exec chown 0:0 {} + -exec chmod 1777 {} +`, 'box', join(upper, 'u')]);
    const script = boxScript({ tree, cwd, cmd, args, env: boxEnv(env, stubs), upper, ports, sockDir, bind: bind.map((f) => realpathSync(f)), stubs });
    return {
      cmd: 'unshare', args: ['--mount', '--net', '--pid', '--ipc', '--uts', '--fork', '--kill-child', '--mount-proc', '--propagation', 'private', 'bash', '-c', script],
      opt: { stdio: ['ignore', 'pipe', 'pipe'], timeout, killSignal: 'SIGKILL', env: { PATH: process.env.PATH || '/usr/sbin:/usr/bin:/sbin:/bin' } },
      result: (r) => ({ ok: r.status === 0, out: `${r.stdout || ''}${r.stderr || ''}${r.error ? r.error.message : ''}`, taken: Object.fromEntries(take.map((rel) => [rel, readPlain(join(upper, 'u'), rel)])) }),
      close,
    };
  } catch (e) { close(); throw e; }
}
/** A small regular file the box left, with no link anywhere on its path (the box could have planted one), or null. */
function readPlain(root, rel) {
  let p = root;
  const parts = rel.split('/');
  for (const [i, seg] of parts.entries()) {
    p = join(p, seg);
    let s; try { s = lstatSync(p); } catch { return null; }
    if (i < parts.length - 1 ? !s.isDirectory() : !s.isFile() || s.size > 4 << 20) return null;
  }
  return readFileSync(p);
}

let cached;
/** Why pull-request code can't be boxed on this machine, or null. */
export function sandboxProblem() {
  if (cached !== undefined) return cached;
  if (process.platform !== 'linux') return (cached = 'pull-request code runs only in a closed box, which needs Linux (the cloud container)');
  if (process.getuid() !== 0) return (cached = 'pull-request code runs only in a closed box, which needs root on the throwaway cloud machine');
  for (const c of ['unshare', 'setpriv', 'setsid', 'bash', 'mount', 'env', 'install']) if (spawnSync('sh', ['-c', `command -v ${c}`]).status !== 0) return (cached = `pull-request code runs only in a closed box, and "${c}" is missing here`);
  return (cached = null);
}

// What the probe tries from inside the box: every line must come out as listed in probeProblem.
const PROBE = `
const fs = require('fs'), net = require('net'), [gatePid, secret] = process.argv.slice(1);
const r = { uid: process.getuid(), gid: process.getgid(), groups: process.getgroups() };
try { process.kill(Number(gatePid), 0); r.gate = 'visible'; } catch (e) { r.gate = e.code; }
try { process.kill(1, 'SIGUSR1'); r.init = 'signalled'; } catch (e) { r.init = e.code; }
try { fs.readFileSync(secret); r.secret = 'read'; } catch (e) { r.secret = e.code; }
r.caps = /CapBnd:\\s*(\\S+)/.exec(fs.readFileSync('/proc/self/status', 'utf8'))[1];
r.nnp = /NoNewPrivs:\\s*(\\S+)/.exec(fs.readFileSync('/proc/self/status', 'utf8'))[1];
r.nets = fs.readFileSync('/proc/net/dev', 'utf8').split('\\n').slice(2).map((l) => l.split(':')[0].trim()).filter((n) => n && !/^(sit|tunl|gre|gretap|erspan|ip_vti|ip6_vti|ip6tnl|ip6gre|teql)\\d+$/.test(n));
r.proxy = Object.keys(process.env).filter((k) => /proxy|token|secret/i.test(k));
r.wrote = []; for (const [n, f] of [['write', () => fs.writeFileSync('real.txt', 'changed')], ['delete', () => fs.unlinkSync('real.txt')], ['rename', () => fs.renameSync('real.txt', 'moved.txt')], ['chmod', () => fs.chmodSync('real.txt', 0o777)]]) { try { f(); r.wrote.push(n); } catch { /* as it should be */ } }
try { fs.writeFileSync('new.txt', 'x'); r.added = true; } catch (e) { r.added = e.code; }
require('child_process').spawn('sleep', ['300'], { detached: true, stdio: 'ignore' }).unref();
const s = net.createServer((c) => c.end()).listen(0, '127.0.0.1', () => net.connect(s.address().port, '127.0.0.1').on('connect', () => { r.loopback = true; console.log('PROBE ' + JSON.stringify(r)); process.exit(0); }).on('error', (e) => { r.loopback = e.code; console.log('PROBE ' + JSON.stringify(r)); process.exit(0); }));
`;
/** Proves the box on this machine before any pull-request code runs: a problem, or null. Fails closed. */
export function probeProblem() {
  const why = sandboxProblem(); if (why) return why;
  const t = mkdtempSync(join(tmpdir(), 'afp-probe-'));
  try {
    const tree = join(t, 'pr'); mkdirSync(tree); writeFileSync(join(tree, 'real.txt'), 'real');
    const secret = join(t, 'secret.txt'); writeFileSync(secret, 's'); chmodSync(secret, 0o644); chmodSync(t, 0o755);
    const r = runBoxed(process.execPath, ['-e', PROBE, String(process.pid), secret], { tree, env: { PATH: process.env.PATH || '', HTTPS_PROXY: 'http://x' }, timeout: 60e3 });
    const m = /^PROBE (\{.*\})$/m.exec(r.out); if (!m) return `the closed box does not start here: ${r.out.trim().slice(-300)}`;
    const p = JSON.parse(m[1]);
    const bad = [];
    if (p.uid !== BOX_UID || p.gid !== BOX_UID || p.groups.some((g) => g !== BOX_UID)) bad.push('it runs as another user than planned');
    if (/[1-9a-f]/.test(p.caps) || p.nnp !== '1') bad.push('it could gain root rights');
    if (p.gate !== 'ESRCH') bad.push('it can see the gate process');
    if (p.init !== 'EPERM') bad.push('it can signal the box\'s first process');
    if (p.secret !== 'ENOENT') bad.push('it can see files outside the pull request');
    if (p.nets.join() !== 'lo') bad.push(`it has a network (${p.nets.join()})`);
    if (p.loopback !== true) bad.push(`127.0.0.1 does not work inside (${p.loopback})`);
    if (p.proxy.length) bad.push('a proxy or token setting reached it');
    if (p.wrote.length) bad.push(`it can change a checked file (${p.wrote.join()})`);
    if (p.added !== true) bad.push(`it can't add a file (${p.added})`);
    if (readFileSync(join(tree, 'real.txt'), 'utf8') !== 'real' || existsSync(join(tree, 'new.txt'))) bad.push('it can change the real folder');
    return bad.length ? `the closed box leaks: ${bad.join('; ')}` : null;
  } finally { rmSync(t, { recursive: true, force: true }); }
}

/** Relays the box's 127.0.0.1:<port> to this machine's (the local test chain only). Returns { sockDir, stop }. */
export function startRelay(ports) {
  const sockDir = mkdtempSync(join(tmpdir(), 'afp-relay-')); // 0700, root: the box's user can't open it, its root-side relay can
  const log = openSync(join(sockDir, 'log'), 'w');
  const kids = ports.map((p) => spawn(process.execPath, [SELF, '--relay', `unix:${join(sockDir, `${p}.sock`)}`, `tcp:${p}`], { stdio: ['ignore', log, log], env: { PATH: process.env.PATH || '' } }));
  closeSync(log);
  return { sockDir, stop: () => { for (const k of kids) k.kill('SIGKILL'); rmSync(sockDir, { recursive: true, force: true }); } };
}
const addr = (a) => { const [kind, v] = [a.slice(0, a.indexOf(':')), a.slice(a.indexOf(':') + 1)]; return kind === 'unix' ? { path: v } : { host: '127.0.0.1', port: Number(v) }; };
if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const [mode, ...a] = process.argv.slice(2);
  if (mode === '--relay') {
    createServer((c) => { const o = connect(addr(a[1])); c.pipe(o).pipe(c); for (const s of [c, o]) s.on('error', () => { c.destroy(); o.destroy(); }); }).listen(addr(a[0]));
  } else if (mode === '--each') {
    const { cmd, args, each, opt } = JSON.parse(readFileSync(0, 'utf8'));
    const out = []; let next = 0;
    const work = async () => { while (next < each.length) { const i = next++; out[i] = await spawnBoxed(cmd, [...args, each[i]], opt); } };
    await Promise.all(Array.from({ length: Math.max(2, availableParallelism()) }, work));
    writeFileSync(1, JSON.stringify(out));
  } else if (mode === '--wait') {
    const until = Date.now() + 15e3;
    const go = (ports) => { if (!ports.length) process.exit(0); if (Date.now() > until) { console.error('the relay did not start'); process.exit(1); }
      const s = connect({ host: '127.0.0.1', port: Number(ports[0]) }); s.on('connect', () => { s.destroy(); go(ports.slice(1)); }); s.on('error', () => setTimeout(() => go(ports), 50)); };
    go(a);
  }
}
