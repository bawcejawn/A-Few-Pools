// AB-076: free board messages can flood a listing past what the inbox reads (200 replies). The real taker's link,
// posted after the flood, must still be found: replies read the first page and then the END of the list (newest).
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const { pathToFileURL } = require('url');
globalThis.window = globalThis; globalThis.self = globalThis;
for (const f of ['vendor/long-5.3.2.js', 'vendor/koilib-10.0.0.min.js']) vm.runInThisContext(fs.readFileSync(path.join(__dirname, '../..', f), 'utf8'));
const imp = () => import(pathToFileURL(path.join(__dirname, '../../js/p2p-board.js')).href);

const now = 1765000000000, DAY = 86400000;
function board(n, real = true) {
  const flood = [];
  for (let i = 1; i <= n; i++) flood.push({ id: String(i + 100), lister: `1Spam${i}`, kind: 3, ref_id: '7', note: '?offer=AAAA', expires: String(now + DAY) });
  if (real) flood.push({ id: '100000', lister: '1RealTaker', kind: 3, ref_id: '7', note: '?offer=REAL', expires: String(now + DAY) });
  const asked = [];
  const read = async (method, args) => { asked.push(Number(args.skip)); return { result: { total: String(flood.length), listings: flood.slice(Number(args.skip), Number(args.skip) + Number(args.limit)) } }; };
  return { read, asked, flood };
}

test('AB-076 + AB-129: the real reply posted after 260 (or 2,000) spam messages is found; a flooded list is then read in full', async () => {
  const b = await imp();
  for (const n of [260, 2000]) {
    const { read, asked } = board(n);
    const box = await b.inbox({ mine: [{ id: 7n, kind: 2 }], now, read });
    assert.ok(box.list.some((m) => m.id === 100000n), `found among ${n}`);
    assert.strictEqual(box.complete, true, 'AB-129: the whole list was read');
    assert.strictEqual(asked[0], 0);
    assert.ok(asked.length <= 10 + Math.ceil((n + 1) / 20), 'the quick read, then one pass over the list');
  }
});

// AB-129 (audit 2026-12-18): a spammer's cancel moves the LAST entry (the real reply) into the middle of the list,
// where the first-page-plus-end read never looks. The inbox then reads the whole list and still finds it.
test('AB-129: a real reply moved into the unread middle by a cancel is still found', async () => {
  const b = await imp();
  const { read, flood } = board(300);
  const real = flood.pop();
  flood.splice(50, 1, real); // _drop: the last entry fills the cancelled message's slot
  const box = await b.inbox({ mine: [{ id: 7n, kind: 2 }], now, read });
  assert.ok(box.list.some((m) => m.id === 100000n));
  assert.strictEqual(box.complete, true);
});

test('AB-076 / AB-217: a list that fits is read whole, last page first (the first page before and after), and is complete', async () => {
  const b = await imp();
  const { read, asked } = board(150);
  const box = await b.inbox({ mine: [{ id: 7n, kind: 2 }], now, read });
  assert.strictEqual(box.list.length, 151);
  assert.strictEqual(box.complete, true);
  assert.deepStrictEqual(asked, [0, 140, 120, 100, 80, 60, 40, 20, 0]);
});

test('AB-076: past the page limit, open listings keep the start of the list and replies keep its end', async () => {
  const b = await imp();
  const at = [];
  const read = async (method, args) => { at.push(Number(args.skip)); return { result: { total: '1000', listings: Array.from({ length: 20 }, (_, i) => ({ id: String(Number(args.skip) + i + 1), kind: method === 'get_replies' ? 3 : 2, ref_id: '7', note: 'x', expires: String(now + DAY) })) } }; };
  const l = await b.openListings({ now, read, pages: 3, details: true });
  assert.deepStrictEqual(at, [0, 40, 20, 0]);
  assert.strictEqual(l.complete, false);
  at.length = 0;
  const r = await b.replies({ id: 7n, now, read, pages: 3, details: true });
  assert.deepStrictEqual(at, [0, 980, 960, 940]);
  assert.strictEqual(r.complete, false);
});

test('AB-129 review: a full read that fails part way keeps the quick result, marked incomplete', async () => {
  const b = await imp();
  const { read } = board(300);
  let calls = 0;
  const flaky = async (m, a) => { if (++calls > 12) throw new Error('rate limited'); return read(m, a); };
  const box = await b.inbox({ mine: [{ id: 7n, kind: 2 }], now, read: flaky });
  assert.ok(box.list.some((m) => m.id === 100000n), 'the quick read still shows the newest reply');
  assert.strictEqual(box.complete, false);
});
