// Adopted from the 20 Dec 2026 Audit Bot run (RUN 6, main cde27ff) together with its fix (AB-203, scripts/pr-check.mjs). "Expected today" below
// is what the audited code did; with the fix every test here passes.
// Audit Bot red-team rt6-insider (A-Few-Pools RUN 6, main cde27ff). Project "." (runner copies it to
// <repo>/audit-bot-tests/; it only IMPORTS scripts/pr-check.mjs, whose main() runs only when it is the entry script).
// Lead RT6-INS-04 (merged malicious PR / AI agent; fix check of AB-137 "every security regression test is a guard test"):
// GUARD_RE (scripts/pr-check.mjs:262) and guardTests() (:263) only look in tests/site and tests/eth. So
//   (a) the bot's own security regression tests (bot/test/ab131-vhp-pin, ab133-primary-reads, upgrade-watch-ab067,
//       remote-pause-worker) and bot/audit-bot-tests/* can be weakened in the same PR that weakens bot/src (VHP router
//       pin, primary-node reads, fee-redirect alert regex in chain.js:453): guardsChanged() never sees them, only a
//       deleted file is caught (droppedTests);
//   (b) the trust roots of the site are not pinned by any guard test: tests/site/code-pin.test.js (the PINS list and the
//       "same as POOL_WASM_SHA256" rule), tests/site/votes-address.test.js, and nothing at all pins POOLS_CONFIG.contract
//       or POOLS_CONFIG.owner. A PR adding an attacker hash to js/code-pin.js PINS + js/pools.js POOL_WASM_SHA256, or
//       repointing POOLS_CONFIG.contract/votes, edits those tests along and the gate prints PASS with no note.
// (Blocked, for contrast: the Koinos fee wallet 17sSArs9 is pinned by guarded p2p-swaps.test.js:42, the EVM fee wallet
//  and crossChain.mainnet=false by guarded escrow-evm.test.js:162-166.)
// Asserts the SAFE behaviour: those files are guard tests (or the gate otherwise refuses changes to them without
// --allow). Expected today: FAILS.
import test from 'node:test';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

const ROOT = fileURLToPath(new URL('../..', import.meta.url));
const gate = await import(new URL('../../scripts/pr-check.mjs', import.meta.url).href);
const guards = gate.guardTests(ROOT);

test('setup: the guard list is read from the repo', () => {
  assert.ok(guards.includes('tests/site/p2p-swaps.test.js'), 'p2p-swaps (Koinos fee wallet pin) is a guard test');
  assert.ok(guards.includes('tests/site/escrow-evm.test.js'), 'escrow-evm (EVM fee wallet pin) is a guard test');
});

test('the bot\'s audit regression tests are guard tests', () => {
  const botTests = ['bot/test/ab131-vhp-pin.test.js', 'bot/test/ab133-primary-reads.test.js', 'bot/test/upgrade-watch-ab067.test.js', 'bot/test/remote-pause-worker.test.js']
    .filter((f) => existsSync(join(ROOT, f)));
  assert.ok(botTests.length > 0, 'setup: the bot audit tests exist');
  const missing = botTests.filter((f) => !guards.includes(f));
  assert.deepEqual(missing, [], `RT6-INS-04a: these bot security tests can be edited in the same PR that weakens the bot, and the gate still passes: ${missing.join(', ')}`);
});

test('the code pin test and the contract address pins are guard tests', () => {
  const want = ['tests/site/code-pin.test.js', 'tests/site/votes-address.test.js'].filter((f) => existsSync(join(ROOT, f)));
  const missing = want.filter((f) => !guards.includes(f));
  assert.deepEqual(missing, [], `RT6-INS-04b: a PR can change js/code-pin.js PINS or a contract address together with these tests: ${missing.join(', ')}`);
});

test('some guard test pins the pool address and the owner in js/pools-config.js', () => {
  const text = guards.filter((f) => /\.m?js$/.test(f) && existsSync(join(ROOT, f))).map((f) => readFileSync(join(ROOT, f), 'utf8')).join('\n');
  assert.match(text, /17JXKTCKbhAemkUnU7414frEXBj2X6DebR/, 'RT6-INS-04b: no guard test pins POOLS_CONFIG.contract: a PR can repoint every deposit at another pool');
  assert.match(text, /contract:/, 'RT6-INS-04b: the pin must read pools-config\'s contract field');
});
