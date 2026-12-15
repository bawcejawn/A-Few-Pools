// Pool v5 safety switches on the Owner panel (Carl 2026-12-15): pause one token, a pause-only guardian, outflow and
// price-move limits (off until turned on, 5%-90%), and "Claim all" for the owner fees. The v5 cards stay hidden until
// the contract answers get_guardian, so nothing shows against today's v4 pool.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const root = path.join(__dirname, '..', '..');
const js = fs.readFileSync(path.join(root, 'js', 'pools.js'), 'utf8');
const html = fs.readFileSync(path.join(root, 'index.html'), 'utf8');
const fnOf = name => js.slice(js.indexOf(`function ${name}(`), js.indexOf('\n  }\n', js.indexOf(`function ${name}(`)));
const abi = JSON.parse(fs.readFileSync(path.join(root, 'contracts', 'pool', 'build', 'pool-abi.json'), 'utf8'));

test('the page ABI has the v5 switch functions', () => {
  for (const m of ['set_token_paused', 'set_guardian', 'set_limits']) assert.strictEqual(abi.methods[m].read_only, false, m);
  for (const m of ['get_token_paused', 'get_guardian', 'get_limits', 'get_limit_state']) assert.strictEqual(abi.methods[m].read_only, true, m);
  assert.strictEqual(abi.methods.set_limits.argument, 'pool.limits');
});

test('the v5 cards are hidden by default and shown only once the contract answers the v5 reads', () => {
  for (const id of ['ownTokPause', 'ownGuard', 'ownLimits']) assert.match(html, new RegExp(`id="${id}" data-v5[^>]* hidden>`), id);
  const r = fnOf('renderV5');
  assert.match(r, /el\.hidden = !V5; \}\); if \(!V5\) return;/);
  assert.match(js, /const \[g, l\] = await Promise\.all\(\[pool\.functions\.get_guardian\(\), pool\.functions\.get_limits\(\)\]\);/);
});

test('pause one token: reads the chain first, reviewed before it sends, the same button resumes', () => {
  const f = fnOf('doTokenPause');
  assert.match(f, /const on = !\(\(await pool\.functions\.get_token_paused\(\{ token: T\[x\]\.id \}\)\)\.result \|\| \{\}\)\.value;/);
  assert.ok(f.indexOf('await review(') > 0 && f.indexOf('await review(') < f.indexOf("'set_token_paused'"));
  assert.match(f, /op\(pool, 'set_token_paused', \{ token: T\[x\]\.id, value: on \}\)/);
});

test('guardian: a valid address that is not the owner, reviewed; Remove sends the empty address', () => {
  const f = fnOf('doGuardian');
  assert.match(f, /isAddr\(a\)/);
  assert.match(f, /if \(a === OWNER\) throw/);
  assert.ok(f.indexOf('await review(') < f.indexOf("'set_guardian'"));
  assert.match(f, /op\(pool, 'set_guardian', \{ value: a \}\)/);
  assert.match(f, /const a = remove \? '' :/);
});

test('limits: 0 = off or 5%-90%, window 0 or 5-1440 minutes, the same bounds the contract enforces', () => {
  const f = fnOf('doLimits');
  assert.match(f, /const ok = b => b === 0 \|\| \(b >= 500 && b <= 9000\);/);
  assert.match(f, /w === 0 \|\| \(w >= 300 && w <= 86400\)/);
  assert.ok(f.indexOf('await review(') < f.indexOf("'set_limits'"));
  const src = fs.readFileSync(path.join(root, 'contracts', 'pool', 'assembly', 'Pool.ts'), 'utf8');
  assert.match(src, /const MIN_LIMIT_BPS: u32 = 500;/);
  assert.match(src, /const MAX_LIMIT_BPS: u32 = 9000;/);
  assert.match(src, /const MIN_WINDOW_S: u64 = 300;/);
  assert.match(src, /const MAX_WINDOW_S: u64 = 86400;/);
});

test('the contract ships every limit off and never limits withdrawals', () => {
  const src = fs.readFileSync(path.join(root, 'contracts', 'pool', 'assembly', 'Pool.ts'), 'utf8');
  assert.match(src, /\(\) => new pool\.limits\(0, 0, 0, 0\)/);
  const rem = src.slice(src.indexOf('  _remove('), src.indexOf('  transfer_shares('));
  assert.doesNotMatch(rem, /_checkLimits|_notPaused/);
});

test('Claim all: every pool with fees, one transaction, to the owner wallet, reviewed first', () => {
  const f = fnOf('doClaimAll');
  assert.match(f, /const rows = POOLS\.filter\(p => p\.ofA \|\| p\.ofB\);/);
  assert.match(f, /op\(pool, 'claim_owner_fees', \{ token_a: T\[p\.A\]\.id, token_b: T\[p\.B\]\.id, to: W\.address \}\)/);
  assert.ok(f.indexOf('await review(') < f.indexOf("'claim_owner_fees'"));
  assert.match(html, /id="feeAll" type="button" hidden>Claim all</);
  assert.match(js, /\$\('feeAll'\)\.onclick = guarded\(doClaimAll\);/);
});

test('the delay text follows the contract: 48 hours on v4, 24 hours from v5', () => {
  assert.match(js, /const delayH = \(\) => \(V5 \? 24 : 48\);/);
  assert.doesNotMatch(fnOf('renderV2'), /'48-hour/);
});

test('the guardian gets a pause-only box: it never sends value false', () => {
  assert.match(html, /id="gdBox" hidden data-i18n-skip>/);
  const f = fnOf('doGuardPause');
  assert.match(f, /op\(pool, 'set_token_paused', \{ token: T\[x\]\.id, value: true \}\)/);
  assert.match(f, /op\(pool, 'set_paused', \{ value: true \}\)/);
  assert.doesNotMatch(f, /value: false|value: on/);
  assert.ok(f.indexOf('await review(') < f.indexOf("'set_"));
  assert.match(js, /GUARD_ME = String\(\(await pool\.functions\.get_guardian\(\)\)\.result\?\.value \|\| ''\) === W\.address;/);
  assert.match(js, /\$\('gdBox'\)\.hidden = !\(on && GUARD_ME\);/);
});
