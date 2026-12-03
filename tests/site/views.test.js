// Rebalance has its own page: rebalance.html forwards to the home page's Rebalance view (js/views.js), which hides
// the Pools sections; the Pools view hides Rebalance. Share links (?rb=) open the Rebalance view.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const ROOT = path.join(__dirname, '..', '..');
const src = f => fs.readFileSync(path.join(ROOT, f), 'utf8');

function view(search) {
  const head = { kids: [], appendChild(x) { this.kids.push(x); } };
  const ctx = { URLSearchParams, location: { search }, document: { documentElement: { dataset: {} }, head, createElement: () => ({}), title: 'x' } };
  ctx.window = ctx;
  vm.createContext(ctx); vm.runInContext(src('js/views.js'), ctx);
  return { view: ctx.document.documentElement.dataset.view, css: head.kids[0].textContent, title: ctx.document.title, w: ctx.AFP_VIEW };
}

test('the view comes only from ?view=rebalance or a share link; anything else is the Pools view', () => {
  assert.strictEqual(view('?view=rebalance').view, 'rebalance');
  assert.strictEqual(view('?rb=KOIN:100').view, 'rebalance');
  for (const s of ['', '?view=owner', '?view=<b>', '?from=KOIN']) assert.strictEqual(view(s).view, 'pools', s);
  assert.match(view('').css, /html\[data-view=pools\] #rebalance\{display:none!important\}/);
  assert.match(view('?view=rebalance').css, /#list.*#trade.*#stats.*#positions/);
  assert.match(view('?view=rebalance').title, /^Rebalance/);
});

test('rebalance.html forwards to the Rebalance view and keeps only the share link', () => {
  const html = src('rebalance.html');
  assert.match(html, /<script src="js\/to-rebalance\.js"><\/script>/);
  assert.match(html, /content="0; url=\.\/\?view=rebalance"/);
  const go = search => { let to = null; const ctx = { URLSearchParams, encodeURIComponent, location: { search, replace: u => { to = u; } } }; vm.createContext(ctx); vm.runInContext(src('js/to-rebalance.js'), ctx); return to; };
  assert.strictEqual(go(''), './?view=rebalance#rebalance');
  assert.strictEqual(go('?rb=KOIN:60,VHP:40&contract=1Evil'), './?view=rebalance&rb=KOIN:60,VHP:40#rebalance', 'other parameters are dropped');
  assert.strictEqual(go('?rb=%22%3E%3Cimg%3E'), './?view=rebalance&rb=%22%3E%3Cimg%3E#rebalance', 'odd input stays encoded');
});

test('the home page loads the view script first, and the menu points at the Rebalance page', () => {
  const idx = src('index.html');
  assert.ok(idx.indexOf('js/views.js') > 0 && idx.indexOf('js/views.js') < idx.indexOf('js/site-nav.js'), 'views.js runs before the menu');
  assert.ok(idx.indexOf('js/views.js') < idx.indexOf('id="list"'), 'and before the sections are drawn');
  const nav = src('js/site-nav.js');
  assert.match(nav, /\['rebalance\.html', 'Rebalance'\]/);
  assert.match(nav, /window\.AFP_VIEW === 'rebalance' \? 'rebalance\.html'/);
  assert.ok(src('sitemap.xml').includes('https://afewpools.com/rebalance.html'));
});

test('on a phone, the tab bar leaves the Rebalance view instead of jumping to a hidden section', () => {
  const app = src('js/app.js');
  assert.match(app, /const onHome = \(here === 'index\.html' \|\| here === ''\) && window\.AFP_VIEW !== 'rebalance';/);
  assert.ok(src('sw.js').includes("'rebalance.html', 'js/to-rebalance.js'"), 'the Rebalance page opens offline too');
  const idx = src('index.html');
  assert.ok(idx.indexOf('js/views.js') < idx.indexOf('js/app.js'), 'AFP_VIEW is set before app.js reads it');
});
