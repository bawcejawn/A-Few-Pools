// The escrow page's "Listed deals" and "My listings" read one deal per listing. A listing whose deal can't be read must
// not take the readable ones down with it. This runs the page's own two click handlers, cut out of the file.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const root = path.join(__dirname, '..', '..');
const page = fs.readFileSync(path.join(root, 'js', 'escrow-page.js'), 'utf8');
const board = fs.readFileSync(path.join(root, 'js', 'p2p-board.js'), 'utf8');
// dealReader and SOME_UNREAD need no imports, so they are taken as text (the module itself needs koilib)
const from = (src, a, b) => { const i = src.indexOf(a), j = src.indexOf(b, i); assert.ok(i >= 0 && j > i, `setup: found ${a}`); return src.slice(i, j); };
const helper = board.includes('export function dealReader(') ? from(board, 'export function dealReader(', 'export async function myListings(').replace(/export /g, '') : 'const dealReader = null, SOME_UNREAD = "";';

async function click(button, { listings, bad = [], missing = [], complete = true }) {
  const body = from(page, `$('${button}').addEventListener('click', () => run(async () => {`, '\n}));').replace(/^.*?run\(async \(\) => \{/s, '');
  const said = [], out = { shown: null };
  const rows = listings.map((i) => ({ id: BigInt(i), refId: BigInt(i), lister: 'ann', kind: 1, refContract: 'E' }));
  const env = {
    $: (id) => (id === 'board-sort' ? { value: 'paid' } : {}), pickNetwork: () => 'net', escrowAddress: () => 'E', wallet: () => 'ann', provider: () => null,
    verifiedEscrow: async () => {}, verifiedBoard: async () => 'B', loadListings: async () => rows, myListings: async () => rows, KIND: { escrow: 1 },
    readDeal: async ({ id }) => { const n = Number(id); if (bad.includes(n)) throw new Error(`node trouble ${n}`); if (missing.includes(n)) throw new Error('{"error":"no deal with that number","code":1}'); return { id: n, maker: 'ann', state: 'open' }; },
    showDeals: async (d) => { out.shown = d.map((x) => x.id); }, say: (_, text) => said.push(text), state: { listingsComplete: complete }, NOT_ALL_SHOWN: 'not all', SHOW_LISTED: 30, CHECK_LISTED: 200,
  };
  const run = new Function(...Object.keys(env), `${helper}\nreturn (async () => {${body}\n})();`);
  await run(...Object.values(env)); // an error here is what the person would see instead of the list
  return { shown: out.shown, said: said.join(' | ') };
}

for (const button of ['listed-deals', 'my-listings']) {
  test(`${button}: an unreadable listing first, in the middle or last leaves the others shown, and the page says so`, async () => {
    for (const bad of [[1], [2], [3], [1, 3]]) {
      const r = await click(button, { listings: [1, 2, 3], bad });
      assert.deepEqual(r.shown, [1, 2, 3].filter((i) => !bad.includes(i)));
      assert.match(r.said, /could not be read/);
    }
  });
  test(`${button}: a listing of a deal the escrow does not have leaves the others shown`, async () => {
    assert.deepEqual((await click(button, { listings: [1, 2, 3], missing: [1] })).shown, [2, 3]);
    assert.deepEqual((await click(button, { listings: [1], missing: [1] })).shown, []);
  });
  test(`${button}: when nothing can be read the error is shown, not an empty list`, async () => {
    await assert.rejects(click(button, { listings: [1, 2], bad: [1, 2] }), /node trouble 2/);
  });
  test(`${button}: with everything readable there is no warning; with no listings it says so`, async () => {
    assert.deepEqual(await click(button, { listings: [1, 2, 3] }), { shown: [1, 2, 3], said: '' });
    const r = await click(button, { listings: [] });
    assert.deepEqual(r.shown, []);
    assert.match(r.said, /No offers are listed|no listings/);
  });
}
