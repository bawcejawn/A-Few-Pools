// RUN 6 AB-211 + AB-212 on the Owner panel: from pool v5 a new fee wallet waits 24 hours. The panel must say so before
// the owner signs, show what waits (fees, Share lock, whether the announced code is this page's build), and offer accept
// and cancel. The functions are lifted out of js/pools.js and run against a fake chain.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const ROOT = path.join(__dirname, '..', '..');
const js = fs.readFileSync(path.join(ROOT, 'js', 'pools.js'), 'utf8');
const html = fs.readFileSync(path.join(ROOT, 'index.html'), 'utf8');
const lift = (a, b) => { const i = js.indexOf(a), k = js.indexOf(b, i); assert.ok(i > 0 && k > i, a); return js.slice(i, k); };
const A = '1FkSxrCK6D3ELi2taw8QLgxPMBUnnoxfgy', B = '19dG7aZ6oTVCmTPrLWAd3tbKeyG4jk1bAC', H = 3600000;
const PIN = 'ab'.repeat(32), b64url = hex => Buffer.from(hex, 'hex').toString('base64url');
function page({ v5 = true, fees = {}, wait = {}, lock = '', waitLock = {}, input = '', ok = true } = {}) {
  const els = {}, sent = [], seen = [];
  const $ = id => els[id] || (els[id] = { textContent: '', value: '', dataset: {}, disabled: false });
  $('fsAddr').value = input;
  const pool = { functions: { get_fee_settings: async () => ({ result: fees }), get_pending_fee_settings: async () => ({ result: wait }) } };
  const V5 = v5 ? { guardian: '', limits: {}, tokPaused: {}, waitFees: wait, waitLock, lock } : null;
  const f = new Function('V5_UNREAD', 'UNREAD', '$', 'pool', 'V5', 'FEES', 'POOL_WASM_SHA256', 'b64url', 'review', 'op', 'send', 'short', 'esc', 'CONTRACT', 'document',
    `${lift('  const waiting = x =>', '  function renderV2() {')}\n${lift('  function codeNamed(', '  // v5: pause or resume one token')}\nreturn { doFeeSettings, doFeeAccept, doFeeCancel, doLockOff, codeNamed, renderV5 };`)(
    false, '', $, pool, V5, fees, PIN, b64url, async x => { seen.push(x); return ok; }, async (_, m, a) => ({ m, a }), async ops => sent.push(...ops), a => a.slice(0, 6), String, 'pool', { querySelectorAll: () => [] });
  return { ...f, els, sent, seen };
}

test('naming a fee wallet: v5 says it waits 24 hours and shows the whole address; v4 text is unchanged', async () => {
  const p = page({ input: A }); await p.doFeeSettings();
  assert.deepStrictEqual(p.sent, [{ m: 'set_fee_settings', a: { fee_to: A, collector: A } }]);
  assert.match(p.seen[0].intro, /24 hours to 8 days/); assert.ok(p.seen[0].rows.every(r => r[1] === A));
  const o = page({ v5: false, input: A }); await o.doFeeSettings();
  assert.doesNotMatch(o.seen[0].intro, /24 hours/); assert.strictEqual(o.sent.length, 1);
  // naming what is set would only drop the waiting one: that is what Cancel is for
  await assert.rejects(page({ input: A, fees: { fee_to: A, collector: A } }).doFeeSettings(), /already set/);
});

test('accept: only inside its window, shows both addresses in full, sends nothing when refused', async () => {
  const w = (a, b) => ({ fee_to: A, collector: B, allowed_from: String(Date.now() + a), allowed_until: String(Date.now() + b) });
  for (const [wait, why] of [[{}, /No fee setting is waiting/], [w(H, 9 * H), /from .* until/], [w(-9 * H, -H), /expired/]]) { const p = page({ wait }); await assert.rejects(p.doFeeAccept(), why); assert.strictEqual(p.sent.length, 0); }
  const p = page({ wait: w(-H, H) }); await p.doFeeAccept();
  assert.deepStrictEqual(p.sent, [{ m: 'accept_fee_settings', a: {} }]);
  assert.deepStrictEqual(p.seen[0].rows.map(r => r[1]), [B, A]);
  const n = page({ wait: w(-H, H), ok: false }); await n.doFeeAccept(); assert.strictEqual(n.sent.length, 0);
});

test('cancel names the settings in use again (the contract then drops the waiting ones); off sends empties', async () => {
  const wait = { fee_to: B, collector: B, allowed_from: '1', allowed_until: '2' };
  const p = page({ fees: { fee_to: A, collector: A }, wait }); await p.doFeeCancel(false);
  assert.deepStrictEqual(p.sent, [{ m: 'set_fee_settings', a: { fee_to: A, collector: A } }]);
  const q = page({ fees: { fee_to: A, collector: A } }); await q.doFeeCancel(true);
  assert.deepStrictEqual(q.sent, [{ m: 'set_fee_settings', a: { fee_to: '', collector: '' } }]);
  await assert.rejects(page({ fees: { fee_to: A, collector: A } }).doFeeCancel(false), /No fee setting is waiting/);
});

test('the cards show what waits, and the buttons follow it', async () => {
  const t = { allowed_from: String(Date.now() + H), allowed_until: String(Date.now() + 9 * H) };
  const p = page({ wait: { fee_to: A, collector: B, ...t }, lock: A, waitLock: { value: B, ...t } }); p.renderV5();
  assert.match(p.els.fsWaitNow.textContent, new RegExp(`${B}.*${A}.*cancel it now`)); assert.strictEqual(p.els.fsAccept.disabled, false);
  assert.match(p.els.slkNow.textContent, new RegExp(`Now: ${A}.*Waiting: ${B}`));
  const c = page(); c.renderV5();
  assert.match(c.els.fsWaitNow.textContent, /Nothing is waiting/); assert.ok(c.els.fsAccept.disabled && c.els.fsCancel.disabled && c.els.fsOff.disabled && c.els.slkOff.disabled);
  await p.doLockOff(); assert.deepStrictEqual(p.sent, [{ m: 'set_share_lock', a: { value: '' } }]);
});

test('a v5 pool whose settings can not be read is said out loud, and no fee wallet is named then', async () => {
  const load = lift('    // v5 safety switches: only a v5 contract answers', '    // v5: is this (non-owner)');
  const run = async fns => new Function('pool', 'CFG', 'POOLS', 'T', 'OWNER', 'W', `return (async () => { let V5 = null, V5_UNREAD = false; ${load}; return [!!V5, V5_UNREAD]; })()`)({ functions: new Proxy({}, { get: (_, n) => async () => { if (!(n in fns)) throw new Error('x'); return { result: fns[n] }; } }) }, { tokens: [] }, [], {}, A, { address: A });
  const all = { get_guardian: {}, get_limits: {}, get_share_lock: {}, get_pending_share_lock: {}, get_pending_fee_settings: {} };
  assert.deepStrictEqual(await run({ ...all, get_version: { value: '5' } }), [true, false]);
  const { get_pending_fee_settings, ...part } = all;
  assert.deepStrictEqual(await run({ ...part, get_version: { value: '5' } }), [false, true], 'one v5 read failed');
  assert.deepStrictEqual(await run({}), [false, true], 'nothing answers');
  assert.deepStrictEqual(await run({ get_version: { value: '4' } }), [false, false], 'v4');
  const f = lift('  async function doFeeSettings()', '  // AB-211, step 2'); assert.ok(f.indexOf('if (V5_UNREAD) throw') > 0 && f.indexOf('if (V5_UNREAD) throw') < f.indexOf('review('));
  assert.strictEqual((js.match(/V5_UNREAD \? UNREAD|if \(V5_UNREAD\) \$\('fsNow'\)/g) || []).length, 2, 'shown on both cards');
});

test('an announcement of code this page does not know is a warning; v4 names none', () => {
  const p = page();
  assert.match(p.codeNamed({ code_sha256: b64url(PIN) + '=' }), /names the new code this page knows/);
  assert.match(p.codeNamed({ code_sha256: b64url('cd'.repeat(32)) }), /WARNING.*Cancel upgrade/);
  assert.strictEqual(p.codeNamed({}), '');
});

test('the buttons exist, start hidden with the v5 tools, and are wired', () => {
  assert.match(html, /<div id="fsWait" data-v5 hidden>/); assert.match(html, /<div class="ownCard" id="ownLock" data-v5 hidden>/);
  for (const [id, fn] of [['fsAccept', 'doFeeAccept'], ['fsCancel', 'doFeeCancel\\(false\\)'], ['fsOff', 'doFeeCancel\\(true\\)'], ['slkOff', 'doLockOff']]) {
    assert.match(html, new RegExp(`id="${id}"`)); assert.match(js, new RegExp(`\\$\\('${id}'\\)\\.onclick = guarded\\((\\(\\) => )?${fn}\\)`));
  }
});
