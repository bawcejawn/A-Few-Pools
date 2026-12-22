// AB-217: while a page reads the board, one transaction by a spam wallet can cancel its own message in a part that was
// already read and post a new one. The total stays the same and the last entry (the real reply) moves into the gap
// (Offers.ts _drop). Reading front to back then missed the reply and still said "complete". The list is now read from
// its end to its start: an entry only ever moves down, towards the part not read yet.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const { pathToFileURL } = require('url');
globalThis.window = globalThis; globalThis.self = globalThis;
for (const f of ['vendor/long-5.3.2.js', 'vendor/koilib-10.0.0.min.js']) vm.runInThisContext(fs.readFileSync(path.join(__dirname, '../..', f), 'utf8'));
const imp = () => import(pathToFileURL(path.join(__dirname, '../../js/p2p-board.js')).href);

const now = 1765000000000, DAY = 86400000, REAL = 100000n;
function board(n, kind = 3) {
  const entry = (id, note = 'spam') => ({ id: String(id), lister: '1Spam', kind, ref_id: '7', note, expires: String(now + DAY) });
  const list = Array.from({ length: n }, (_, i) => entry(i + 101));
  list.push(entry(REAL, '?offer=REAL'));
  let next = 200000;
  return {
    list,
    post: () => list.push(entry(next++)),
    // Offers.ts _drop: the last entry fills the gap (the spammer can't cancel the real one)
    cancel: (at) => { if (!list.length || BigInt(list[at].id) === REAL) return; const last = list.pop(); if (at < list.length) list[at] = last; },
    page: (args) => ({ result: { total: String(list.length), listings: list.slice(Number(args.skip), Number(args.skip) + Number(args.limit)) } }),
  };
}
const mine = [{ id: 7n, kind: 2 }];
const has = (l) => l.some((m) => m.id === REAL);

test('AB-217: cancel + post after any one page read never hides the real reply (61 and 301 replies)', async () => {
  const b = await imp();
  for (const n of [60, 300]) {
    for (let when = 1; when <= Math.ceil((n + 1) / 20) + 1; when++) {
      for (const at of [0, 5, 25, n - 1]) {
        const x = board(n);
        let reads = 0;
        const read = async (m, a) => { const r = x.page(a); if (++reads === when) { x.cancel(at); x.post(); } return r; };
        const box = await b.inbox({ mine, now, read });
        assert.ok(has(box.list), `n ${n}, after read ${when}, cancel at ${at}`);
      }
    }
  }
});

test('AB-217: the paid listings are read the same way', async () => {
  const b = await imp();
  const x = board(60, 2);
  let reads = 0;
  const read = async (m, a) => { const r = x.page(a); if (++reads === 1) { x.cancel(5); x.post(); } return r; };
  assert.ok(has(await b.openListings({ now, read })));
});

test('AB-217: random cancels and posts between every two reads never hide it', async () => {
  const b = await imp();
  let seed = 217;
  const rnd = (n) => { seed = (seed * 1103515245 + 12345) % 2147483648; return Math.floor((seed / 2147483648) * n); };
  for (let round = 0; round < 300; round++) {
    const x = board(20 + rnd(200));
    const read = async (m, a) => {
      const r = x.page(a);
      for (let k = rnd(6); k > 0; k--) { if (rnd(2)) x.cancel(rnd(x.list.length)); else x.post(); }
      return r;
    };
    const box = await b.inbox({ mine, now, read });
    assert.ok(has(box.list), 'round ' + round);
  }
});

test('AB-217: a changed total or a short page still means "not all shown"', async () => {
  const b = await imp();
  const x = board(60);
  let reads = 0;
  const grew = await b.inbox({ mine, now, read: async (m, a) => { const r = x.page(a); if (++reads === 1) x.post(); return r; } });
  assert.strictEqual(grew.complete, false);
  const y = board(60);
  const short = await b.inbox({ mine, now, read: async (m, a) => { const r = y.page(a); if (Number(a.skip) === 20) r.result.listings = r.result.listings.slice(0, 7); return r; } });
  assert.strictEqual(short.complete, false);
  const z = board(60);
  assert.strictEqual((await b.inbox({ mine, now, read: async (m, a) => z.page(a) })).complete, true);
});
