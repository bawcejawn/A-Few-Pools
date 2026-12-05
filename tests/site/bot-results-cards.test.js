// Carl 2026-12-05: the Bot page Results table "just isn't working" (16 rows x 4 columns). He picked mockup 1: time-span
// tabs, three big numbers (Total gain, VHP buys, Loops), then a small card per token that loops started from.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const ROOT = path.join(__dirname, '..', '..');
const UP = '17t977jJZ7DYKPQsjqtStbpvmde1DditXW', USDT = '12VoHz41a4HtfiyhTWbg9RXqGMRbYk6pXh';

async function render(periods) {
  const els = {};
  const el = id => els[id] || (els[id] = { id, innerHTML: '', textContent: '', className: '', hidden: false, href: '', onclick: null,
    querySelectorAll: () => (els[id].innerHTML.match(/<button[^>]*>/g) || []).map((b, i) => ({ setAttribute: (k, v) => { (els[id].pressed = els[id].pressed || [])[i] = v; } })) });
  const status = { at: new Date().toISOString(), koin: 10, vhp: 1, mana: 5, mode: 'live', paused: false, totals: {}, today: {}, periods };
  const ctx = { console, setInterval: () => 0, setTimeout, document: { getElementById: el },
    fetch: async url => (String(url).includes('status.json') ? { ok: true, json: async () => JSON.parse(JSON.stringify(status)) } : { ok: true, text: async () => '' }) };
  ctx.window = ctx;
  vm.createContext(ctx);
  vm.runInContext(fs.readFileSync(path.join(ROOT, 'js', 'dashboard.js'), 'utf8'), ctx, { filename: 'dashboard.js' });
  for (let i = 0; i < 10; i++) await new Promise(r => setImmediate(r));
  return { el, click: i => { el('resTabs').onclick({ target: { closest: () => ({ dataset: { i: String(i) } }) } }); } };
}
const P = {
  since: '2026-11-29T00:00:00Z',
  d1: { extraVhp: 0, vhpGot: 0, koinOnVhp: 0, buys: 0, loopProfitKoin: 4.18, loops: 44, other: { [UP]: { profit: 844.42, loops: 9 } } },
  d7: { extraVhp: 2329.99, vhpGot: 37521.47, koinOnVhp: 35191.48, buys: 29, loopProfitKoin: 2826.12, loops: 320, other: { [UP]: { profit: 849.92, loops: 20 }, [USDT]: { profit: 0.57, loops: 8 } } },
  d30: {}, all: { extraVhp: 2329.99, buys: 29, loopProfitKoin: 2826.12, loops: 320 },
};

test('opens on 7 days with three big numbers: total, VHP buys, loops', async () => {
  const { el } = await render(P);
  const big = el('resBig').innerHTML;
  assert.match(big, /rTotal[\s\S]*\+5,156\.11[\s\S]*Total gain/);
  assert.match(big, /t-vhp">VHP buy[\s\S]*\+2,329\.99[\s\S]*29 buys · 37,521 VHP for 35,191 KOIN/);
  assert.match(big, /t-loop">Loop[\s\S]*\+2,826\.12[\s\S]*320 KOIN loops/);
  assert.deepStrictEqual(el('resTabs').pressed, ['false', 'true', 'false', 'false']);
});

test('a card per token that loops started from; the heading hides when there are none', async () => {
  const { el, click } = await render(P);
  assert.strictEqual(el('resOtherHead').hidden, false);
  assert.match(el('resMinis').innerHTML, /\+849\.92 UP<\/b><span>20 loops/);
  assert.match(el('resMinis').innerHTML, /\+0\.57 vUSDT<\/b><span>8 loops/);
  click(0);
  assert.match(el('resBig').innerHTML, /\+4\.18/);
  assert.match(el('resBig').innerHTML, /0 buys/);
  assert.match(el('resMinis').innerHTML, /\+844\.42 UP[\s\S]*9 loops/);
  assert.match(el('resMinis').innerHTML, /— vUSDT[\s\S]*— loops/, 'a token missing in this span shows a dash, not 0');
  const none = await render({ d1: {}, d7: { extraVhp: 1, loopProfitKoin: 1, buys: 1, loops: 1 }, d30: {}, all: {} });
  assert.strictEqual(none.el('resOtherHead').hidden, true);
  assert.strictEqual(none.el('resMinis').innerHTML, '');
  assert.match(none.el('resBig').innerHTML, /1 buy ·[\s\S]*1 KOIN loop</);
});

test('outside data cannot inject markup or fake numbers', async () => {
  const { el } = await render({ d1: {}, d7: { extraVhp: '<img src=x onerror=1>', loops: '9', other: { '<b>x</b>': { profit: '<i>', loops: 1 } } }, d30: {}, all: {} });
  const html = el('resBig').innerHTML + el('resMinis').innerHTML;
  assert.ok(!/<img|<b>x|<i>/.test(html));
  assert.match(el('resBig').innerHTML, /— KOIN loops/, 'a number sent as text is not shown');
});

test('no old table left, readable sizes, Spanish lines, no bot levels', () => {
  const html = fs.readFileSync(path.join(ROOT, 'bot.html'), 'utf8');
  assert.ok(!/id="results"|class="resT"/.test(html));
  assert.match(html, /id="resBig"/);
  for (const m of html.matchAll(/\.(?:r[A-Z]\w*|resTabs[^{]*)\{[^}]*font-size:(\d+(?:\.\d+)?)px/g)) assert.ok(+m[1] >= 13, m[0]);
  const es = fs.readFileSync(path.join(ROOT, 'js/i18n-es.js'), 'utf8');
  for (const k of ["'Total gain'", "'extra VHP vs burning'", "'extra KOIN from loops'", "'Loops that started from other tokens'", "'{0} buys · {1} VHP for {2} KOIN'"]) assert.ok(es.includes(k), k);
  const js = fs.readFileSync(path.join(ROOT, 'js/dashboard.js'), 'utf8');
  assert.ok(!/minEdge|stopEdge|minProfit/.test(js));
});
