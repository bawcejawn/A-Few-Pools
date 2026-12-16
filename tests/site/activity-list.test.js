// "Your activity" (index.html #acts, js/activity-list.js): filter by type, sort, short list with "Show all", and a
// Hide list / Show list switch, because the list (up to 200 entries) gets long. Display only.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const root = path.join(__dirname, '..', '..');
const read = f => fs.readFileSync(path.join(root, f), 'utf8');

const load = () => {
  const store = {};
  const w = { localStorage: { getItem: k => (k in store ? store[k] : null), setItem: (k, v) => { store[k] = String(v); } } };
  w.window = w; w.document = { getElementById: () => null };
  vm.runInNewContext(read('js/activity-list.js'), w);
  return w.AFPActivity;
};

test('every kind of label the site writes gets its type', () => {
  const A = load();
  const cases = {
    'Swap 5 KOIN → VHP': 'swap',
    'Rebalance 1/3: KOIN → UP, RLE': 'rebalance',
    'Sweep 2/2: DRUGS, MK → KOIN': 'dust',
    'Add liquidity KOIN/vUSDT': 'liquidity', 'Add KOIN to KOIN/UP': 'liquidity', 'Remove liquidity KOIN/UP': 'liquidity',
    'Emergency exit KOIN/UP': 'liquidity', 'Move shares KOIN/UP': 'liquidity', 'Claim recorded KOIN': 'liquidity',
    'Save Basket AltKoins': 'baskets', 'Delete Basket AltKoins': 'baskets', 'Withdraw sponsor request': 'baskets',
    'Approve Sponsored Basket': 'baskets',
    'Launch MK/KOIN: first liquidity + lock': 'launch', 'Create launch pool KOIN/MK': 'launch', 'Create empty pool KOIN/MK 1%': 'launch',
    'Roadmap vote: Cross-chain swap': 'vote', 'Roadmap vote taken back': 'vote',
    'Bought VHP with 100.00 KOIN': 'vhp',
    'Send prepared pool upgrade': 'owner', 'Signed Baskets setup saved (not sent)': 'owner', 'Send Baskets setup': 'owner',
    'Set fees KOIN/UP to 1% / 10%': 'owner', 'Pause pools': 'owner', 'Resume KOIN': 'owner', 'Guardian pause': 'owner',
    'Announce Baskets upgrade': 'owner', 'Cancel upgrade': 'owner', 'Accept owner role': 'owner', 'Claim fees from 3 pools': 'owner',
    'Open Roadmap item: 9': 'owner',
    'something new': 'other', '': 'other',
  };
  for (const [l, k] of Object.entries(cases)) assert.equal(A.typeOf(l), k, l);
});

test('filter, sort and the short list', () => {
  const A = load();
  const list = [];
  for (let i = 0; i < 25; i++) list.push({ t: 1000 + i, label: i % 2 ? 'Swap 1 KOIN → UP' : 'Add liquidity KOIN/UP', id: '0x1220' + i, status: i === 3 ? 'reverted' : 'confirmed' });
  let r = A.pick(list, { type: '', sort: 'new', all: false });
  assert.equal(r.total, 25); assert.equal(r.matching, 25); assert.equal(r.rows.length, A.SHORT);
  assert.equal(r.rows[0].t, 1024, 'newest first');
  r = A.pick(list, { type: '', sort: 'old', all: true });
  assert.equal(r.rows.length, 25); assert.equal(r.rows[0].t, 1000);
  r = A.pick(list, { type: 'swap', sort: 'new', all: true });
  assert.equal(r.matching, 12); assert.ok(r.rows.every(a => a.label.startsWith('Swap')));
  r = A.pick(list, { type: '', sort: 'status', all: false });
  assert.equal(r.rows[0].status, 'reverted', 'problems first');
  r = A.pick(list, { type: '', sort: 'type', all: true });
  assert.equal(r.rows[0].label, 'Swap 1 KOIN → UP', 'Swaps before Liquidity (filter order)');
  assert.equal(r.rows[24].label, 'Add liquidity KOIN/UP');
  assert.deepEqual(JSON.parse(JSON.stringify(A.counts(list))), [['swap', 'Swaps', 12], ['liquidity', 'Liquidity', 13]]);
  // junk in storage never breaks it
  assert.equal(A.pick([null, 3, 'x', { t: 1, label: 'Swap', id: 'a', status: 's' }], { type: '', sort: 'nope' }).rows.length, 1);
  assert.equal(A.pick('not a list', { type: '', sort: 'new' }).total, 0);
});

test('index.html: the controls are in the page, the script loads before pools.js, pools.js hands the list over', () => {
  const html = read('index.html');
  const acts = html.slice(html.indexOf('<section class="sec" id="acts">'), html.indexOf('<section class="sec" id="howPools">'));
  for (const id of ['aType', 'aSort', 'aFold', 'aMore', 'aWrap', 'aBody', 'aCount']) assert.match(acts, new RegExp(`id="${id}"`), id);
  const a = html.indexOf('src="js/activity-list.js?v='), p = html.indexOf('src="js/pools.js?v=');
  assert.ok(a > 0 && a < p, 'activity-list.js loads before pools.js');
  assert.match(read('js/pools.js'), /if \(window\.AFPActivity\) return AFPActivity\.render\(l, CFG\.explorer\);/);
  // the phone layout gets the same controls (full width under 480px), styled from <head>, not injected late
  assert.match(read('css/views.css'), /#acts \.actPick select/);
  assert.match(read('css/views.css'), /@media\(max-width:480px\)\{#acts/);
  // without js/activity-list.js the old plain list still fills the table
  assert.match(read('js/pools.js'), /return AFPActivity\.render\(l, CFG\.explorer\);\n\s+\$\('aBody'\)\.innerHTML = l\.length/);
  // the new words have their Spanish (review link)
  const es = read('js/i18n-es.js');
  for (const k of ["'Hide list'", "'Show all'", "'Show fewer'", "'All types'", "'Show list ({0})'", "'Show all {0}'", "'{0} of {1} shown'"]) assert.ok(es.includes(k), k);
  assert.doesNotMatch(read('js/activity-list.js'), /localStorage\.setItem\('kp-activity'|\.send\(|signTransaction/, 'display only');
});

test('in a browser: short list, filter, sort, hide and show, choices kept, labels escaped', async t => {
  let chromium; try { ({ chromium } = require('playwright')); } catch (e) { return t.skip('Playwright is not installed here'); }
  const browser = await chromium.launch().catch(() => null); if (!browser) return t.skip('no browser to run in');
  try {
    const html = read('index.html');
    const acts = html.slice(html.indexOf('<section class="sec" id="acts">'), html.indexOf('<section class="sec" id="howPools">'));
    const page = await browser.newPage({ viewport: { width: 390, height: 800 } });
    const doc = `<!doctype html><html><head><style>${read('css/base.css')}${(html.match(/<style>([\s\S]*?)<\/style>/) || ['', ''])[1]}${read('css/theme.css')}${read('css/app.css')}${read('css/views.css')}</style></head><body>${acts}
      <script>${read('js/activity-list.js')}</script></body></html>`;
    await page.route('https://afp.test/', r => r.fulfill({ contentType: 'text/html; charset=utf-8', body: doc }));
    await page.goto('https://afp.test/');
    const run = () => page.evaluate(() => {
      const l = [];
      for (let i = 0; i < 30; i++) l.unshift({ t: Date.UTC(2026, 11, 16, 0, i), label: i % 3 ? 'Swap 1 KOIN → UP' : 'Rebalance 1/1: KOIN → <b>UP</b>', id: '0x1220abcdef' + i, status: 'confirmed' });
      AFPActivity.render(l, 'https://koinosblocks.com/tx/');
    });
    await run();
    const rows = () => page.$$eval('#aBody tr', t => t.length);
    assert.equal(await rows(), 10);
    assert.equal(await page.textContent('#aMore'), 'Show all 30');
    assert.equal(await page.textContent('#aCount'), '10 of 30 shown');
    assert.deepEqual(await page.$$eval('#aType option', o => o.map(x => x.textContent)), ['All types', 'Swaps', 'Rebalance']);
    assert.equal(await page.$eval('#aBody', b => b.querySelector('b')), null, 'labels are text, never HTML');
    // the select fills the phone width
    const w = await page.$eval('#aType', s => s.getBoundingClientRect().width);
    assert.ok(w > 300, 'full-width select on a phone: ' + w);
    await page.click('#aMore'); assert.equal(await rows(), 30); assert.equal(await page.textContent('#aMore'), 'Show fewer');
    await page.selectOption('#aType', 'rebalance');
    assert.equal(await rows(), 10); assert.equal(await page.textContent('#aCount'), '10 of 10 shown');
    assert.equal(await page.isVisible('#aMore'), false);
    await page.selectOption('#aSort', 'old');
    assert.match(await page.textContent('#aBody tr:first-child td:nth-child(2)'), /^Rebalance/);
    await page.click('#aFold');
    assert.equal(await page.isVisible('#aWrap'), false); assert.equal(await page.isVisible('#aType'), false);
    assert.equal(await page.textContent('#aFold'), 'Show list (30)');
    assert.equal(await page.getAttribute('#aFold', 'aria-expanded'), 'false');
    // a reload keeps type, sort and hidden
    await page.reload(); await run();
    assert.equal(await page.isVisible('#aWrap'), false);
    await page.click('#aFold');
    assert.equal(await page.isVisible('#aWrap'), true);
    assert.equal(await page.$eval('#aType', s => s.value), 'rebalance');
    assert.equal(await page.$eval('#aSort', s => s.value), 'old');
    // an empty list: no controls, just "Nothing yet."
    await page.evaluate(() => AFPActivity.render([], ''));
    assert.equal(await page.textContent('#aBody'), 'Nothing yet.');
    assert.equal(await page.isVisible('#aFold'), false); assert.equal(await page.isVisible('#aType'), false);
  } finally { await browser.close(); }
});
