// Red team 2026-12-22: the offer board's prune failed when a wallet called it. Wallets (koilib) send a plain list of
// numbers packed, and the contracts' decoder reads only unpacked ones. So no contract method may take a plain list of
// numbers: each one is wrapped in a message (as the escrow's park and the offer board's prune do).
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const ROOT = path.join(__dirname, '..', '..');
globalThis.window = globalThis; globalThis.self = globalThis;
require('../../vendor/koilib-9.4.1.min.js');

const abis = fs.readdirSync(path.join(ROOT, 'contracts')).map(c => [c, path.join(ROOT, 'contracts', c, 'build', `${c}-abi.json`)])
  .filter(([, f]) => fs.existsSync(f)).map(([c, f]) => [c, JSON.parse(fs.readFileSync(f, 'utf8'))]);
const PACKED = /^(u?int(32|64)|sint(32|64)|s?fixed(32|64)|bool|float|double)$/;

// a named choice (enum) travels as a number, so a list of them is packed too
function isEnum(abi, name) {
  let n = abi.koilib_types;
  for (const p of name.split('.')) n = n && n.nested && n.nested[p];
  return !!(n && n.values);
}
// the plain number lists reachable from a message type, as "type.field"
function numberLists(abi, name, seen = new Set()) {
  if (!name || seen.has(name)) return [];
  seen.add(name);
  const parts = name.split('.'); let n = abi.koilib_types;
  for (const p of parts) n = n && n.nested && n.nested[p];
  if (!n || !n.fields) return [];
  const pkg = parts.slice(0, -1).join('.');
  return Object.entries(n.fields).flatMap(([f, d]) => {
    const type = d.type.includes('.') ? d.type : `${pkg}.${d.type}`;
    if (PACKED.test(d.type) || isEnum(abi, type)) return d.rule === 'repeated' ? [`${name}.${f}`] : [];
    return numberLists(abi, type, seen);
  });
}

test('no contract method takes a plain list of numbers', () => {
  assert.ok(abis.length >= 5, abis.map(a => a[0]).join());
  for (const [c, abi] of abis) for (const [m, d] of Object.entries(abi.methods)) assert.deepStrictEqual(numberLists(abi, d.argument), [], `${c}.${m}`);
});

test('the check sees plain lists of numbers and of named choices, also inside other messages', () => {
  const abi = { koilib_types: { nested: { x: { nested: {
    kind: { values: { a: 0, b: 1 } }, inner: { fields: { n: { rule: 'repeated', type: 'uint64', id: 1 } } },
    args: { fields: { one: { type: 'kind', id: 1 }, many: { rule: 'repeated', type: 'kind', id: 2 }, in: { type: 'inner', id: 3 }, name: { rule: 'repeated', type: 'string', id: 4 } } } } } } } };
  assert.deepStrictEqual(numberLists(abi, 'x.args'), ['x.args.many', 'x.inner.n']);
});

test('prune: what a wallet sends is one wrapped id after another', async () => {
  const abi = abis.find(a => a[0] === 'offers')[1];
  const b = await new globalThis.Serializer(abi.koilib_types).serialize({ ids: [{ id: '1' }, { id: '300' }] }, 'offers.prune_arguments');
  assert.strictEqual(Buffer.from(b).toString('hex'), '0a0208010a0308ac02'); // the same bytes contracts/offers' spec decodes
});
