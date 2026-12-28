// The Share lock on the Owner panel (docs/pool-v5-upload.md): the pool must name the new Share lock right after the v5
// upload and before the one-way upgrade delay, or it waits 24 hours. The panel names only the reviewed address from
// js/pools-config.js, only after js/code-pin.js passed it, and never the retired one. The functions are lifted out of
// js/pools.js and run against a fake chain.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const ROOT = path.join(__dirname, '..', '..');
const js = fs.readFileSync(path.join(ROOT, 'js', 'pools.js'), 'utf8');
const html = fs.readFileSync(path.join(ROOT, 'index.html'), 'utf8');
const { openShareLock, RETIRED_SHARELOCKS } = require('../../js/launch.js');
const lift = (a, b) => { const i = js.indexOf(a), k = js.indexOf(b, i); assert.ok(i > 0 && k > i, a); return js.slice(i, k); };
const LOCK = '1FkSxrCK6D3ELi2taw8QLgxPMBUnnoxfgy', OTHER = '19dG7aZ6oTVCmTPrLWAd3tbKeyG4jk1bAC', H = 3600000;
function page({ cfg = LOCK, now = '', wait = {}, delay = false, v5 = true, unread = false, pin = async () => true, ok = true } = {}) {
  const els = {}, sent = [], seen = [], pinned = [];
  const $ = id => els[id] || (els[id] = { textContent: '', value: '', dataset: {}, disabled: false });
  const pool = { functions: { get_share_lock: async () => ({ result: { value: now } }), get_pending_share_lock: async () => ({ result: wait }), get_upgrade_delay: async () => ({ result: { value: delay } }) } };
  const V5 = v5 ? { guardian: '', limits: {}, tokPaused: {}, waitFees: {}, waitLock: wait, lock: now } : null;
  const f = new Function('V5_UNREAD', 'UNREAD', '$', 'pool', 'V5', 'FEES', 'review', 'op', 'send', 'short', 'CONTRACT', 'document', 'window', 'CFG', 'pinOps', 'W', 'OWNER', 'delayH',
    `${lift('  const lockContract = ', '\n')}\n${lift('  const waiting = x =>', '  function renderV2() {')}\n${lift('  function codeNamed(', '  // v5: pause or resume one token')}\n${lift('  async function doDelayOn()', '  async function doAnnounce()')}\nreturn { doLockName, doLockAccept, doDelayOn, renderLockButtons };`)(
    unread, ' unread', $, pool, V5, {}, async x => { seen.push(x); return ok; }, async (_, m, a) => ({ m, a }), async ops => { sent.push(...ops); }, a => a, 'pool', { querySelectorAll: () => [] },
    { AFPLaunchPage: { openShareLock } }, { shareLock: cfg }, async ops => { pinned.push(ops[0].call_contract.contract_id); return pin(); }, { address: 'o' }, 'o', () => 24);
  return { ...f, els, sent, seen, pinned };
}
const win = (a, b, value = LOCK) => ({ value, allowed_from: String(Date.now() + a), allowed_until: String(Date.now() + b) });

test('naming sends exactly the reviewed address, after the code check, shown in full', async () => {
  const p = page(); await p.doLockName();
  assert.deepStrictEqual(p.sent, [{ m: 'set_share_lock', a: { value: LOCK } }]);
  assert.deepStrictEqual(p.pinned, [LOCK]); assert.strictEqual(p.seen[0].rows[0][1], LOCK);
  assert.match(p.seen[0].intro, /works at once/);
  const d = page({ delay: true }); await d.doLockName(); assert.match(d.seen[0].intro, /delay is ON.*24 hours to 8 days/);
});
test('naming sends nothing when the code check fails, on Cancel, on v4, or when there is nothing new to name', async () => {
  const no = async (o, re) => { const p = page(o); await assert.rejects(p.doLockName(), re); assert.strictEqual(p.sent.length, 0); return p; };
  const p = await no({ pin: async () => { throw new Error('contract code changed'); } }, /code changed/); assert.strictEqual(p.seen.length, 0, 'not even asked');
  await no({ cfg: RETIRED_SHARELOCKS[0] }, /does not name a new Share lock/); await no({ cfg: '' }, /does not name a new Share lock/);
  await no({ v5: false }, /does not run v5/); await no({ unread: true }, /Could not read/);
  await no({ now: LOCK }, /already names/); await no({ wait: win(H, 9 * H) }, /already waits/);
  const e = page({ wait: win(-9 * H, -H) }); await e.doLockName(); assert.strictEqual(e.sent.length, 1, 'an expired one can be named again');
  const c = page({ ok: false }); await c.doLockName(); assert.strictEqual(c.sent.length, 0);
});
test('accept: only the reviewed address, only inside its window, after the code check', async () => {
  for (const [wait, re] of [[{}, /No Share lock is waiting/], [win(H, 9 * H), /from .* until/], [win(-9 * H, -H), /expired/], [win(-H, H, OTHER), /not the Share lock this site knows/]]) {
    const p = page({ wait }); await assert.rejects(p.doLockAccept(), re); assert.strictEqual(p.sent.length, 0);
  }
  const b = page({ wait: win(-H, H), pin: async () => { throw new Error('contract code changed'); } }); await assert.rejects(b.doLockAccept(), /code changed/); assert.strictEqual(b.sent.length, 0);
  const p = page({ wait: win(-H, H) }); await p.doLockAccept(); assert.deepStrictEqual(p.sent, [{ m: 'accept_share_lock', a: {} }]); assert.deepStrictEqual(p.pinned, [LOCK]);
});
test('switching the one-way delay on warns while the Share lock is not named', async () => {
  const a = page(); await a.doDelayOn(); assert.match(a.seen[0].warn, /NOT named in the pool yet.*One way/);
  // a page that does not know the new Share lock (an old site) can not vouch for it either
  for (const o of [{ cfg: RETIRED_SHARELOCKS[0] }, { cfg: '' }, { now: OTHER }]) { const b = page(o); await b.doDelayOn(); assert.match(b.seen[0].warn, /NOT named/); }
  const b = page({ now: LOCK }); await b.doDelayOn(); assert.doesNotMatch(b.seen[0].warn, /NOT named/);
});
test('the buttons follow the chain, and exist', () => {
  const s = o => { const p = page(o); p.renderLockButtons(); return [p.els.slkName.disabled, p.els.slkAccept.disabled]; };
  assert.deepStrictEqual(s({}), [false, true]); assert.deepStrictEqual(s({ now: LOCK }), [true, true]);
  assert.deepStrictEqual(s({ wait: win(H, 9 * H) }), [true, false]); assert.deepStrictEqual(s({ wait: win(-9 * H, -H) }), [false, false]); assert.deepStrictEqual(s({ cfg: RETIRED_SHARELOCKS[0] }), [true, true]);
  for (const [id, fn] of [['slkName', 'doLockName'], ['slkAccept', 'doLockAccept']]) { assert.match(html, new RegExp(`id="${id}"`)); assert.ok(js.includes(`$('${id}').onclick = guarded(${fn})`)); }
  assert.ok(js.includes("$('slSetup').hidden = !!lockContract()"), 'the set-up card shows again while only the retired Share lock is configured');
});
test('the runbook names the Share lock right after the upload, before the delay, before unpausing', () => {
  const md = fs.readFileSync(path.join(ROOT, 'docs', 'pool-v5-upload.md'), 'utf8').split('## Steps')[1].split('## If something')[0];
  const at = ['pause swaps and deposits', '"Send prepared upgrade"', 'must say `CONFIRMED`', '"Name the Share lock"', '`enable_upgrade_delay`', 'Prove it', 'Unpause only now'].map(x => { const i = md.indexOf(x); assert.ok(i > 0, x); return i; });
  assert.deepStrictEqual(at, [...at].sort((x, y) => x - y));
  assert.doesNotMatch(md.slice(at[1], at[3]), /press "Cancel upgrade"/, 'no pool action between the upload and the Share lock');
});
