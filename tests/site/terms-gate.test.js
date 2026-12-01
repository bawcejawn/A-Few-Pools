// AB-012: the Terms gate fails closed (a missing gate blocks connecting and sending), and a transaction only
// asks when this browser hasn't agreed to the current version (the owner's rule: ask on connect, not per trade).
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const ROOT = path.join(__dirname, '..', '..');
const src = f => fs.readFileSync(path.join(ROOT, 'js', f), 'utf8');

test('every Terms check fails closed when the gate script is missing', () => {
  for (const f of ['pools.js', 'wallet.js', 'eth-swap.js']) {
    const s = src(f);
    assert.ok(!/window\.TermsGate && !\(/.test(s), `${f}: a check that is skipped when TermsGate is missing`);
    const n = (s.match(/!\(window\.TermsGate && await window\.TermsGate\.(connect|beforeSend)\(\)\)/g) || []).length;
    assert.ok(n >= 1, `${f}: no fail-closed Terms check`);
  }
});

function gate(stored) {
  const store = new Map(stored ? [['afp-terms', JSON.stringify(stored)]] : []);
  let shown = 0;
  const ctx = { console, setTimeout, localStorage: { getItem: k => store.get(k) ?? null, setItem: (k, v) => store.set(k, v) },
    document: { getElementById: () => null, createElement: () => ({ setAttribute() {}, querySelector: () => ({ addEventListener() {}, focus() {} }), remove() {} }), head: { appendChild() {} }, body: { appendChild() { shown++; } }, addEventListener() {}, removeEventListener() {} } };
  ctx.window = ctx; vm.createContext(ctx);
  vm.runInContext(src('terms-gate.js'), ctx);
  return { G: ctx.TermsGate, shown: () => shown };
}

test('a transaction does not ask again when the current Terms were already agreed in this browser', async () => {
  const g = gate(null); const v = g.G.version;
  const g2 = gate({ version: v, at: '2026-12-01T00:00:00Z' });
  assert.strictEqual(await g2.G.beforeSend(), true); assert.strictEqual(g2.shown(), 0, 'no dialog');
  const g3 = gate({ version: '0.9', at: '2026-01-01T00:00:00Z' });
  g3.G.beforeSend(); assert.strictEqual(g3.shown(), 1, 'an older version asks again');
  g.G.connect(); assert.strictEqual(g.shown(), 1, 'connecting always asks');
});
