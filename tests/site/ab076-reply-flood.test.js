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

test('AB-076: the real reply posted after 260 (or 2,000) spam messages is found; the inbox still says it is incomplete', async () => {
  const b = await imp();
  for (const n of [260, 2000]) {
    const { read, asked } = board(n);
    const box = await b.inbox({ mine: [{ id: 7n, kind: 2 }], now, read });
    assert.ok(box.list.some((m) => m.id === 100000n), `found among ${n}`);
    assert.strictEqual(box.complete, false, 'not everything was read: the page says so');
    assert.ok(asked.length <= 10, 'still at most 10 reads per listing');
    assert.strictEqual(asked[0], 0);
    assert.strictEqual(asked[asked.length - 1], n + 1 - 20, 'the last read is the end of the list');
  }
});

test('AB-076: a list that fits is read from the start, whole, and is complete', async () => {
  const b = await imp();
  const { read, asked } = board(150);
  const box = await b.inbox({ mine: [{ id: 7n, kind: 2 }], now, read });
  assert.strictEqual(box.list.length, 151);
  assert.strictEqual(box.complete, true);
  assert.deepStrictEqual(asked, [0, 20, 40, 60, 80, 100, 120, 140]);
});

test('AB-076: open listings (not replies) are still read from the start', async () => {
  const src = fs.readFileSync(path.join(__dirname, '../../js/p2p-board.js'), 'utf8');
  assert.match(src, /readOpenList\(read, 'get_replies', \{ id: String\(want\) \}, now, pages, true\)/);
  assert.match(src, /readOpenList\(read, 'get_listings', \{\}, now, pages\)/);
});
