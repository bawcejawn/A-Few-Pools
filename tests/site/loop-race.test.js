// scripts/loop-race.mjs (W6, 2026-12-15): the read-only report of our loop bot vs the other loop bot. Its decoders
// and the race count are tested on fixed data here (the script itself only reads public nodes).
import test from 'node:test';
import assert from 'node:assert';
import { base58, pb, decodeSwap, decodeTransfer, txRow, summarize, ACTORS, ROUTER, KOIN } from '../../scripts/loop-race.mjs';

const addrBytes = a => { // base58 decode for the test only
  const B = '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz'; let n = 0n;
  for (const c of a) n = n * 58n + BigInt(B.indexOf(c));
  const out = []; while (n > 0n) { out.unshift(Number(n & 255n)); n >>= 8n; }
  for (const c of a) { if (c === '1') out.unshift(0); else break; }
  return Uint8Array.from(out);
};
const varint = v => { const o = []; v = BigInt(v); while (v >= 128n) { o.push(Number(v & 127n) | 128); v >>= 7n; } o.push(Number(v)); return o; };
const field = (f, bytes) => [...varint((f << 3) | 2), ...varint(bytes.length), ...bytes];
const b64 = a => Buffer.from(Uint8Array.from(a)).toString('base64');

test('base58 round-trips a Koinos address; pb reads varints, bytes and repeated fields', () => {
  assert.strictEqual(base58(addrBytes(ACTORS.ours)), ACTORS.ours);
  const d = pb(Uint8Array.from([...varint(8), ...varint(300), ...field(5, [...Buffer.from('a')]), ...field(5, [...Buffer.from('b')])]));
  assert.strictEqual(d[1], 300n);
  assert.deepStrictEqual(d[5].map(u => Buffer.from(u).toString()), ['a', 'b']);
});

test('swap_tokens_in arguments and token transfer events decode', () => {
  const args = b64([...field(1, addrBytes(ACTORS.ours)), ...field(2, addrBytes(ACTORS.ours)), ...varint((3 << 3) | 0), ...varint(150000000n), ...varint((4 << 3) | 0), ...varint(150000001n), ...field(5, [...Buffer.from(KOIN)]), ...field(5, [...Buffer.from('1X')]), ...field(5, [...Buffer.from(KOIN)])]);
  assert.deepStrictEqual(decodeSwap(args), { amountIn: 150000000n, path: [KOIN, '1X', KOIN] });
  const tr = b64([...field(1, addrBytes(ACTORS.other)), ...field(2, addrBytes(ACTORS.ours)), ...varint((3 << 3) | 0), ...varint(5n)]);
  assert.deepStrictEqual(decodeTransfer(tr), { from: ACTORS.other, to: ACTORS.ours, value: 5n });
});

test('txRow counts loops, start tokens, the actor\'s net KOIN, pools and mana', () => {
  const swap = path => ({ call_contract: { contract_id: ROUTER, entry_point: 2335548678, args: b64(path.flatMap(t => field(5, [...Buffer.from(t)]))) } });
  const tr = (from, to, v) => ({ name: 'token.transfer_event', source: KOIN, data: b64([...field(1, addrBytes(from)), ...field(2, addrBytes(to)), ...varint(24), ...varint(v)]) });
  const row = txRow(ACTORS.ours, {
    transaction: { id: '0xa', operations: [swap([KOIN, '1X', KOIN]), swap(['1D', '1Y', '1D']), swap([KOIN, '1X'])] },
    receipt: { rc_used: '600000000', events: [tr(ACTORS.ours, ACTORS.other, 100), tr(ACTORS.other, ACTORS.ours, 130), { name: 'core.sync_event', source: '1PoolA', data: '' }] },
  });
  assert.strictEqual(row.swaps, 3);
  assert.strictEqual(row.loops, 2, 'a one-way swap is not a loop');
  assert.deepStrictEqual(row.starts, [KOIN, '1D']);
  assert.strictEqual(row.net[KOIN], 30n);
  assert.deepStrictEqual(row.pools, ['1PoolA']);
  assert.strictEqual(row.mana, 6);
});

test('races: same pool within 3 blocks, first by height then by place in the block; silences over 6 h', () => {
  const r = (h, pos, pools, t) => ({ id: 'x' + h + pos, height: h, pos, pools, time: t, loops: 1, starts: [], net: {}, mana: 1 });
  const T = Date.UTC(2026, 11, 13);
  const rep = summarize({
    ours: [r(100, 1, ['P'], T), r(200, 0, ['Q'], T + 7 * 3600e3)],
    other: [r(100, 0, ['P'], T), r(150, 0, ['P'], T + 1000), r(202, 0, ['Q'], T + 7 * 3600e3)],
  });
  assert.deepStrictEqual(rep.raceWins, { ours: 1, other: 1 });
  assert.strictEqual(rep.races.length, 2);
  assert.strictEqual(rep.silences.ours.length, 1);
  assert.strictEqual(rep.silences.other.length, 1);
});
