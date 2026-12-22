// Adopted from the 20 Dec 2026 Audit Bot run (RUN 6, main cde27ff) together with its fix (AB-209, scripts/pr-check.mjs). "Expected today" below
// is what the audited code did; with the fix every test here passes.
// afp6-infra (RUN 6, 2026-12-20). Project '.'. Fix check AB-118 / AB-139 (PR 355), lead AFP6-INFRA-07.
// throwawayProblem (scripts/pr-check.mjs:505-512) refuses win32, WSL and a missing AFP_GATE_THROWAWAY=1 (good: the env
// is read before any PR code runs, so PR code can't spoof it in the same run). Its key-file fence is weaker than the docs
// suggest: macOS passes; keyFiles (:490-502) skips every dot folder (.ssh, .wrangler, .config, .aws) and stops at depth 3
// from home (~/Documents/A-Few-Pools/bot/bot.key is depth 4); the name list misses id_ed25519, *.pem and wrangler's
// default.toml. cleanEnv (:83) passes every AFP_* name the denylist misses (AFP_OWNER_PRIV, AFP_SIGNER_SK).
// Every call here passes stub platform/env/roots/wsl: nothing is detected on the real machine, AFP_GATE_THROWAWAY is set
// only inside the stub env objects, and main() is never called. No network, no git, no npm.
// Expected today: K1, K2, K3, K4, K5 FAIL; K0 control passes.
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';

const work = mkdtempSync(join(tmpdir(), 'afp6-throw-'));
const FAKE = join(work, 'npm-cli.js');
writeFileSync(FAKE, "process.stdout.write('{}'); process.exit(0);\n");
process.env.npm_execpath = FAKE;
const gate = await import(new URL('../../scripts/pr-check.mjs', import.meta.url).href);
test.after(() => rmSync(work, { recursive: true, force: true }));

const ENV = { AFP_GATE_THROWAWAY: '1' }; // stub only
const no = () => false;
let n = 0;
const home = (rel) => { const r = join(work, `h${n++}`); mkdirSync(dirname(join(r, rel)), { recursive: true }); writeFileSync(join(r, rel), 'not a real key'); return r; };
const problem = (root, platform = 'linux') => gate.throwawayProblem({ platform, env: ENV, roots: [root], wsl: no });

test('K0 control: a bot.key two folders down is caught', () => {
  assert.match(problem(home('bot/bot.key')) || '', /Key or settings files/);
});

test('K1 a macOS machine is refused like Windows (Carl\'s keys could be on any desktop; only the Linux cloud box is throwaway)', () => {
  assert.notEqual(gate.throwawayProblem({ platform: 'darwin', env: ENV, roots: [], wsl: no }), null);
});

test('K2 a wrangler login (deploy rights for the alerts Worker) in a dot folder is caught', () => {
  assert.notEqual(problem(home('.wrangler/config/default.toml')), null);
  assert.notEqual(problem(home('.config/.wrangler/config/default.toml')), null);
});

test('K3 an SSH key or a PEM key is caught', () => {
  assert.notEqual(problem(home('.ssh/id_ed25519')), null);
  assert.notEqual(problem(home('keys/owner.pem')), null);
});

test('K4 a bot.key four folders below home (a repo clone in Documents) is caught', () => {
  assert.notEqual(problem(home('Documents/A-Few-Pools/bot/bot.key')), null);
});

test('K5 AFP_ names that hold a key do not reach pull-request code', () => {
  const env = gate.cleanEnv({ PATH: '/bin', AFP_STUB_LOG: '/l', AFP_OWNER_PRIV: 'x', AFP_SIGNER_SK: 'x' });
  assert.deepEqual(Object.keys(env).sort(), ['AFP_STUB_LOG', 'PATH']);
});
