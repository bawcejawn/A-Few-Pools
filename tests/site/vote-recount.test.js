// A vote weighted by a token counts each wallet's balance as it was when that wallet voted. Before a result is used, the
// Owner page counts every voter's balance as it is now (js/vote-recount.js). Read-only; nothing is sent.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const src = f => fs.readFileSync(path.join(__dirname, '../..', f), 'utf8');
const R = require('../../js/vote-recount.js');
const KOIN = '19GYjDBVXU7keLbYvMLazsGQn3GTWHjHkK', ID = 'VOTES', ITEM = 'new-thing';

// a small Votes contract + chain history: at most 50 history entries a page, whatever is asked (as api.koinos.io)
function chain({ mode = 1 } = {}) {
  const h = [], vote = {}, bal = {}, reads = [], asked = [], s = { used: {}, asked, hide: new Set(), h, vote, bal, reads, skipTally: 0 };
  const put = (name, args, source = ID) => h.push({ seq_num: String(h.length), trx: { receipt: { events: [{ source, name, data: args }] } } });
  s.put = put;
  s.cast = (w, c, item = ITEM) => { const k = item + '/' + w; if (c) vote[k] = { value: c, weight: String(mode ? bal[w] || 0 : 1) }; else delete vote[k]; put('votes.vote_event', { voter: w, item, choice: c }); };
  const used = s.used; // how many entries each wallet's own history has
  s.move = (a, b, n) => { bal[a] -= n; bal[b] = (bal[b] || 0) + n; for (const w of [a, b]) used[w] = (used[w] || 0) + 1; };
  s.api = {
    id: ID, item: ITEM,
    head: async () => 500, historyAt: async () => 500, wait: async () => {},
    call: async (m, p) => { assert.strictEqual(m, 'account_history.get_account_history'); if (p.address !== ID) return { values: s.seen ? s.seen(p.address) : [{ seq_num: String(used[p.address] || 0) }] }; return { values: h.filter(v => Number(v.seq_num) >= Number(p.seq_num) && !s.hide.has(v)).slice(0, 50) }; },
    decode: async e => ({ args: e.data }),
    tally: async () => {
      const t = { item: ITEM, mode, token: mode ? KOIN : '', open: true, up: 0n, down: 0n, voters: 0 };
      for (const [k, v] of Object.entries(vote)) if (k.startsWith(ITEM + '/')) { t[v.value === 1 ? 'up' : 'down'] += BigInt(v.weight); t.voters++; }
      return { ...t, up: String(t.up), down: String(t.down) };
    },
    vote: async w => { asked.push(w); return vote[ITEM + '/' + w] || {}; },
    balance: async (token, w) => { assert.strictEqual(token, KOIN); reads.push(w); if (s.onRead) s.onRead(w); return String(bal[w] || 0); },
  };
  return s;
}

test('the same coins moved through many wallets count once, where they are now', async () => {
  const c = chain();
  c.bal.honest = 1000; c.cast('honest', 2);
  c.bal.w0 = 100;
  for (let i = 0; i < 20; i++) { c.cast('w' + i, 1); c.move('w' + i, 'w' + (i + 1), 100); }
  c.move('w20', 'w19', 100);
  const r = await R.count(c.api);
  assert.deepStrictEqual([r.was.up, r.was.down], [2000n, 1000n], 'what the contract says before a recount');
  assert.strictEqual(r.complete, true); assert.deepStrictEqual([r.up, r.down], [100n, 1000n]);
  assert.strictEqual(r.voters, 21); assert.strictEqual(r.holding, 2); assert.strictEqual(r.changed, 19);
});
test('every page of a long history is read, and only this contract and this item count', async () => {
  const c = chain();
  for (let i = 0; i < 130; i++) { c.bal['v' + i] = 2; c.cast('v' + i, 1 + (i % 2)); c.cast('v' + i, 1, 'other-item'); }
  c.put('votes.vote_event', { voter: 'fake', item: ITEM, choice: 1 }, 'OTHER');
  c.put('votes.rule_event', { voter: 'fake2', item: ITEM }); c.cast('else', 1, 'other-item');
  c.cast('v0', 0); c.cast('v1', 1); // taken back, changed
  const r = await R.count(c.api);
  assert.strictEqual(r.complete, true); assert.strictEqual(r.voters, 129); assert.deepStrictEqual([r.up, r.down], [130n, 128n]);
  assert.ok(!c.reads.includes('v0'), 'took the vote back'); assert.strictEqual(c.asked.length, 130, 'nobody from another contract, item or event is looked up');
});
test('a result with a voter missing, or that changed meanwhile, is never called complete', async () => {
  const c = chain();
  for (const w of ['a', 'b', 'c']) { c.bal[w] = 5; c.cast(w, 1); }
  c.hide.add(c.h[1]);
  assert.strictEqual((await R.count(c.api)).complete, false, 'the node left out one entry');
  c.hide.clear(); assert.strictEqual((await R.count(c.api)).complete, true);
  let n = 0; c.onRead = () => { n++; c.bal['d' + n] = 7; c.cast('d' + n, 2); };
  assert.strictEqual((await R.count(c.api)).complete, false, 'people kept voting during the count'); c.onRead = null;
  let calls = 0; const loop = { ...c.api, call: async () => { calls++; return { values: [{ seq_num: '3' }] }; } };
  assert.strictEqual((await R.count(loop)).complete, false, 'nobody found'); assert.strictEqual(calls, 6, 'a node that repeats itself does not run on');
});
test('coins that move while balances are read are never counted twice', async () => {
  const c = chain(), N = 24;
  c.bal.w0 = 100; for (let i = 0; i < N; i++) { c.cast('w' + i, 1); c.move('w' + i, 'w' + (i + 1), 100); }
  c.move('w' + N, 'w0', 100);
  // the coins are always in the wallet that is read next
  let at = 'w0'; c.onRead = w => { if (w !== at) { c.move(at, w, 100); at = w; } };
  const r = await R.count(c.api);
  assert.strictEqual(r.complete, false, 'up ' + r.up); assert.ok(r.moving > 0);
  c.onRead = null; const calm = await R.count(c.api);
  assert.strictEqual(calm.complete, true); assert.strictEqual(calm.up, 100n); assert.strictEqual(calm.holding, 1);
});
test('a history that is behind, stuck or empty is never proof that nothing moved', async () => {
  const c = chain(), N = 20;
  c.bal.w0 = 100; for (let i = 0; i < N; i++) { c.cast('w' + i, 1); c.move('w' + i, 'w' + (i + 1), 100); }
  c.move('w' + N, 'w0', 100);
  let at = 'w0'; c.onRead = w => { if (w !== at) { c.move(at, w, 100); at = w; } };
  // the history shows the moves only once it has caught up
  let old = { ...c.used }, h = 490, waits = 0; c.seen = a => [{ seq_num: String((h >= 500 ? c.used : old)[a] || 0) }];
  const slow = { ...c.api, historyAt: async () => h, wait: async () => { waits++; h += 5; } };
  slow.tally = async () => { h = 490; old = { ...c.used }; return c.api.tally(); }; // behind again at every try
  const r = await R.count(slow); assert.strictEqual(r.complete, false); assert.ok(r.moving > 0); assert.strictEqual(waits, 6);
  await assert.rejects(R.count({ ...c.api, historyAt: async () => 499 }), /history is behind/, 'stuck');
  await assert.rejects(R.count({ ...c.api, head: async () => undefined }), /history is behind/, 'no newest block');
  // the newest block is read after the last balance, or a move in between would be missed
  const order = [], d = chain(); d.bal.a = 1; d.cast('a', 1); d.onRead = () => order.push('balance');
  await R.count({ ...d.api, head: async () => { order.push('head'); return 500; } }); assert.deepStrictEqual(order, ['balance', 'head']);
  c.seen = () => []; await assert.rejects(R.count(c.api), /history of a voting wallet could not be read/);
});
test('a wallet used once during the count: counted again by itself, and then right', async () => {
  const c = chain(); c.bal.a = 5; c.bal.b = 7; c.cast('a', 1); c.cast('b', 2);
  c.onRead = () => { c.onRead = null; c.move('a', 'b', 5); };
  const r = await R.count(c.api);
  assert.deepStrictEqual([r.complete, r.up, r.down], [true, 0n, 12n]);
});
test('one wallet one vote: the contract total stands and no balance is read; a failed read is an error, not a zero', async () => {
  const c = chain({ mode: 0 });
  c.cast('a', 1); c.cast('b', 2); c.cast('c', 1);
  const r = await R.count(c.api);
  assert.deepStrictEqual([r.up, r.down, r.complete], [2n, 1n, true]); assert.strictEqual(c.reads.length, 0);
  const d = chain(); d.bal.a = 5; d.cast('a', 1);
  await assert.rejects(R.count({ ...d.api, balance: async () => { throw new Error('node down'); } }), /node down/);
  await assert.rejects(R.count({ ...d.api, balance: async () => undefined }), /balance/);
});
test('the words: true count first, an incomplete one says not to use it, one-wallet votes say empty wallets count', () => {
  const tok = { sym: 'KOIN', dec: 8 }, base = { mode: 1, up: 100n * 10n ** 8n, down: 1000n * 10n ** 8n, was: { up: 2000n * 10n ** 8n, down: 1000n * 10n ** 8n }, voters: 21, changed: 19, holding: 2, moving: 0, complete: true, open: true };
  assert.match(R.words(base, tok), /^Counted now: 100 KOIN up, 1,000 KOIN down, from 21 wallets \(still holding KOIN now: 2\)\. .*2,000 KOIN up/);
  const bad = R.words({ ...base, complete: false }, tok);
  assert.match(bad, /^Do not use this result/); assert.match(bad, /If this keeps happening, do not use/);
  assert.match(R.words({ ...base, complete: false, moving: 1 }, tok), /1 voting wallet was in use during the count/); assert.ok(!/100 KOIN/.test(bad.replace(/,/g, '')), 'no numbers to use by mistake');
  assert.match(R.words({ ...base, mode: 0, up: 50n, down: 3n, voters: 53 }, null), /^50 up, 3 down, .*empty wallets count too/i);
  assert.match(R.words({ ...base, open: false, voters: 0 }, tok), /not open/);
});
test('the pages: the button is on the Owner page, the Roadmap says what a count is worth', () => {
  const html = src('index.html'), js = src('js/vote-recount.js');
  const card = html.slice(html.indexOf('id="vtOpen"'), html.indexOf('</div>\n          <p class="status ownNone"'));
  assert.match(card, /id="vtCheckBtn"/); assert.match(card, /id="vtCheckOut"[^>]*role="status"/); assert.match(card, /empty wallets count too/i);
  assert.match(html, /<script src="js\/vote-recount\.js\?v=\d+"><\/script>/);
  assert.match(html.match(/id="rmVoteHow"[^>]*>([^<]*)/)[1], /empty wallets count too/i);
  assert.ok(!/A\.provider\.call|provider: A\.provider/.test(js), 'the whole count uses one node');
  assert.ok(!/\bsend\(|\.op\(|signTransaction|sendTransaction/.test(js), 'it only reads');
  assert.match(src('js/roadmap-votes.js'), /not recounted/);
});
