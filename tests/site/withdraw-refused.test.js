// A withdrawal the chain refuses opens the emergency exit with plain words (js/pools.js). The real functions run here
// with a stand-in page; the pool contract's own refusal texts are read from its source.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const read = f => fs.readFileSync(path.join(__dirname, '..', '..', f), 'utf8');
const js = read('js/pools.js'), html = read('index.html'), contract = read('contracts/pool/assembly/Pool.ts');

function page({ remove, exit, only = '' } = {}) {
  const els = {}, $ = id => (els[id] = els[id] || { hidden: true, open: false, textContent: '', seen: 0, value: '', scrollIntoView() { this.seen++; } });
  const code = js.slice(js.indexOf('  const HELP = {'), js.indexOf('  async function doZapOut() {'));
  const run = f => async () => { if (f) throw f instanceof Error ? f : new Error(f); };
  const api = new Function('$', 'console', 'doRemove', 'doExit', code + '\nreturn { HELP, refusedKind, removeOrShowExit, exitOrExplain };')($, { error() {} }, run(remove), run(exit));
  $('rTo').value = only;
  return { $, ...api };
}
const failed = async f => { try { await f(); } catch (e) { return e.message; } return null; };

test('a token that can not be paid out: the exit opens, in view, with plain words', async () => {
  const words = ['this token did not move exactly the amount to pay, so the pool can not send it', 'token transfer failed: ', 'could not read the token balance'];
  for (const w of words) {
    assert.ok(contract.includes(`fail("${w}"`), 'the contract still says: ' + w);
    const p = page({ remove: JSON.stringify({ error: 'transaction reverted: ' + w, logs: [w] }) });
    assert.strictEqual(await failed(p.removeOrShowExit), p.HELP.toast);
    assert.deepStrictEqual([p.$('rExitBox').open, p.$('rExitWhy').seen, p.$('rExitWhy').hidden, p.$('rExitWhy').textContent], [true, 1, false, p.HELP.token]);
  }
});

test('a refusal without a reason opens the exit too, and does not blame the price for sure', async () => {
  const p = page({ remove: 'The transaction reverted (the price moved past your minimum). Nothing was traded.' });
  assert.strictEqual(await failed(p.removeOrShowExit), p.HELP.toast);
  assert.deepStrictEqual([p.$('rExitBox').open, p.$('rExitWhy').textContent], [true, p.HELP.unknown]);
});

test('a withdrawal that failed inside its block counts as refused, unless the mana ran out', async () => {
  const inBlock = why => Object.assign(new Error('The transaction failed on chain, so nothing changed. Only some mana was used, and it recharges.' + (why ? ' Reason: ' + why : '')), { revertedInBlock: true });
  for (const [why, kind] of [['', 'unknown'], ['this token did not move exactly the amount to pay', 'token'], ['below minimum amounts', 'price']]) {
    const p = page({ remove: inBlock(why) });
    const said = await failed(p.removeOrShowExit);
    assert.strictEqual(kind === 'price' ? said : p.$('rExitWhy').textContent, p.HELP[kind]);
  }
  const p = page({ remove: inBlock('insufficient rc') });
  assert.match(await failed(p.removeOrShowExit), /Reason: insufficient rc/); assert.strictEqual(p.$('rExitBox').open, false);
});

test('a price move says so and leaves the exit closed', async () => {
  assert.ok(contract.includes('fail("below minimum amounts")'));
  const p = page({ remove: '{"error":"transaction reverted: below minimum amounts"}' });
  assert.strictEqual(await failed(p.removeOrShowExit), p.HELP.price);
  assert.deepStrictEqual([p.$('rExitBox').open, p.$('rExitWhy').hidden], [false, true]);
});

test('errors that are not a refusal are passed on unchanged; a good withdrawal clears an old note', async () => {
  for (const m of ['You rejected the transaction in your wallet. Nothing was sent.', 'Not enough mana to send this. Nothing was traded.', 'Another transaction is still in progress.']) {
    const p = page({ remove: m, exit: m });
    assert.strictEqual(await failed(p.removeOrShowExit), m); assert.strictEqual(p.$('rExitBox').open, false);
    assert.strictEqual(await failed(p.exitOrExplain), m);
  }
  const ok = page(); ok.$('rExitWhy').hidden = false;
  assert.strictEqual(await failed(ok.removeOrShowExit), null); assert.strictEqual(ok.$('rExitWhy').hidden, true);
});

test('"Only X" also swaps: a refusal there points to "Both tokens", never to the exit', async () => {
  for (const w of ['paused: swaps and deposits are stopped (withdrawals still work)', 'limit: this swap would take more', 'token transfer failed: no']) {
    const p = page({ remove: '{"error":"transaction reverted: ' + w + '"}', only: 'KOIN' });
    assert.strictEqual(await failed(p.removeOrShowExit), p.HELP.one);
    assert.deepStrictEqual([p.$('rExitBox').open, p.$('rExitWhy').hidden], [false, true]);
  }
  const p = page({ remove: 'transaction reverted: below min_out', only: 'KOIN' });
  assert.strictEqual(await failed(p.removeOrShowExit), p.HELP.price);
});

test('send(): a token that answers "denied" is a refusal by the chain, not the user saying no', () => {
  const s = js.slice(js.indexOf('  async function send(')), line = s.split('\n').find(l => l.includes('You rejected the transaction in your wallet'));
  const code = js.match(/  const chainRefused = .*;/)[0];
  const say = msg => new Function('msg', code + '\n' + line + '\nreturn null;')(msg);
  assert.strictEqual(say('{"error":"transaction reverted: token transfer failed: transfer denied","logs":["x"]}'), null);
  assert.throws(() => say('User rejected the request'), /You rejected the transaction in your wallet/);
});

test('the real answers of a node (local chain, koilib 9.4.1) are read right', async () => {
  const node = (error, log = error) => JSON.stringify({ error, code: 1, logs: ['transaction reverted: ' + log] });
  for (const [msg, kind] of [
    [node('token is frozen'), 'unknown'], // the token's own words, with nothing in front
    [node('token transfer failed: token is frozen'), 'token'],
  ]) {
    const p = page({ remove: msg });
    assert.strictEqual(await failed(p.removeOrShowExit), p.HELP.toast);
    assert.deepStrictEqual([p.$('rExitBox').open, p.$('rExitWhy').textContent], [true, p.HELP[kind]], msg);
  }
  for (const [msg, said] of [
    [node('not enough shares'), 'shares'], [node('below minimum amounts'), 'price'],
    [require('../../js/mana-msg.js').explain(new Error('below min_out')), 'price'], // as send() words it now
    [node('not authorized by account'), null], [node('insufficient rc'), null],
    ['{"error":"pending transaction limit exceeded","code":-32603,"logs":[]}', null], // never ran on the chain
  ]) {
    const p = page({ remove: msg });
    assert.strictEqual(await failed(p.removeOrShowExit), said ? p.HELP[said] : msg);
    assert.strictEqual(p.$('rExitBox').open, false, msg);
  }
});

test('a refused exit tells the user to choose the other token', async () => {
  const p = page({ exit: 'transaction reverted: token transfer failed: no' });
  assert.strictEqual(await failed(p.exitOrExplain), p.HELP.exit);
});

test('the buttons use these, and the note sits in the exit box', () => {
  assert.match(js, /\$\('rGo'\)\.onclick = guarded\(removeOrShowExit\);/);
  assert.match(js, /\$\('rExit'\)\.onclick = guarded\(exitOrExplain\);/);
  const box = html.slice(html.indexOf('id="rExitBox"'), html.indexOf('</details>', html.indexOf('id="rExitBox"')));
  assert.match(box, /id="rExitWhy" role="alert"[^>]* hidden>/); assert.match(box, /id="rExit"/);
});
