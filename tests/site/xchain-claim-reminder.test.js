// AB-229: the cross-chain page remembers over a reload THAT a claim was sent. It is a reminder only: it never marks the
// claim as sent by itself, and it never holds the secret.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const page = fs.readFileSync(path.join(__dirname, '..', '..', 'js', 'xchain-page.js'), 'utf8');
const cut = (a, b) => { const i = page.indexOf(a), j = page.indexOf(b, i); assert.ok(i >= 0 && j > i, a); return page.slice(i, j); };
const load = store => new Function('localStorage', `${cut("const CLAIM_PREFIX", '\nconst state =')}\nreturn SentClaims;`)(store);
const storage = (full = false) => { const m = new Map(); return { m, setItem(k, v) { if (full) throw new Error('full'); m.set(k, v); }, getItem: k => (m.has(k) ? m.get(k) : null), removeItem: k => m.delete(k) }; };
test('a reload keeps the reminder, not the mark', () => {
  const s = storage(), C = load(s), before = new C();
  before.add('aa'); assert.equal(before.has('aa'), true); assert.equal(before.remembered('aa'), false, 'marked already: nothing to remind of');
  const after = new C();
  assert.equal(after.has('aa'), false); assert.equal(after.remembered('aa'), true); assert.equal(after.remembered('bb'), false);
  assert.deepEqual([...s.m], [['afp:cross-chain-swap:claim-sent:aa', '1']], 'only that a claim was sent');
  after.add('aa'); after.delete('aa'); assert.equal(after.remembered('aa'), false, 'unticked: forgotten');
});
test('a browser that stores nothing still marks the claim on this page', () => {
  const C = load(storage(true)), c = new C(); c.add('aa'); assert.equal(c.has('aa'), true);
});
test('the page uses it, and shows the reminder only to a maker who can still claim', () => {
  assert.match(page, /claimsSent: new SentClaims\(\)/);
  const show = cut("  $('claim-sent-box').hidden =", '  const plan = ');
  const run = (role, remembered) => { const said = [], box = { append: x => said.push(x) }, el = {}, $ = id => (id === 'swap-box' ? box : (el[id] = el[id] || {}));
    new Function('$', 's', 'state', 'el', show)($, { role, takerLock: { state: 1 }, offer: { hashlock: 'aa' } }, { claimsSent: { has: () => false, remembered: () => remembered } }, (t, p) => p.text); return { said, ticked: el['claim-sent'].checked }; };
  assert.match(run('maker', true).said.join(), /your secret may be public/); assert.equal(run('maker', true).ticked, false);
  assert.deepEqual(run('maker', false).said, []); assert.deepEqual(run('taker', true).said, []);
});
