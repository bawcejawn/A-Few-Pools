// Contract viewer (contract.html, Carl 2026-12-04): a plain-words, READ-ONLY look at any Koinos contract, opened from
// the This week page. Functions from the contract's ABI, one-tap look-ups (read-only functions only) and its recent
// transactions decoded. No wallet and no signing on this page.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const V = require('../../js/contract-view.js');
const ROOT = path.join(__dirname, '..', '..');
const src = f => fs.readFileSync(path.join(ROOT, f), 'utf8');

test('ABI in either spelling is read; junk names and entry points dropped', () => {
  const a = V.normalizeAbi({ methods: {
    transfer: { 'entry-point': '0x27f576ca', 'read-only': false },
    balance_of: { entry_point: 1550980247, read_only: true },
    get_config: { 'entry-point': '0x1', 'read-only': true },
    '<img>': { entry_point: 1 }, bad: { 'entry-point': 'zz' }, nul: null,
  } });
  assert.deepStrictEqual(Object.keys(a.methods), ['transfer', 'balance_of', 'get_config']);
  assert.strictEqual(a.methods.transfer.entry_point, 0x27f576ca);
  assert.strictEqual(a.methods.transfer.read_only, false);
  assert.strictEqual(a.methods.get_config.read_only, true);
  assert.deepStrictEqual(V.normalizeAbi(null).methods, {});
});

test('functions in plain words: look-ups first, actions say they need a signature', () => {
  const f = V.functionsOf({ methods: { transfer: { entry_point: 1 }, get_settings: { entry_point: 2, read_only: true }, save_basket: { entry_point: 3 }, balance_of: { entry_point: 4, read_only: true } } });
  assert.deepStrictEqual(f.map(x => [x.n, x.ro]), [['balance_of', true], ['get_settings', true], ['save_basket', false], ['transfer', false]]);
  assert.strictEqual(f.find(x => x.n === 'get_settings').title, 'Look up settings');
  assert.match(f.find(x => x.n === 'transfer').what, /^Sends tokens.*Needs a wallet signature\.$/);
  assert.match(f.find(x => x.n === 'save_basket').what, /Needs a wallet signature/);
  assert.match(f.find(x => x.n === 'balance_of').what, /changes nothing/);
  assert.doesNotMatch(V.describe('approve_sponsor', false), /spend tokens/);
});

test('summaries stay short and shorten addresses', () => {
  assert.strictEqual(V.summarize({ owner: '1AWBxG97KSXZmeYKRTX8LnCRY9g3R8wjSU', fee_bps: 30 }), 'owner 1AWBx…wjSU, fee bps 30');
  assert.strictEqual(V.summarize({ list: [1, 2], o: { a: 1 } }), 'list [2 items], o {…}');
  assert.ok(V.summarize({ a: 'x'.repeat(500) }).length <= 161);
  assert.strictEqual(V.summarize(null), '');
});

test('page: read-only (no wallet, no signing), escaped, only the hosts it needs', () => {
  const s = src('js/contract-view.js'), h = src('contract.html');
  for (const bad of ['Signer', 'kondor', 'signTransaction', 'sendTransaction', 'WalletConnect', 'signer']) assert.ok(!s.includes(bad), 'no signing: ' + bad);
  assert.ok(!/vendor\/(kondor|walletconnect)/.test(h), 'no wallet libraries on this page');
  assert.match(s, /if \(!f \|\| !f\.ro\) return; \/\/ look-ups only/);
  assert.match(s, /\$\{f\.ro \? `<button class="cvTry"/, 'Try it only on look-ups');
  for (const k of ['a.what', 'a.safe', 'a.how', 'f.title', 'f.n', 'f.what', 'args', 'label']) assert.ok(s.includes('esc(' + k + ')'), 'esc(' + k + ')');
  assert.match(s, /esc\(V\.humanize\(name\)\)/);
  // the ABI is the deployer's text: no library that builds code from it, and no 'unsafe-eval' (security review 2026-12-04)
  assert.match(h, /script-src 'self';/);
  assert.ok(!h.includes('unsafe-eval'), 'no unsafe-eval');
  assert.ok(!/koilib|protobuf/i.test(h.replace(/<!--[\s\S]*?-->/g, '')), 'no koilib/protobufjs on this page');
  for (const bad of ['new Function', 'eval(', 'window.Contract', 'window.Provider']) assert.ok(!s.includes(bad), 'not in viewer: ' + bad);
  // Try it only calls read_contract, and only for read-only functions
  assert.match(s, /if \(!m \|\| !m\.read_only\) \{ out\.textContent = ''; return; \}/);
  assert.strictEqual((s.match(/chain\.read_contract/g) || []).length, 1);
  assert.ok(!/submit_transaction|transaction_store\.submit|chain\.submit/.test(s), 'never submits');
  assert.match(h, /connect-src 'self' https:\/\/api\.koinos\.io https:\/\/api\.koinosblocks\.com https:\/\/raw\.githubusercontent\.com;/);
  assert.ok(!/<script src="https?:/.test(h), 'no outside scripts');
  assert.ok(h.indexOf('js/market-note.js') < h.indexOf('js/contract-view.js'));
  assert.ok(src('js/market-note.js').includes('class="kwOpen" href="contract.html?a=${encodeURIComponent(id)}">Open</a>'), 'Open button on This week');
});

// ---- the decoder: hand-made protobuf bytes, ABI used only as data ----
const enc = {
  vint(n) { n = BigInt(n); const o = []; do { let b = Number(n & 127n); n >>= 7n; if (n) b |= 128; o.push(b); } while (n); return o; },
  key(f, w) { return enc.vint((f << 3) | w); },
  len(f, bytes) { return [...enc.key(f, 2), ...enc.vint(bytes.length), ...bytes]; },
  num(f, n) { return [...enc.key(f, 0), ...enc.vint(n)]; },
};
const ADDR = '1AWBxG97KSXZmeYKRTX8LnCRY9g3R8wjSU';
const addrBytes = s => { let n = 0n; for (const c of s) n = n * 58n + BigInt('123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz'.indexOf(c)); const o = []; while (n > 0n) { o.unshift(Number(n & 255n)); n >>= 8n; } for (const c of s) { if (c !== '1') break; o.unshift(0); } return o; };
const TYPES = { nested: { tok: { nested: {
  transfer_args: { fields: { from: { type: 'bytes', id: 1, options: { '(koinos.btype)': 'ADDRESS' } }, to: { type: 'bytes', id: 2, options: { '(koinos.btype)': 'ADDRESS' } }, value: { type: 'uint64', id: 3 }, memo: { type: 'string', id: 4 }, side: { type: 'side', id: 5 }, tags: { type: 'string', id: 6, rule: 'repeated' }, inner: { type: 'inner', id: 7 } } },
  inner: { fields: { ok: { type: 'bool', id: 1 }, delta: { type: 'sint64', id: 2 } } },
  side: { values: { BUY: 0, SELL: 1 } },
} } } };

test('decoder: addresses, numbers, text, enums, lists and nested messages by the ABI\'s names', () => {
  const b = Uint8Array.from([...enc.len(1, addrBytes(ADDR)), ...enc.len(2, addrBytes(ADDR)), ...enc.num(3, 123456789012n), ...enc.len(4, [...Buffer.from('hi')]),
    ...enc.num(5, 1), ...enc.len(6, [...Buffer.from('a')]), ...enc.len(6, [...Buffer.from('b')]), ...enc.len(7, [...enc.num(1, 1), ...enc.num(2, 3)])]);
  assert.strictEqual(addrBytes(ADDR).length, 25);
  const d = V.decode(b, TYPES, 'tok.transfer_args');
  assert.deepStrictEqual(d, { from: ADDR, to: ADDR, value: '123456789012', memo: 'hi', side: 'SELL', tags: ['a', 'b'], inner: { ok: true, delta: '-2' } });
  assert.strictEqual(V.b58(Uint8Array.from(addrBytes(ADDR))), ADDR);
  assert.deepStrictEqual(V.decode(V.fromB64(Buffer.from(b).toString('base64url')), TYPES, 'tok.transfer_args'), d, 'base64url in');
});

test('decoder: no ABI types still gives a best-effort reading; broken bytes throw instead of looping', () => {
  const b = Uint8Array.from([...enc.len(1, addrBytes(ADDR)), ...enc.num(2, 42), ...enc.len(3, [...Buffer.from('koin')])]);
  assert.deepStrictEqual(V.decode(b, null, ''), { field_1: ADDR, field_2: '42', field_3: 'koin' });
  assert.throws(() => V.decode(Uint8Array.from([0x0a, 0x05, 1]), null, ''), /bad length/);
  assert.throws(() => V.decode(Uint8Array.from([0x08, 0xff, 0xff]), null, ''), /bad varint/);
  assert.throws(() => V.decode(Uint8Array.from([0x0b]), null, ''), /wire type/);
});

test('hostile ABI: code in type or function names is never run, odd names are dropped', () => {
  let ran = false; globalThis.__pwn = () => { ran = true; };
  const evil = 'x;globalThis.__pwn();//';
  const types = { nested: { [evil]: { fields: { [evil]: { type: evil, id: 1 } } }, a: { nested: { b: { fields: { ['__proto__']: { type: 'string', id: 1 }, [evil]: { type: 'string', id: 2 }, ok: { type: evil, id: 3 } } } } } } };
  const b = Uint8Array.from([...enc.len(1, [...Buffer.from('x')]), ...enc.len(2, [...Buffer.from('y')]), ...enc.len(3, [...Buffer.from('z')])]);
  const d = V.decode(b, types, 'a.b');
  assert.strictEqual(ran, false);
  assert.strictEqual(Object.getPrototypeOf(d), Object.prototype, 'prototype untouched');
  assert.deepStrictEqual(Object.keys(d).sort(), ['field_1', 'field_2', 'ok']);
  assert.strictEqual(V.findType(types, evil, ''), null);
  assert.strictEqual(V.findType(types, '__proto__', ''), null);
  const a = V.normalizeAbi({ methods: { __proto__x: { entry_point: 1, argument: evil, return: 'a.b' }, constructor: { entry_point: 2 } }, events: { [evil]: { argument: 'a.b' }, 'tok.ev': { argument: evil }, 'tok.good': { argument: 'a.b' } }, koilib_types: types });
  assert.deepStrictEqual(Object.keys(a.methods), ['__proto__x']);
  assert.strictEqual(a.methods.__proto__x.argument, '', 'bad type name dropped');
  assert.strictEqual(a.methods.__proto__x.return, 'a.b');
  assert.deepStrictEqual(Object.keys(a.events), ['tok.good']);
  delete globalThis.__pwn;
});

test('decoder: signed and fixed numbers, floats, packed lists and negative enums read right (review 2)', () => {
  const T = { nested: { n: { nested: {
    m: { fields: { a: { type: 'int64', id: 1 }, b: { type: 'int32', id: 2 }, c: { type: 'sfixed32', id: 3 }, d: { type: 'sfixed64', id: 4 }, e: { type: 'double', id: 5 }, f: { type: 'uint64', id: 6, rule: 'repeated' }, g: { type: 'k', id: 7 }, h: { type: 'bytes', id: 8, options: { '(koinos.btype)': 'ADDRESS' } } } },
    k: { values: { NEG: -1, ZERO: 0, HUGE: '99999999999999999999999' } },
  } } } };
  const dbl = Buffer.alloc(8); dbl.writeDoubleLE(1.5);
  const b = Uint8Array.from([...enc.num(1, (1n << 64n) - 5n), ...enc.num(2, (1n << 64n) - 1n), ...enc.key(3, 5), 0xfe, 0xff, 0xff, 0xff, ...enc.key(4, 1), 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff,
    ...enc.key(5, 1), ...dbl, ...enc.len(6, [...enc.vint(1), ...enc.vint(300), ...enc.vint(2)]), ...enc.num(7, (1n << 64n) - 1n), ...enc.len(8, new Array(200).fill(7))]);
  const d = V.decode(b, T, 'n.m');
  assert.deepStrictEqual(d, { a: '-5', b: '-1', c: '-2', d: '-1', e: '1.5', f: ['1', '300', '2'], g: 'NEG', h: '200 bytes' });
});

test('hostile ABI: a field descriptor cannot swap in its own name', () => {
  const T = { nested: { m: { fields: { ok: { type: 'string', id: 1, n: '__proto__' } } } } };
  const d = V.decode(Uint8Array.from(enc.len(1, [...Buffer.from('x')])), T, 'm');
  assert.deepStrictEqual(d, { ok: 'x' });
  assert.strictEqual(Object.getPrototypeOf(d), Object.prototype);
  // text that flips direction is stripped so it cannot disguise an address
  assert.deepStrictEqual(V.decode(Uint8Array.from(enc.len(1, [...Buffer.from('a\u202Eb')])), null, ''), { field_1: 'ab' });
});

test('phone app: This week and the Contract viewer have a slot in the More sheet (Carl 2026-12-04: web features get an app slot)', () => {
  const a = src('js/app.js');
  assert.match(a, /\['market\.html', 'This week', '[^']+', I\.week\]/);
  assert.match(a, /\['contract\.html', 'Contract viewer', '[^']+', I\.code\]/);
  for (const f of ['market.html', 'contract.html']) assert.ok(src(f).includes('<script src="js/app.js?v='), f + ' loads the app shell');
});
