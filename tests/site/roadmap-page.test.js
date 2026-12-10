// Roadmap (Carl, 2026-12-04): a public list of what is built and what is coming, in the More menu and the phone app's
// More sheet. roadmap.html forwards to the home page's Roadmap view (./?view=roadmap) so the thumbs (Carl: one wallet,
// one vote, changeable) use the site's wallet. It is public, so it must never show the bot's trade levels, gaps or
// private plans, and it must not announce the Spanish version yet (Carl keeps that dark until a native speaker reviews it).
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const ROOT = path.join(__dirname, '..', '..');
const src = f => fs.readFileSync(path.join(ROOT, f), 'utf8');
const idx = src('index.html');
const sec = idx.slice(idx.indexOf('<section class="sec" id="roadmap"'), idx.indexOf('</section>', idx.indexOf('id="roadmap"')) + 10);
const text = sec.replace(/<[^>]+>/g, ' ');

test('in the top More menu, the phone More sheet and the sitemap; roadmap.html forwards to the Roadmap view', () => {
  assert.match(src('js/site-nav.js'), /\['roadmap\.html', 'Roadmap', /);
  assert.match(src('js/app.js'), /\['roadmap\.html', 'Roadmap', /);
  assert.ok(src('sitemap.xml').includes('https://afewpools.com/roadmap.html'));
  const html = src('roadmap.html');
  assert.match(html, /<script src="js\/to-roadmap\.js"><\/script>/);
  assert.match(html, /content="0; url=\.\/\?view=roadmap"/);
  let to = null; const ctx = { location: { replace: u => { to = u; } } }; vm.createContext(ctx); vm.runInContext(src('js/to-roadmap.js'), ctx);
  assert.strictEqual(to, './?view=roadmap#roadmap');
  assert.ok(src('sw.js').includes("'roadmap.html', 'js/to-roadmap.js'"), 'opens offline too');
  assert.ok(src('js/app.js').includes("(h === 'roadmap.html' && window.AFP_VIEW === 'roadmap')"), 'marked as the current page in the app');
});

test('the Roadmap view shows only the Roadmap; other views never show it', () => {
  const head = { kids: [], appendChild(x) { this.kids.push(x); } };
  const ctx = { URLSearchParams, location: { search: '?view=roadmap' }, document: { documentElement: { dataset: {} }, head, createElement: () => ({}), title: 'x' } };
  ctx.window = ctx; vm.createContext(ctx); vm.runInContext(src('js/views.js'), ctx);
  assert.strictEqual(ctx.document.documentElement.dataset.view, 'roadmap');
  assert.match(ctx.document.title, /^Roadmap/);
  for (const s of ['#welcome', '#list', '#trade', '#stats', '#positions', '#rebalance', '#dust', '#lookup', '#ownerBox']) assert.ok(head.kids[0].textContent.includes(`html[data-view=roadmap] ${s}`), s + ' hidden');
  assert.match(src('css/views.css'), /#roadmap\{display:none\}\nhtml\[data-view=roadmap\] #roadmap\{display:block\}/);
  assert.match(sec, /data-i18n-skip/, 'not translated yet (Spanish stays dark)');
});

test('has a Built so far list and a Coming next list with a status and a vote id on every coming item', () => {
  assert.match(sec, /<h2>Coming next<\/h2>/);
  assert.match(sec, /<h2>Built so far<\/h2>/);
  const next = sec.match(/<ul class="rmNext">([\s\S]*?)<\/ul>/)[1];
  const items = (next.match(/<li[ >]/g) || []).length;
  assert.strictEqual((next.match(/class="rmTag (now|plan|maybe)"/g) || []).length, items);
  const ids = [...next.matchAll(/<li data-item="([^"]+)">/g)].map(m => m[1]);
  assert.strictEqual(ids.length, items, 'every coming item can be voted on');
  for (const id of ids) assert.match(id, /^[a-z0-9-]{1,32}$/, 'an id the contract accepts');
  assert.strictEqual(new Set(ids).size, ids.length, 'ids are unique');
  assert.ok((sec.match(/<ul class="rmDone">/g) || []).length >= 5);
  assert.match(text, /not a promise/i, 'says plans can change');
});

test('public-safe: no bot levels, gaps, keys or Spanish announcement', () => {
  // the only percentage allowed is the public swap size hint ("moves the price less than 1%")
  const t = text.replace('less than 1%', '');
  for (const bad of [/%/, /threshold/i, /\bgap\b/i, /bankroll/i, /\bkey file\b/i, /seed phrase/i, /Spanish|Español|espa(n|ñ)ol/i, /\b1[1-9A-HJ-NP-Za-km-z]{25,34}\b/]) {
    assert.ok(!bad.test(t), 'roadmap text must not contain ' + bad);
  }
});

test('readable sizes in css/views.css', () => {
  const css = src('css/views.css').split('/* Roadmap page')[1];
  for (const [, px] of css.matchAll(/font-size:(\d+(?:\.\d+)?)px/g)) assert.ok(Number(px) >= 13, 'font-size ' + px + 'px');
  assert.match(css, /\.rm p,\.rm li\{font-size:17px/);
});

// ---------- thumbs (js/roadmap-votes.js) ----------
function el(tag, attrs = {}) {
  const e = { tagName: tag, dataset: {}, children: [], hidden: !!attrs.hidden, innerHTML: '', className: '', listeners: {}, ...attrs };
  e.appendChild = c => { e.children.push(c); return c; };
  e.querySelector = sel => (sel === '.rmVote' ? e.children.find(c => c.className === 'rmVote') || null : sel === 'b' ? { textContent: e.title || '' } : null);
  e.addEventListener = (k, f) => { e.listeners[k] = f; };
  return e;
}
function harness({ view = 'roadmap', votes = '1VotesContractXXXXXXXXXXXXXXXXXXX', wallet = null, t = null } = {}) {
  const lis = [el('li', { title: 'Move your pool shares to another wallet' }), el('li', { title: 'A Base tab' })];
  lis[0].dataset.item = 'lp-share-move'; lis[1].dataset.item = 'base-tab';
  const nodes = { roadmap: el('section'), rmVoteHow: el('p', { hidden: true }) };
  const calls = [], sent = [], reviews = [];
  let tallies = t || { 'lp-share-move': { up: '3', down: '1' }, 'base-tab': { up: '0', down: '2' } }, mine = {};
  class Contract { constructor(o) { this.id = o.id; this.functions = {
    get_tallies: async a => { calls.push(['get_tallies', a]); return { result: { tallies: a.ids.map(i => ({ item: i, open: true /* AB-049: the owner opened these */, ...(tallies[i] || {}) })) } }; },
    get_vote: async a => { calls.push(['get_vote', a]); return { result: mine[a.item] ? { value: mine[a.item] } : {} }; },
  }; } }
  const ctx = {
    console, setTimeout: () => 0, setInterval: () => 0, Promise, Number, JSON, Date, Object,
    document: { readyState: 'complete', getElementById: id => nodes[id] || null, querySelectorAll: s => (s === '#roadmap li[data-item]' ? lis : []), createElement: t => el(t) },
    Contract,
  };
  ctx.window = ctx;
  Object.assign(ctx, { AFP_VIEW: view, AFP_TEST: true, POOLS_CONFIG: votes ? { votes } : {}, VOTES_ABI: { methods: {} },
    OFFICIAL_TOKENS: { koinos: [{ sym: 'KOIN', id: '19GYjDBVXU7keLbYvMLazsGQn3GTWHjHkK', dec: 8 }] },
    AFP: { provider: {}, esc: x => String(x).replace(/[&<>"']/g, ''), get wallet() { return wallet; }, W: { busy: false }, onRefresh: [], ensureConnected: async () => true, guarded: f => f,
      review: async r => { reviews.push(r); return true; }, op: async (c, fn, args) => ({ fn, args }), send: async (ops, label) => { sent.push({ ops, label }); mine[ops[0].args.item] = ops[0].args.choice; } } });
  vm.createContext(ctx); vm.runInContext(src('js/roadmap-votes.js'), ctx);
  return { ctx, lis, nodes, calls, sent, reviews, setWallet: w => { wallet = w; } };
}
const tick = () => new Promise(r => setImmediate(r));

test('thumbs show the totals once the contract is set; nothing shows without it or outside the Roadmap view', async () => {
  const h = harness();
  await tick(); await tick();
  assert.strictEqual(h.nodes.rmVoteHow.hidden, false);
  const box = h.lis[0].children[0];
  assert.match(box.innerHTML, /data-c="1" aria-pressed="false"[^>]*>.*👍.*3<\/button>/);
  assert.match(box.innerHTML, /data-c="2"[^>]*>.*👎.*1<\/button>/);
  assert.strictEqual(JSON.stringify(h.calls[0]), JSON.stringify(['get_tallies', { ids: ['lp-share-move', 'base-tab'] }]));
  assert.ok(!h.calls.some(c => c[0] === 'get_vote'), 'no wallet: no per-wallet reads');
  for (const o of [{ votes: '' }, { view: 'pools' }]) {
    const n = harness(o); await tick(); await tick();
    assert.strictEqual(n.calls.length, 0); assert.strictEqual(n.nodes.rmVoteHow.hidden, true); assert.strictEqual(n.lis[0].children.length, 0);
  }
});

test('a vote is reviewed, then sent for the connected wallet; tapping your own thumb again takes it back', async () => {
  const h = harness({ wallet: '1AnnWalletXXXXXXXXXXXXXXXXXXXXXXX' });
  await tick(); await tick();
  await h.ctx.AFPVotesTest.vote(h.lis[1], 1);
  assert.strictEqual(h.reviews[0].title, 'Vote on the Roadmap');
  assert.deepStrictEqual(JSON.parse(JSON.stringify(h.sent[0].ops[0])), { fn: 'vote', args: { voter: '1AnnWalletXXXXXXXXXXXXXXXXXXXXXXX', item: 'base-tab', choice: 1 } });
  assert.match(h.lis[1].children[0].innerHTML, /data-c="1" aria-pressed="true"/);
  await h.ctx.AFPVotesTest.vote(h.lis[1], 1);
  assert.strictEqual(h.reviews[1].title, 'Take your vote back');
  assert.strictEqual(h.sent[1].ops[0].args.choice, 0);
  await h.ctx.AFPVotesTest.vote(h.lis[1], 2);
  assert.strictEqual(h.sent[2].ops[0].args.choice, 2);
  assert.ok(h.reviews[2].rows.some(([l, v]) => l === 'Was' && v === 'No vote') === false, 'no "Was" row when there was no vote');
});

test('a token-weighted item shows token amounts (even past 2^53 raw); an unknown token shows no thumbs', async () => {
  const KOIN = '19GYjDBVXU7keLbYvMLazsGQn3GTWHjHkK';
  const h = harness({ wallet: '1AnnWalletXXXXXXXXXXXXXXXXXXXXXXX', t: {
    'lp-share-move': { up: '12345678900000000', down: '150000000', mode: 1, token: KOIN },
    'base-tab': { up: '5', down: '0', mode: 1, token: '1SomeOtherTokenXXXXXXXXXXXXXXXXXX' } } });
  await tick(); await tick();
  const box = h.lis[0].children[0];
  assert.match(box.innerHTML, /👍.*123,456,789 KOIN<\/button>/);
  assert.match(box.innerHTML, /👎.*1\.5 KOIN<\/button>/);
  assert.strictEqual(h.lis[1].children.length, 0, 'unknown token: no thumbs');
  await h.ctx.AFPVotesTest.vote(h.lis[0], 1);
  assert.match(h.reviews[0].intro, /counts how much KOIN the wallet holds/);
  assert.strictEqual(h.sent.length, 1);
  await h.ctx.AFPVotesTest.vote(h.lis[1], 1);
  assert.strictEqual(h.sent.length, 1, 'never votes on an item weighted by an unknown token');
});

// AB-049: only items the owner opened take votes; weighted totals are labelled advisory
test('an item the owner has not opened shows no thumbs and is never voted on; a weighted total says advisory', async () => {
  const KOIN = '19GYjDBVXU7keLbYvMLazsGQn3GTWHjHkK';
  const h = harness({ wallet: '1AnnWalletXXXXXXXXXXXXXXXXXXXXXXX', t: {
    'lp-share-move': { up: '100000000', down: '0', mode: 1, token: KOIN },
    'base-tab': { up: '0', down: '0', open: false } } });
  await tick(); await tick();
  assert.strictEqual(h.lis[1].children.length, 0, 'not open: no thumbs');
  await h.ctx.AFPVotesTest.vote(h.lis[1], 1);
  assert.strictEqual(h.sent.length, 0, 'never votes on an item that is not open');
  assert.match(h.lis[0].children[0].innerHTML, /\(advisory\)/);
  assert.match(h.lis[0].children[0].innerHTML, /<small class="rmAdv">advisory<\/small>/);
  await h.ctx.AFPVotesTest.vote(h.lis[0], 1);
  assert.match(h.reviews[0].intro, /totals are advisory/);
});

test('the Owner page opens a Roadmap item with set_rule mode 0, owner checked on chain, item id checked, reviewed first', () => {
  const js = src('js/pools.js'), f = js.slice(js.indexOf('async function doVtOpen('), js.indexOf('async function doSendVotes('));
  assert.match(f, /\/\^\[a-z0-9-\]\{1,32\}\$\/\.test\(item\)/);
  assert.match(f, /get_settings\(\)\)\.result \|\| \{\}\)\.owner !== W\.address\) throw/);
  assert.match(f, /op\(vc, 'set_rule', \{ item, mode: 0 \}\)/);
  assert.ok(f.indexOf('await review(') < f.indexOf("'set_rule'"));
  assert.match(idx, /<div id="vtOpen" class="ownCard" hidden>[\s\S]*id="vtItem"[\s\S]*id="vtOpenBtn"/);
  assert.match(js, /\$\('vtOpen'\)\.hidden = !CFG\.votes;/);
});

test('an item id the contract would refuse is never sent', async () => {
  const h = harness({ wallet: '1AnnWalletXXXXXXXXXXXXXXXXXXXXXXX' });
  await tick();
  const li = el('li'); li.dataset.item = 'Bad Item';
  await h.ctx.AFPVotesTest.vote(li, 1);
  assert.strictEqual(h.sent.length, 0);
});

test('the home page loads the votes ABI and script, and the wallet knows the ABI', () => {
  assert.ok(idx.indexOf('js/votesabi.js') > 0 && idx.indexOf('js/votesabi.js') < idx.indexOf('js/roadmap-votes.js'));
  assert.ok(idx.indexOf('js/pools.js') < idx.indexOf('js/roadmap-votes.js'));
  assert.match(src('js/pools.js'), /if \(CFG\.votes && window\.VOTES_ABI\) plainAbis\[CFG\.votes\]/);
});
