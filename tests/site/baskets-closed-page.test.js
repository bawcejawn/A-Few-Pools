// A Baskets read that finishes after the page is gone (tab closed, or CI tearing the test page down) must not paint:
// before this guard, paint() -> AFPRebalance.repaint() read document.getElementById on a closed page and threw,
// which failed the local-chain CI job after every check had passed.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const src = fs.readFileSync(path.join(__dirname, '..', '..', 'js', 'baskets.js'), 'utf8');

test('a Baskets read finishing after the page closed does not repaint or throw', async () => {
  let release; const gate = new Promise(r => { release = r; });
  let repaints = 0;
  const el = () => ({ hidden: false, textContent: '', value: '1', onclick: null, onchange: null, classList: { add() {}, remove() {} } });
  const ctx = {
    POOLS_CONFIG: { baskets: '1BasketsTestAddress' }, BASKETS_ABI: {}, OFFICIAL_TOKENS: { koinos: [] },
    document: { readyState: 'complete', getElementById: el, querySelectorAll: () => [] },
    AFP: { provider: {}, guarded: f => f, onRefresh: [], wallet: null, fmt: String, fromRaw: v => v },
    AFPRebalance: { addSource() {}, repaint() { repaints++; ctx.document.getElementById('rbBaskets'); }, symOf: String, tradable: () => true },
    Contract: function () { this.functions = new Proxy({}, { get: () => async () => { await gate; return { result: {} }; } }); },
    setInterval: () => 0, setTimeout: () => 0, console,
  };
  ctx.window = ctx;
  vm.createContext(ctx);
  vm.runInContext(src, ctx);
  ctx.document = undefined; // the page closes while the first read is still waiting on the chain
  const errors = []; const onErr = e => errors.push(e);
  process.on('unhandledRejection', onErr);
  try {
    release();
    for (let i = 0; i < 20; i++) await new Promise(r => setImmediate(r));
  } finally { process.off('unhandledRejection', onErr); }
  assert.deepStrictEqual(errors.map(String), []);
  assert.strictEqual(repaints, 0);
});
