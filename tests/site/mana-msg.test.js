// Plain mana messages (stress sweep follow-up): when the node says a wallet's mana is busy (code 104, about 5 minutes
// after a send) or too low, every send path shows what happened and what to do, not the node's own words.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const ROOT = path.join(__dirname, '..', '..');
const src = f => fs.readFileSync(path.join(ROOT, f), 'utf8');
const M = require('../../js/mana-msg.js');

// error texts as the node / koilib / Kondor / KOIN Vault report them (from the test-chain sweep)
const BUSY = [
  new Error('{"error":"insufficient pending account resources","code":104}'),
  new Error('insufficient pending account resources'),
  'KOIN Vault could not send it: {"code": 104, "error":"insufficient pending account resources"}',
];
const LOW = [new Error('transaction reverted: insufficient rc'), new Error('{"error":"insufficient_rc"}'), new Error('Insufficient mana')];

test('busy mana (code 104) says: recharging, nothing sent, try again in about 5 minutes', () => {
  for (const e of BUSY) assert.strictEqual(M.explain(e, { mana: 40 }), "Your wallet's mana is still recharging from your last transaction. Nothing was sent. Try again in about 5 minutes.");
});

test('a second send before the first lands (nonce) says wait a minute', () => {
  assert.match(M.explain(new Error('invalid account nonce'), {}), /^Your last transaction is still going through\. Nothing new was sent\./);
});

test('a swap refused for its minimum is told in plain words, not as the raw chain error (Carl 2026-12-30)', () => {
  const m = M.explain(new Error('{"error":"below min_out","code":1,"logs":["transaction reverted: below min_out"]}'), { mana: 500 });
  assert.match(m, /^The price moved past your slippage limit, so the swap was refused\. Nothing was traded\./);
  assert.doesNotMatch(m, /min_out|[{}]/);
});

test('too little mana says how much the wallet has and what this needs', () => {
  for (const e of LOW) assert.strictEqual(M.explain(e, { mana: 1.234, need: 7.9 }), 'Not enough mana to send this. Nothing was traded. Your wallet has about 1.23 KOIN of mana. This needs about 7.90 KOIN of mana. Mana comes from the KOIN in your wallet and refills by itself over about 5 days. Wait a while, or add a little KOIN, then try again.');
  assert.match(M.explain(LOW[0], { mana: 0.3 }), /about 0\.30 KOIN of mana\. A swap usually needs about 3 KOIN of mana\./);
  assert.match(M.explain(LOW[0], {}), /^Not enough mana to send this\. Nothing was traded\. A swap usually needs about 3 KOIN of mana\./);
  assert.strictEqual(M.low({ mana: 0.42 }), M.explain(LOW[0], { mana: 0.42 }), 'the check before signing says the same thing');
});

test('a revert never claims "Nothing was sent" (it may be in a block and have used mana)', () => {
  for (const m of ["transaction reverted: account 'from' has insufficient mana for transfer", 'transaction reverted: insufficient rc'])
    { const t = M.explain(new Error(m), { mana: 4 }); assert.ok(t && /Nothing was traded\./.test(t) && !/Nothing was sent/.test(t), t); }
});

test('KOIN that is paying for mana says how much can move now', () => {
  const e = new Error("account 'from' has insufficient mana for transfer");
  assert.match(M.explain(e, { mana: 12.5, keep: 5 }), /can't move yet\. Nothing was traded\. You can move about 7\.50 KOIN right now/);
  assert.match(M.explain(e, { mana: 3, keep: 5 }), /You can move about 0\.00 KOIN right now/, 'never a negative amount');
  assert.match(M.explain(e, {}), /Try a smaller amount/);
});

test('other errors are left alone (the original message is shown)', () => {
  for (const m of ['{"nonce":"KAY=","error":"invalid signature"}', '{"code":104,"error":"something else"}', 'KOIN Vault could not send it: unknown error', 'nonce used in header; signature invalid',
    'The transaction reverted (the price moved past your minimum). Nothing was traded.', 'You rejected the transaction in your wallet. Nothing was sent.', 'network error', '', undefined])
    assert.strictEqual(M.explain(m === undefined ? m : new Error(m), { mana: 10 }), null, String(m));
});

test('every send path goes through the plain messages', () => {
  const p = src('js/pools.js'), w = src('js/wallet.js');
  // pools.js send(): swap, liquidity, Rebalance, Sweep dust, Baskets and owner actions all use it
  const ps = p.slice(p.indexOf('async function send(ops, label, opts = {})'), p.indexOf('function getActs()'));
  assert.match(ps, /AFPManaMsg\.low\(\{ mana: rcNow, need: opts\.manaNeed \}\)/);
  assert.match(ps, /AFPManaMsg\.explain\(e, \{ mana: rcNow != null \? rcNow : viaKV\(W\.address\) \? null : W\.mana, need: opts\.manaNeed, keep: MANA_KEEP \}\)/);
  assert.ok(ps.indexOf('You rejected the transaction') < ps.indexOf('AFPManaMsg.explain'), 'a wallet "reject" is still reported as a reject');
  // wallet.js send(): VHP page buys
  const ws = w.slice(w.indexOf('async function send(ops, activity)'), w.indexOf('// ---------- activity log'));
  assert.match(ws, /AFPManaMsg\.low\(\{ mana: rcNow \}\)/);
  assert.match(ws, /AFPManaMsg\.explain\(e, \{ mana: rcNow != null \? rcNow : W\.mana, keep: MANA_BUFFER \}\)/);
  // the mana limits themselves did not change
  assert.match(ps, /if \(rc < 5e7\)/); assert.match(ws, /if \(rc < 5e7\)/);
  // Rebalance and Sweep dust pass their mana estimate so the message can say how much is needed
  for (const f of ['js/rebalance.js', 'js/dust.js']) assert.match(src(f), /\{ rcMax: Math\.ceil\(manaOf\(b\) \* 2 \* 1e8\), manaNeed: manaOf\(b\) \}/, f);
  // Baskets sends through AFP.send (pools.js)
  assert.ok(!/signer|sendTransaction/.test(src('js/baskets.js')), 'Baskets has no send path of its own');
});

test('pages load js/mana-msg.js before the code that sends', () => {
  for (const [page, sender] of [['index.html', 'js/pools.js'], ['vhp.html', 'js/wallet.js']]) {
    const h = src(page), a = h.indexOf('src="js/mana-msg.js?v='), b = h.indexOf(`src="${sender}?v=`);
    assert.ok(a > 0 && a < b, `${page}: mana-msg.js must load before ${sender}`);
  }
});

test('every message has a Spanish line', () => {
  const w = {}; vm.runInNewContext(src('js/i18n-es.js'), { window: w }); const ES = w.AFP_I18N.es;
  const has = s => Object.prototype.hasOwnProperty.call(ES.text, s) || ES.patterns.some(([en]) => new RegExp('^' + en.split(/\{\d\}/).map(x => x.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('\\S+') + '$').test(s));
  const lock = new Error('insufficient mana for transfer');
  const all = [M.explain(BUSY[0]), M.explain(new Error('invalid account nonce')), M.explain(new Error('below min_out')), M.low({}), M.low({ mana: 1 }), M.low({ need: 4 }), M.low({ mana: 1, need: 4 }), M.explain(lock, {}), M.explain(lock, { mana: 9 })];
  for (const s of all) assert.ok(has(s), 'no Spanish line for: ' + s);
});
