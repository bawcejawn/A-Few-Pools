// Carl (2026-12-04): the top menu was crowded. The pages that move money stay in the bar; the rest sit in one "More"
// menu. Sweep dust got its own page (dust.html -> ./?view=dust) so it is not hidden under Rebalance. The phone app's
// More sheet (js/app.js) lists the same pages in the same order.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const ROOT = path.join(__dirname, '..', '..');
const src = f => fs.readFileSync(path.join(ROOT, f), 'utf8');

function lists() {
  const nav = src('js/site-nav.js');
  const grab = name => { const m = nav.match(new RegExp(`const ${name} = \\[([\\s\\S]*?)\\n  \\];`)); return [...m[1].matchAll(/\['([^']+)', '([^']+)'/g)].map(x => x[1]); };
  return { bar: grab('LINKS'), more: grab('MORE') };
}

test('top bar: only the money pages; everything else is in More', () => {
  const { bar, more } = lists();
  // Carl (2026-12-09): Baskets sits right next to Rebalance; Best route moved into More (first item)
  assert.deepStrictEqual(bar, ['index.html', 'rebalance.html', 'baskets.html', 'dust.html', 'vhp.html']);
  // KoinCity stakes, Holders, Explorer and This week moved to Koinos Tools (2026-12-07): one link there instead
  // privacy.html + licenses.html (2026-12-16): the legal pages sit after Terms
  assert.deepStrictEqual(more, ['route.html', 'bot.html', 'tokens.html', 'learn.html', 'roadmap.html', 'launch.html', 'escrow.html', 'cross-chain.html', 'swap-box.html', 'holders.html', 'https://koinos-tools.pages.dev/', 'terms.html', 'privacy.html', 'licenses.html']);
  for (const f of [...bar, ...more].filter(f => f.endsWith('.html'))) assert.ok(fs.existsSync(path.join(ROOT, f)), f + ' exists');
  assert.match(src('js/site-nav.js'), />More<svg/, 'the dropdown is labelled More');
});

test('the phone More sheet has every page of the top menu, in the same order', () => {
  const { bar, more } = lists();
  const app = src('js/app.js');
  const m = app.match(/const MORE = \[([\s\S]*?)\n  \];/)[1];
  const sheet = [...m.matchAll(/\['([^']+)', '/g)].map(x => x[1]).filter(h => (h.endsWith('.html') || h.startsWith('https://')) && h !== 'owner.html');
  // Pools and Baskets are on the phone tab bar itself
  const want = [...bar, ...more].filter(h => h !== 'index.html' && h !== 'baskets.html');
  assert.deepStrictEqual(sheet, want);
  // the phone tab bar matches: Baskets gets a tab, Best route is in the More sheet (Carl 2026-12-09)
  const tabs = [...app.match(/const TABS = \[([\s\S]*?)\n  \];/)[1].matchAll(/\['([^']+)', /g)].map(x => x[1]);
  assert.deepStrictEqual(tabs, ['trade', 'liquidity', 'pools', 'baskets']);
  assert.match(app, /\['baskets', 'Baskets', I\.basket, 'baskets\.html'\]/);
  assert.match(app, /data-tab="\$\{here === 'baskets\.html' \|\| window\.AFP_VIEW === 'baskets' \? 'baskets' : 'more'\}"/, 'the Baskets tab lights up on the Baskets view');
});

function view(search) {
  const head = { kids: [], appendChild(x) { this.kids.push(x); } };
  const ctx = { URLSearchParams, location: { search }, document: { documentElement: { dataset: {} }, head, createElement: () => ({}), title: 'x' } };
  ctx.window = ctx;
  vm.createContext(ctx); vm.runInContext(src('js/views.js'), ctx);
  return { view: ctx.document.documentElement.dataset.view, css: head.kids[0].textContent, title: ctx.document.title };
}

test('Sweep dust has its own view: only the dust section, and Rebalance no longer shows it', () => {
  const d = view('?view=dust');
  assert.strictEqual(d.view, 'dust');
  assert.match(d.title, /^Sweep dust/);
  for (const sel of ['#welcome', '#list', '#trade', '#stats', '#positions', '#rebalance', '#ownerBox']) assert.ok(d.css.includes(`html[data-view=dust] ${sel}`), sel + ' hidden');
  assert.ok(!/html\[data-view=dust\] #dust/.test(d.css), 'the dust section itself stays');
  assert.match(d.css, /html\[data-view=rebalance\] #dust\{display:none!important\}/);
  assert.match(d.css, /html\[data-view=pools\] #dust\{display:none!important\}/);
});

test('dust.html forwards to the Sweep dust view and is listed like the other pages', () => {
  const html = src('dust.html');
  assert.match(html, /<script src="js\/to-dust\.js"><\/script>/);
  assert.match(html, /content="0; url=\.\/\?view=dust"/);
  let to = null; const ctx = { location: { replace: u => { to = u; } } }; vm.createContext(ctx); vm.runInContext(src('js/to-dust.js'), ctx);
  assert.strictEqual(to, './?view=dust#dust');
  assert.ok(src('sitemap.xml').includes('https://afewpools.com/dust.html'));
  assert.ok(src('sw.js').includes("'dust.html', 'js/to-dust.js'"));
  assert.match(src('index.html'), /<a href="dust\.html">Sweep dust<\/a>/, 'Rebalance points to the new page');
});
