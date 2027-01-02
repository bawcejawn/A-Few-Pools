// Verified bot update (AB-007, AB-022). Installs ONE specific commit of the repo, only if the downloaded zip's
// SHA-256 matches the value you paste in AND GitHub confirms the commit is on the main branch (merged code only:
// a commit from a fork or an unmerged pull request is refused, even though GitHub serves it under this repo's name).
// Never touches bot.key, config.json, any *.key file, data or backups.
// The code was on GitLab from 2026-12-11 and came back to GitHub on 2026-12-12 (Carl). A version installed from GitLab
// after its first merge there has a commit id outside GitHub main's history (those merges were re-written for GitHub):
// the first update after the move needs --downgrade once, and the floor check below still applies.
// It contacts GitHub ONLY when Carl runs update-bot.bat by hand: the bot never runs this file, and nothing polls.
//
//   update-bot.bat <40-character commit id> <64-character sha256> [--downgrade]
//   update-bot.bat --rollback      puts back the version that was installed before the last update (AB-103)
//
// AB-103: before it copies anything, the files it will overwrite or remove are saved in data\previous-install (with
// the old installed.json). If copying or `npm ci` fails, they are put back at once. If the new version won't start,
// `update-bot.bat --rollback` puts the previous version back (no download needed).
//
// What it copies: the bot folder, plus the three files outside it that the bot loads (js/abi.js,
// js/loopcore.js, contracts/pool/build/pool-abi.json). Then `npm ci --ignore-scripts` (exact versions from the
// lockfile, no install scripts). Stop the bot first.
const fs = require('fs');
const path = require('path');
const os = require('os');
const crypto = require('crypto');
const https = require('https');
const { execFileSync } = require('child_process');
const { takeLock, beforeBoot } = require('./lock');

const REPO = 'bawcejawn/A-Few-Pools';
const API = `https://api.github.com/repos/${REPO}`;
const OUTSIDE = ['js/abi.js', 'js/loopcore.js', 'contracts/pool/build/pool-abi.json'];
// never copied from the download, never overwritten, never deleted
const KEEP = /(^|[\\/])(bot\.key|config\.json|[^\\/]*\.key|STOP|bot\.lock)$|(^|[\\/])(data|backups|node_modules)([\\/]|$)/i;
// AB-135: one rule for every path the updater installs, removes, saves or puts back. Windows can read a name with
// "~" (an 8.3 short name such as CONFIG~1.JSO), a trailing dot or space, or a ":" stream as ANOTHER file (config.json,
// a key): such names are never touched, and a release that carries one is refused.
// AB-208: the same for Windows device names (con, nul, com1..., with any ending): Windows opens the device, not a file.
const DEVICE = /(^|\/)(con|prn|aux|nul|conin\$|conout\$|(com|lpt)[0-9\u00b9\u00b2\u00b3])\s*(\.[^/]*)?(\/|$)/i;
const safeRel = r => typeof r === 'string' && r.length > 0 && !r.includes('..') && !path.isAbsolute(r) && !r.includes('\\') && !/[:~]|[.\s]$|[.\s]\//.test(r) && !DEVICE.test(r);
// AB-208: names Windows would RUN in place of the real program when a command starts in the bot folder ("node", "npm",
// "powershell" ...), and any file straight in the bot folder that Windows can run by its bare name (only our own .bat
// files belong there). A .npmrc anywhere would change what npm installs. A release that carries one is refused.
const planted = r => /^bot\/(npm|npx|node|corepack|powershell|pwsh|cmd|reg|schtasks|timeout)(\.[^/]*)?$/i.test(r)
  || /^bot\/[^/]*\.(com|exe|cmd|vbs|vbe|js|jse|wsf|wsh|msc|ps1|psm1|scr|pif|lnk|dll|hta|cpl)$/i.test(r) || /(^|\/)\.npmrc$/i.test(r);

const isCommit = s => /^[0-9a-f]{40}$/.test(String(s || ''));
const isSha256 = s => /^[0-9a-fA-F]{64}$/.test(String(s || ''));
const sha256 = buf => crypto.createHash('sha256').update(buf).digest('hex');

// refuse unless the bytes are exactly the ones the owner approved
function verify(buf, expected) {
  if (!isSha256(expected)) throw new Error('the SHA-256 must be 64 hexadecimal characters');
  const got = sha256(buf);
  if (got !== expected.toLowerCase()) throw new Error(`REFUSED: the download's SHA-256 is ${got}, not the ${expected.toLowerCase()} you approved. Nothing was installed.`);
  return got;
}

function download(url, redirects = 5, headers = {}) {
  return new Promise((resolve, reject) => {
    https.get(url, { headers: { 'user-agent': 'a-few-pools-updater', ...headers } }, res => {
      if ([301, 302, 303, 307, 308].includes(res.statusCode) && res.headers.location && redirects > 0) {
        res.resume();
        const next = new URL(res.headers.location, url);
        if (next.protocol !== 'https:' || !['codeload.github.com', 'api.github.com'].includes(next.hostname)) return reject(new Error('refused redirect to ' + next.hostname));
        return resolve(download(next.href, redirects - 1, headers));
      }
      if (res.statusCode !== 200) { res.resume(); const e = new Error('download failed: HTTP ' + res.statusCode); e.status = res.statusCode; return reject(e); }
      const parts = []; res.on('data', c => parts.push(c)); res.on('end', () => resolve(Buffer.concat(parts))); res.on('error', reject);
    }).on('error', reject);
  });
}

// How <head> relates to <base> in the repo's history, GitHub's compare words: "identical" (same commit), "ahead"
// (head is newer: base is in its history), "behind" (head is older), "diverged" (neither), "not found" (GitHub does
// not know one of them). base may be 'main' (the branch, never a tag or another ref). Only full 40-character ids.
const STATUSES = ['identical', 'ahead', 'behind', 'diverged'];
async function compare(base, head, get = download) {
  if (!isCommit(head) || (base !== 'main' && !isCommit(base))) throw new Error('only full commit ids are compared');
  let j;
  try { j = JSON.parse((await get(`${API}/compare/${base === 'main' ? 'refs/heads/main' : base}...${head}`, 5, { accept: 'application/vnd.github+json' })).toString('utf8')); }
  catch (e) { if (e && e.status === 404) return 'not found'; throw e; }
  if (!j || !STATUSES.includes(j.status)) throw new Error('GitHub gave no compare status');
  return j.status;
}

// AB-022: compared with main, the commit must be "identical" (the tip of main) or "behind" (an older commit of
// main). Anything else ("diverged", "ahead", not found) is not merged code and is refused.
async function onMain(commit, get = download) {
  if (!isCommit(commit)) throw new Error('not a full commit id');
  let st;
  try { st = await compare('main', commit, get); }
  catch (e) { throw new Error(`could not ask GitHub whether commit ${commit} is on main (${e.message}). Nothing was installed. Try again in a few minutes.`); }
  if (st === 'identical' || st === 'behind') return st;
  throw new Error(`REFUSED: commit ${commit} is not on the main branch (GitHub says "${st}"). Only merged code is installed. Nothing was installed.`);
}

// AB-022 follow-up: never install code OLDER than what is installed now (an old commit could bring back an
// updater without the main check, or bugs already fixed). installed...<new> must be "identical" or "ahead".
// No record of what is installed (first update) = nothing to compare. --downgrade skips it on purpose.
async function notOlder(installed, commit, get = download) {
  if (!isCommit(installed) || installed === commit) return 'first';
  let st;
  try { st = await compare(installed, commit, get); }
  catch (e) { throw new Error(`could not ask GitHub whether commit ${commit} is newer than the installed ${installed} (${e.message}). Nothing was installed. Try again in a few minutes.`); }
  if (st === 'ahead' || st === 'identical') return st;
  if (st === 'not found' || st === 'diverged') throw new Error(`REFUSED: the installed ${installed} is not in the history of ${commit} on GitHub (GitHub says "${st}"; a version installed from GitLab has a different history). Only for the first update after the move back to GitHub (12-12), and only if ${commit} is the version you mean to install, add --downgrade at the end; the oldest-allowed check still runs. Nothing was installed.`);
  throw new Error(`REFUSED: commit ${commit} is older than the installed ${installed} (GitHub says "${st}"). Going back to older code is refused unless you add --downgrade at the end. Nothing was installed.`);
}

// AB-079: the oldest version this updater will ever install, even with --downgrade or with no installed.json
// (an older updater has fewer checks, and it would run the next update). Move it forward only in a reviewed PR.
const FLOOR_COMMIT = 'c89c4d13c08ab082c2d798865eb8ad6b90646860';

// AB-079: which versions may be installed. Newer than (or the same as) the installed one, or with --downgrade any
// version; and never older than FLOOR_COMMIT, whatever the flags or records say. Throws to refuse; returns the
// lines to print.
async function checkVersion(installed, commit, downgrade, get = download) {
  const say = [];
  if (!isCommit(installed)) say.push('No record of the installed version (data/installed.json missing or unreadable), so checking it is not older than the oldest version this updater allows.');
  if (downgrade) say.push('--downgrade given: not checking that this is newer than what is installed.');
  else if (isCommit(installed) && await notOlder(installed, commit, get) === 'ahead') say.push('GitHub confirms it is newer than the installed version.');
  if (commit !== FLOOR_COMMIT) {
    let st;
    try { st = await compare(FLOOR_COMMIT, commit, get); }
    catch (e) { throw new Error(`could not ask GitHub whether commit ${commit} is newer than the oldest allowed version (${e.message}). Nothing was installed. Try again in a few minutes.`); }
    if (!(st === 'ahead' || st === 'identical')) throw new Error(`REFUSED: commit ${commit} is older than ${FLOOR_COMMIT}, the oldest version this updater installs (GitHub says "${st}"). --downgrade can't go below it. Nothing was installed.`);
  }
  return say;
}

// AB-079: files the new release no longer has. Code files under bot/src (.js .cjs .mjs .json .wasm) plus every
// file the previous update installed (data/installed.json "files"), minus what the new release installs, never
// anything KEEP protects and never a path outside the bot folder or the three outside files.
const CODE = /\.(js|cjs|mjs|json|wasm)$/i;
function staleFiles(installRoot, files, prevFiles = []) {
  const now = new Set(files.map(([r]) => r.toLowerCase())), out = new Set(); // Windows names ignore case
  // names a Windows path could read differently (trailing dot or space, a colon) are never removed
  const ok = r => safeRel(r) && (r.startsWith('bot/') || OUTSIDE.includes(r)) && !KEEP.test(r) && !now.has(r.toLowerCase());
  const walk = rel => {
    let list; try { list = fs.readdirSync(path.join(installRoot, ...rel.split('/')), { withFileTypes: true }); } catch (e) { return; }
    // in src only code files are removed, so a key file kept there under another name (keyFile setting) stays
    for (const e of list) { const r = rel + '/' + e.name; if (e.isDirectory()) walk(r); else if (e.isFile() && CODE.test(e.name) && ok(r)) out.add(r); }
  };
  walk('bot/src');
  for (const r of Array.isArray(prevFiles) ? prevFiles : []) if (ok(r) && (!r.startsWith('bot/src/') || CODE.test(r)) && fs.existsSync(path.join(installRoot, ...r.split('/')))) out.add(r);
  return [...out].sort();
}

// every file to install: [relative path in the repo, absolute destination]
function plan(srcRoot, installRoot) {
  const out = [];
  const walk = rel => {
    for (const e of fs.readdirSync(path.join(srcRoot, rel), { withFileTypes: true })) {
      const r = path.posix.join(rel, e.name);
      if (KEEP.test(r)) continue;
      if (!safeRel(r)) throw new Error(`the download has a file name Windows could read as another file (${r}); nothing was installed`);
      if (planted(r)) throw new Error(`the download has a file Windows or npm could use in place of the real program (${r}); nothing was installed`);
      if (e.isDirectory()) walk(r); else if (e.isFile()) out.push([r, path.join(installRoot, ...r.split('/'))]);
    }
  };
  walk('bot');
  for (const r of OUTSIDE) if (fs.existsSync(path.join(srcRoot, r))) out.push([r, path.join(installRoot, ...r.split('/'))]);
  return out;
}

// AB-208: programs are started by full path, never by a bare name Windows would look up in the bot folder first.
// npm on Windows: this same node.exe runs npm's own npm-cli.js from beside it (no cmd.exe, no npm.cmd, no shell option).
const w32 = path.win32;
const npmCli = (exec = process.execPath) => w32.join(w32.dirname(exec), 'node_modules', 'npm', 'bin', 'npm-cli.js');
const powershell = () => w32.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
function npmCiCommand(platform = process.platform, exec = process.execPath) {
  const args = ['ci', '--workspaces=false', '--ignore-scripts', '--no-audit', '--no-fund'];
  return platform === 'win32' ? [exec, [npmCli(exec), ...args]] : ['npm', args];
}
// asked before anything is changed: a reason the update can't work on this PC, or ''
function missingTools(platform = process.platform, exists = fs.existsSync) {
  if (platform !== 'win32') return '';
  if (!exists(npmCli())) return `npm was not found beside Node (${npmCli()}). Install Node.js again from nodejs.org, then run this once more.`;
  if (!exists(powershell())) return `PowerShell was not found (${powershell()}).`;
  return '';
}

// AB-103: keep the files this update overwrites or removes (and which of its files did not exist yet), so a failed
// install or a failed start can go back. Only paths plan()/staleFiles() produced (bot/** and the three OUTSIDE files).
function snapshot(installRoot, botDir, rels, installedJson) {
  const dir = path.join(botDir, 'data', 'previous-install');
  fs.rmSync(dir, { recursive: true, force: true });
  const saved = [], absent = [];
  for (const r of [...new Set(rels)]) {
    if (KEEP.test(r) || !safeRel(r)) continue;
    const src = path.join(installRoot, ...r.split('/'));
    if (fs.existsSync(src) && fs.statSync(src).isFile()) {
      const dst = path.join(dir, 'files', ...r.split('/'));
      fs.mkdirSync(path.dirname(dst), { recursive: true }); fs.copyFileSync(src, dst); saved.push(r);
    } else absent.push(r);
  }
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'manifest.json'), JSON.stringify({ at: new Date().toISOString(), installed: installedJson, saved, absent }, null, 2));
  return { saved, absent };
}
// put the snapshot back: saved files over the new ones, files that did not exist before removed, installed.json back
function restoreSnapshot(installRoot, botDir) {
  const dir = path.join(botDir, 'data', 'previous-install');
  const m = JSON.parse(fs.readFileSync(path.join(dir, 'manifest.json'), 'utf8'));
  // the same Windows rules as staleFiles (no trailing dot or space anywhere, no ":" streams), and no "~" (8.3 short
  // names such as CONFIG~1.JSO): a planted manifest can never reach a key, config.json or data
  const ok = r => safeRel(r) && (r.startsWith('bot/') || OUTSIDE.includes(r)) && !KEEP.test(r);
  const missing = [];
  for (const r of m.saved || []) {
    if (!ok(r) || planted(r)) continue;
    const src = path.join(dir, 'files', ...r.split('/'));
    if (!fs.existsSync(src)) { missing.push(r); continue; } // one lost copy never stops the rest coming back
    const dst = path.join(installRoot, ...r.split('/')); fs.mkdirSync(path.dirname(dst), { recursive: true }); fs.copyFileSync(src, dst);
  }
  if (missing.length) console.log(`Could not put back ${missing.length} file(s) (their saved copy is missing): ${missing.join(', ').slice(0, 300)}`);
  for (const r of m.absent || []) { if (ok(r)) fs.rmSync(path.join(installRoot, ...r.split('/')), { force: true }); }
  const inst = path.join(botDir, 'data', 'installed.json');
  if (m.installed) fs.writeFileSync(inst, JSON.stringify(m.installed, null, 2)); else fs.rmSync(inst, { force: true });
  return m;
}

// AB-136: the updater (and --rollback) HOLDS data\bot.lock for the whole update, so a bot that start-bot.bat restarts
// can't run in the middle of a file copy or npm ci (the bot refuses to start while a live process holds the lock)
function holdLock(botDir) {
  const dir = path.join(botDir, 'data');
  fs.mkdirSync(dir, { recursive: true });
  return takeLock(path.join(dir, 'bot.lock'), { by: 'update-bot' }); // AB-208: made with "wx", see lock.js
}
function botRunning(botDir) {
  try {
    const l = JSON.parse(fs.readFileSync(path.join(botDir, 'data', 'bot.lock'), 'utf8'));
    if (l.pid && beforeBoot(l) === true) return 0; // written before the PC last started: its PID may be another program's now ('unsure' counts as running, B-03)
    if (l.pid) { try { process.kill(l.pid, 0); return l.pid; } catch (e) { return e.code === 'EPERM' ? l.pid : 0; } }
  } catch (e) {}
  return 0;
}

async function main(argv) {
  if (argv[0] === '--rollback' && argv.length === 1) return rollback();
  const [commit, expected, flag] = argv;
  if (!isCommit(commit) || !isSha256(expected) || (flag !== undefined && flag !== '--downgrade')) {
    console.log('Usage: update-bot.bat <40-character commit id> <64-character sha256> [--downgrade]\nBoth values come from the release notes in the chat. Add --downgrade only to go back to an older version on purpose. Nothing was changed.');
    process.exitCode = 1; return;
  }
  const botDir = path.join(__dirname, '..');
  const installRoot = path.join(botDir, '..');
  const pid = botRunning(botDir);
  if (pid) { console.log(`The bot is running (PID ${pid}). Stop it first (stop-bot.bat, then close its window). Nothing was changed.`); process.exitCode = 1; return; }
  const missing = missingTools();
  if (missing) { console.log(missing + ' Nothing was changed.'); process.exitCode = 1; return; }
  holdLock(botDir);

  console.log(`Downloading commit ${commit} ...`);
  const zip = await download(`https://codeload.github.com/${REPO}/zip/${commit}`);
  const got = verify(zip, expected);
  console.log(`SHA-256 matches: ${got}`);
  const where = await onMain(commit);
  console.log(`GitHub confirms the commit is on main (${where === 'identical' ? 'the newest commit' : 'an earlier commit'}).`);

  let installed = null, prevFiles = [];
  try { const j = JSON.parse(fs.readFileSync(path.join(botDir, 'data', 'installed.json'), 'utf8')); installed = j.commit; prevFiles = j.files || []; } catch (e) {}
  for (const line of await checkVersion(installed, commit, flag === '--downgrade')) console.log(line);

  let installedFiles = [], snap = false;
  let installedJson = null; try { installedJson = JSON.parse(fs.readFileSync(path.join(botDir, 'data', 'installed.json'), 'utf8')); } catch (e) {}
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'afp-update-'));
  // ranNpm: npm ci already ran for the new version, so node_modules must be put back too
  const putBack = (e, ranNpm) => {
    if (!snap) throw e;
    console.log(`The update failed (${e.message}). Putting the previous version back ...`);
    try { restoreSnapshot(installRoot, botDir); console.log('The previous version\'s files are back.'); }
    catch (e2) { console.log('Putting the files back did not finish (' + e2.message + '). Run update-bot.bat --rollback, and tell Claude what it printed.'); throw e; }
    if (ranNpm) {
      try { const [c2, a2] = npmCiCommand(); execFileSync(c2, a2, { cwd: botDir, stdio: 'inherit' }); }
      catch (e3) { console.log('Its packages could not be installed again (' + e3.message + '): when the internet works, run update-bot.bat --rollback.'); throw e; }
    }
    console.log('The previous version is back. Start the bot again with start-bot.bat.');
    throw e;
  };
  try {
    const zf = path.join(tmp, 'release.zip');
    fs.writeFileSync(zf, zip);
    const out = path.join(tmp, 'x');
    // the paths go in through environment variables, never inside the command text (a Windows user name with an
    // apostrophe can't break or change the command)
    execFileSync(powershell(), ['-NoProfile', '-NonInteractive', '-Command', 'Expand-Archive -LiteralPath $env:AFP_ZIP -DestinationPath $env:AFP_OUT -Force'], { stdio: 'inherit', env: { ...process.env, AFP_ZIP: zf, AFP_OUT: out } });
    const top = fs.readdirSync(out).map(n => path.join(out, n)).filter(p => fs.statSync(p).isDirectory());
    if (top.length !== 1) throw new Error('unexpected zip layout');
    const files = plan(top[0], installRoot);
    if (!files.some(([r]) => r === 'bot/src/bot.js')) throw new Error('the download has no bot/src/bot.js; nothing was installed');
    const gone = staleFiles(installRoot, files, prevFiles);
    const kept = snapshot(installRoot, botDir, [...files.map(([r]) => r), ...gone, 'bot/package-lock.json', 'bot/package.json'], installedJson);
    snap = true;
    console.log(`Saved the ${kept.saved.length} files this update replaces in data\\previous-install (update-bot.bat --rollback puts them back).`);
    for (const [r, dest] of files) { fs.mkdirSync(path.dirname(dest), { recursive: true }); fs.copyFileSync(path.join(top[0], ...r.split('/')), dest); }
    for (const r of gone) fs.rmSync(path.join(installRoot, ...r.split('/')), { force: true });
    installedFiles = files.map(([r]) => r);
    console.log(`Installed ${files.length} files${gone.length ? ` and removed ${gone.length} the new version no longer has (${gone.join(', ').slice(0, 300)})` : ''}. Your bot.key, config.json, data and backups were not touched.`);
  } catch (e) { putBack(e); } finally { fs.rmSync(tmp, { recursive: true, force: true }); }

  console.log('Installing the exact package versions (no install scripts) ...');
  const [cmd, args] = npmCiCommand();
  try { execFileSync(cmd, args, { cwd: botDir, stdio: 'inherit' }); } catch (e) { putBack(e, true); }
  fs.mkdirSync(path.join(botDir, 'data'), { recursive: true });
  fs.writeFileSync(path.join(botDir, 'data', 'installed.json'), JSON.stringify({ commit, sha256: got, at: new Date().toISOString(), files: installedFiles }, null, 2));
  console.log(`Done. Installed commit ${commit}. Start the bot again with start-bot.bat`);
}

// update-bot.bat --rollback: the version from before the last update, from data\previous-install (no download)
async function rollback() {
  const botDir = path.join(__dirname, '..'), installRoot = path.join(botDir, '..');
  const pid = botRunning(botDir);
  if (pid) { console.log(`The bot is running (PID ${pid}). Stop it first (stop-bot.bat, then close its window). Nothing was changed.`); process.exitCode = 1; return; }
  if (!fs.existsSync(path.join(botDir, 'data', 'previous-install', 'manifest.json'))) { console.log('There is no saved previous version (data\\previous-install). Nothing was changed.'); process.exitCode = 1; return; }
  const missing = missingTools();
  if (missing) { console.log(missing + ' Nothing was changed.'); process.exitCode = 1; return; }
  holdLock(botDir);
  const m = restoreSnapshot(installRoot, botDir);
  const [cmd, args] = npmCiCommand();
  try { execFileSync(cmd, args, { cwd: botDir, stdio: 'inherit' }); }
  catch (e) { console.log(`The files are back, but installing their packages failed (${e.message}). Check the internet connection and run update-bot.bat --rollback again.`); process.exitCode = 1; return; }
  console.log(`Done. Put back ${(m.saved || []).length} files: the version installed before the last update${m.installed && m.installed.commit ? ' (' + m.installed.commit + ')' : ''}. Start the bot again with start-bot.bat`);
}

if (require.main === module) main(process.argv.slice(2)).catch(e => { console.log('Update failed: ' + e.message); process.exitCode = 1; });
module.exports = { safeRel, planted, npmCli, powershell, missingTools, holdLock, botRunning, snapshot, restoreSnapshot, npmCiCommand, verify, plan, checkVersion, staleFiles, FLOOR_COMMIT, isCommit, isSha256, sha256, onMain, notOlder, compare, REPO, API, KEEP, OUTSIDE };
