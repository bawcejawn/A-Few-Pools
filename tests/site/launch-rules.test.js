// User-launched pairs: token check, lock table and pair rule (js/launch-rules.js). Carl, 2026-12-06.
const test = require('node:test');
const assert = require('node:assert');
const L = require('../../js/launch-rules.js');

const ID = '1Ee4FLRyLWEhmhGZzwiRe82yXtJmq5J7yJ', KOIN = '19GYjDBVXU7keLbYvMLazsGQn3GTWHjHkK';
const GOOD = 'f1e6c0ef417fec6c44ff50baf82dc7e466b1d73f4bf4760cb63570302bd33fc4';
const settings = (o = {}) => ({ template: 'koinos-tools-launch-token/1', code_locked: true, buy_tax_bps: 0, sell_tax_bps: 0, decimals: 8, ...o });
const tpl = (o = {}, s = {}) => ({ id: ID, hash: '0x1220' + GOOD, uploadFlag: true, settings: settings(s), ...o });

test('lock table: 10,000+ none, steps down to lifetime at 1,000, under 1,000 refused', () => {
  const d = k => L.requiredLock(k).days;
  assert.strictEqual(d(10000), 0); assert.strictEqual(d(50000), 0);
  assert.strictEqual(d(9999), 90); assert.strictEqual(d(7500), 90);
  assert.strictEqual(d(7499), 180); assert.strictEqual(d(5000), 180);
  assert.strictEqual(d(4999), 365); assert.strictEqual(d(2500), 365);
  assert.strictEqual(d(2499), Infinity); assert.strictEqual(d(1000), Infinity);
  for (const bad of [999, 0, -5, NaN, 'abc', null]) assert.strictEqual(L.requiredLock(bad).ok, false, String(bad));
  assert.strictEqual(L.lockText(Infinity), 'Lifetime'); assert.strictEqual(L.lockText(0), 'No lock'); assert.strictEqual(L.lockText(90), '90 days');
});

test('the amounts are one setting each, so a new price only needs new numbers', () => {
  const s = { ...L.SETTINGS, minKoin: 500, lockSteps: [{ from: 2000, days: 0 }, { from: 500, days: Infinity }] };
  assert.strictEqual(L.requiredLock(600, s).days, Infinity);
  assert.strictEqual(L.requiredLock(2000, s).days, 0);
  assert.strictEqual(L.requiredLock(499, s).ok, false);
});

test('a locked, zero-tax template token passes and may be looped by the bot', () => {
  const r = L.checkToken(tpl());
  assert.deepStrictEqual([r.ok, r.kind, r.botOk, r.problems], [true, 'template', true, []]);
});

test('a template token with a buy tax passes up to the cap, but the bot leaves it out; a sell tax is refused', () => {
  const r = L.checkToken(tpl({}, { buy_tax_bps: 200 }));
  assert.strictEqual(r.ok, true); assert.strictEqual(r.botOk, false);
  assert.match(r.notes.join(' '), /buy 2%/);
  const hi = L.checkToken(tpl({}, { buy_tax_bps: L.SETTINGS.maxTaxBps + 1 }));
  assert.strictEqual(hi.ok, false); assert.match(hi.problems.join(' '), /tax is too high/);
  assert.strictEqual(L.checkToken(tpl({}, { sell_tax_bps: 1 })).ok, false);
});

test('refused: code not locked, upload flag off, wrong template, unreadable settings, other code, old template build', () => {
  const no = (info, re) => { const r = L.checkToken(info); assert.strictEqual(r.ok, false); assert.strictEqual(r.botOk, false); assert.match(r.problems.join(' '), re); };
  no(tpl({}, { code_locked: false }), /not locked/);
  no(tpl({ uploadFlag: false }), /upload permission flag is off/);
  no(tpl({ uploadFlag: undefined }), /upload permission flag is off/);
  no(tpl({}, { template: 'something-else/1' }), /different template/);
  no(tpl({ settings: null }), /could not be read/);
  no(tpl({}, { decimals: 40 }), /decimals/);
  no(tpl({ hash: 'ad3776a10baeca82b244292daef4217fc09071e1faa920838f1d979c9ea223dc' }), /Not made with/);
  no(tpl({ hash: 'b3d5cf8e5dfa06d774cd201e456f86ef597c1293db8a41493a7beb8c87b7de23' }), /Not made with/);
  no(tpl({ hash: '' }), /Not made with/);
  no(tpl({ id: 'not-an-address' }), /not a Koinos token address/);
});

test('blocked copycats lose even with the right code; official and owner-verified tokens pass without the template', () => {
  assert.strictEqual(L.checkToken(tpl({ blocked: 'Blocked: this is not the real KOIN.' })).ok, false);
  const off = L.checkToken({ id: KOIN, official: true });
  assert.deepStrictEqual([off.ok, off.kind, off.botOk], [true, 'official', true]);
  const CODE = 'ad3776a10baeca82b244292daef4217fc09071e1faa920838f1d979c9ea223dc';
  const list = [{ sym: 'RLE', id: ID, dec: 8, code: CODE, checked: '2026-12-06' }];
  const v = L.checkToken({ id: ID, hash: '0x1220' + CODE }, L.SETTINGS, list);
  assert.deepStrictEqual([v.ok, v.kind, v.botOk], [true, 'owner', true]);
  assert.match(v.notes[0], /Verified by A Few Pools \(2026-12-06\)/);
  // the code changed after Carl checked it (or could not be read): no label, no bot loops
  for (const hash of ['0x1220' + 'ab'.repeat(32), '', undefined]) {
    const c = L.checkToken({ id: ID, hash }, L.SETTINGS, list);
    assert.deepStrictEqual([c.ok, c.botOk], [false, false], String(hash)); assert.match(c.problems[0], /code changed/);
  }
});

test('the owner-verified list starts empty, and every entry is well formed', () => {
  assert.ok(Array.isArray(L.OWNER_VERIFIED));
  for (const t of L.OWNER_VERIFIED) {
    assert.match(t.id, /^1[1-9A-HJ-NP-Za-km-z]{25,34}$/);
    assert.ok(t.sym && Number.isInteger(t.dec) && /^\d{4}-\d{2}-\d{2}$/.test(t.checked), JSON.stringify(t));
    assert.match(t.code, /^[0-9a-f]{64}$/, 'each entry pins the code Carl checked');
  }
});

test('pairs: base must be KOIN or official, and the other side another token', () => {
  assert.strictEqual(L.checkPair(KOIN, ID, [KOIN]).ok, true);
  assert.strictEqual(L.checkPair(ID, KOIN, [KOIN]).ok, false);
  assert.strictEqual(L.checkPair(KOIN, KOIN, [KOIN]).ok, false);
  assert.strictEqual(L.checkPair(KOIN, 'x', [KOIN]).ok, false);
});

test('only the reviewed template build is trusted, and the read ABI asks for nothing but get_token_settings', () => {
  assert.deepStrictEqual([...L.TEMPLATE.code], [GOOD]);
  assert.deepStrictEqual(Object.keys(L.READ_ABI.methods), ['get_token_settings']);
  assert.strictEqual(L.READ_ABI.methods.get_token_settings.read_only, true);
  assert.strictEqual(L.READ_ABI.methods.get_token_settings.entry_point, 0x84edcfba);
});

test('readLaunchInfo reads settings only for template code, and keeps the upload flag', async () => {
  let calls = 0;
  const provider = { invokeGetContractMetadata: async () => ({ value: { hash: '0x1220' + GOOD, authorizes_upload_contract: true } }) };
  function Contract(o) { assert.strictEqual(o.abi, L.READ_ABI); this.functions = { get_token_settings: async () => { calls++; return { result: settings() }; } }; }
  const r = await L.readLaunchInfo(provider, Contract, ID);
  assert.deepStrictEqual([r.hash, r.uploadFlag, calls], [GOOD, true, 1]);
  assert.strictEqual(L.checkToken(r).ok, true);
  const other = { invokeGetContractMetadata: async () => ({ value: { hash: '0x1220' + 'a'.repeat(64) } }) };
  const r2 = await L.readLaunchInfo(other, Contract, ID);
  assert.deepStrictEqual([r2.settings, r2.uploadFlag, calls], [null, false, 1]);
});
