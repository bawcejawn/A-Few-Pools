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

test('the view comes only from ?view=rebalance, a share link or ?view=owner; anything else is the Pools view', () => {
  assert.strictEqual(view('?view=rebalance').view, 'rebalance');
  assert.strictEqual(view('?rb=KOIN:100').view, 'rebalance');
  for (const s of ['', '?view=<b>', '?from=KOIN']) assert.strictEqual(view(s).view, 'pools', s);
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
  assert.match(nav, /const VIEW_PAGE = \{ rebalance: 'rebalance\.html', baskets: 'baskets\.html', dust: 'dust\.html', owner: 'owner\.html', roadmap: 'roadmap\.html', launch: 'launch\.html' \};/);
  assert.ok(src('sitemap.xml').includes('https://afewpools.com/rebalance.html'));
});

test('on a phone, the tab bar leaves the Rebalance and Owner views instead of jumping to a hidden section', () => {
  const app = src('js/app.js');
  assert.match(app, /const onHome = \(here === 'index\.html' \|\| here === ''\) && window\.AFP_VIEW !== 'rebalance' && window\.AFP_VIEW !== 'owner' && window\.AFP_VIEW !== 'dust' && window\.AFP_VIEW !== 'baskets' && window\.AFP_VIEW !== 'roadmap' && window\.AFP_VIEW !== 'launch';/, 'the Owner, Sweep dust, Baskets, Roadmap and Launch views too');
  assert.ok(src('sw.js').includes("'rebalance.html', 'js/to-rebalance.js'"), 'the Rebalance page opens offline too');
  const idx = src('index.html');
  assert.ok(idx.indexOf('js/views.js') < idx.indexOf('js/app.js'), 'AFP_VIEW is set before app.js reads it');
});

// ---------- the Owner panel's own page ----------
test('Owner view: ?view=owner shows only the owner tools; the Pools view hides them and links there instead', () => {
  const o = view('?view=owner');
  assert.strictEqual(o.view, 'owner'); assert.strictEqual(o.w, 'owner'); assert.match(o.title, /^Owner/);
  for (const sel of ['#welcome', '#list', '#stats', '#positions', '#rebalance', '#charts', '.swapCell', '.liqCell']) assert.ok(o.css.includes(`html[data-view=owner] ${sel}`), sel + ' hidden in the Owner view');
  assert.ok(!/html\[data-view=owner\] #ownerBox\{/.test(o.css) && !/html\[data-view=owner\] #ownerBox,/.test(o.css), 'the owner tools themselves are not hidden in the Owner view');
  assert.match(o.css, /html\[data-view=pools\] #ownerBox,html\[data-view=rebalance\] #ownerBox\{display:none!important\}/);
  assert.match(o.css, /html\[data-view=owner\] #ownerBox:not\(\[hidden\]\)~#ownerHint,html\[data-view=owner\] #hoAcceptBox:not\(\[hidden\]\)~#ownerHint\{display:none\}/, 'the "connect the owner wallet" note goes once the tools or the Accept box show');
  assert.match(o.css, /html\[data-view=pools\] #ownerBox:not\(\[hidden\]\)~#ownerLinkBox\{display:block\}/, 'the owner sees a link on the Pools page');
  assert.strictEqual(view('?view=Owner').view, 'pools', 'anything else is the Pools view');
  assert.strictEqual(view('?view=owner&rb=KOIN:100').view, 'rebalance', 'a share link wins');
  // the hint and the link come after the owner box, so the ~ rules can see it
  const html = src('index.html'), i = html.indexOf('id="ownerBox"');
  assert.ok(i > 0 && html.indexOf('id="ownerHint"') > i && html.indexOf('id="ownerLinkBox"') > i);
  assert.ok(html.indexOf('id="hoAcceptBox"') < html.indexOf('id="ownerHint"'), 'the Accept box comes first, so it can hide the hint');
  // the hint and the link have no grid area of their own, so they never sit on top of the Accept box or the tools
  assert.match(html, /<div class="panel owner" id="ownerHint">/); assert.match(html, /<div class="panel owner" id="ownerLinkBox">/);
  assert.ok(src('sw.js').includes("'owner.html', 'js/to-owner.js'"), 'the Owner page opens offline too');
  assert.ok(html.includes('<a href="owner.html">Owner panel</a>'));
});

test('owner.html forwards to the Owner view, passes nothing on, and is kept out of search', () => {
  const html = src('owner.html');
  assert.match(html, /<script src="js\/to-owner\.js"><\/script>/);
  assert.match(html, /content="0; url=\.\/\?view=owner"/);
  assert.match(html, /<meta name="robots" content="noindex">/);
  assert.match(html, /Content-Security-Policy" content="default-src 'none'; script-src 'self'/);
  let to = null; const ctx = { location: { search: '?view=rebalance&rb=X', replace: u => { to = u; } } };
  vm.createContext(ctx); vm.runInContext(src('js/to-owner.js'), ctx);
  assert.strictEqual(to, './?view=owner#trade');
  assert.ok(!src('sitemap.xml').includes('owner.html'));
});

// ---------- the Baskets page (Carl 2026-12-04: Baskets get their own page in the top bar and the phone More sheet) ----------
test('Baskets view: ?view=baskets shows just the Baskets (two small links), not the Pools sections or the Rebalance form', () => {
  const b = view('?view=baskets');
  assert.strictEqual(b.view, 'baskets'); assert.strictEqual(b.w, 'baskets'); assert.match(b.title, /^Baskets/);
  for (const sel of ['#welcome', '#list', '#trade', '#stats', '#positions', '#dust', '#lookup', '#ownerBox']) assert.ok(b.css.includes(`html[data-view=baskets] ${sel}`), sel + ' hidden in the Baskets view');
  assert.strictEqual(view('?view=Baskets').view, 'pools');
  assert.strictEqual(view('?view=baskets&rb=KOIN:100').view, 'rebalance', 'a share link wins');
  const css = src('css/views.css');
  assert.match(css, /#baskets\{display:none\}\nhtml\[data-view=baskets\] #baskets\{display:block\}/, 'the intro shows only in the Baskets view');
  for (const sel of ['#rebalance>.secHead', '#rebalance .rbGrid', '#rbPlan', '#bkSponsor']) assert.ok(css.includes(`html[data-view=baskets] ${sel}`), sel + ' hidden in the Baskets view');
  const html = src('index.html');
  assert.ok(html.indexOf('id="baskets"') > 0 && html.indexOf('id="baskets"') < html.indexOf('id="rebalance"'), 'the intro sits right above the grid');
  assert.ok(html.includes('href="./?view=rebalance#bkSponsor"'), 'Sponsor a Basket goes to the sponsor form');
  assert.ok(html.includes('<a href="baskets.html">Baskets</a>'), 'Rebalance links to the Baskets page');
});

test('baskets.html forwards to the Baskets view, is dark while it forwards, and is listed like the other pages', () => {
  const html = src('baskets.html');
  assert.match(html, /<script src="js\/to-baskets\.js"><\/script>/);
  assert.match(html, /content="0; url=\.\/\?view=baskets"/);
  assert.match(src('js/to-baskets.js'), /location\.replace\('\.\/\?view=baskets#baskets'\)/);
  const nav = src('js/site-nav.js'), app = src('js/app.js');
  // Carl 2026-12-09 (replaces 2026-12-04 "first in More"): in the top bar right after Rebalance; a tab on the phone
  assert.match(nav, /\['rebalance\.html', 'Rebalance'\],\n    \['baskets\.html', 'Baskets'\],/, 'top bar: right after Rebalance');
  assert.match(app, /\['baskets', 'Baskets', I\.basket, 'baskets\.html'\]/, 'phone: its own tab');
  assert.ok(app.includes("(h === 'baskets.html' && window.AFP_VIEW === 'baskets')"), 'marked as the current page');
  assert.ok(src('sitemap.xml').includes('https://afewpools.com/baskets.html'));
  assert.ok(src('sw.js').includes("'baskets.html', 'js/to-baskets.js'"), 'opens offline too');
});
