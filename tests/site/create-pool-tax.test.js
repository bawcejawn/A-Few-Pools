// Create a pool (Owner page): a token with a known buy or sell tax is refused, as the launch page does; one this page
// can't judge gets a line in the review window.
const test = require('node:test');
const assert = require('node:assert');
const src = require('fs').readFileSync(require('path').join(__dirname, '../../js/pools.js'), 'utf8');
global.window = global.window || {}; require('../../js/official-tokens.js');
const ID = '1Q9o3uTa6L9XMFeUM5yfZyYuyGxn1ai2gx', KDX = '1DdERbxQte8XCwLQT8KVDyq1NJo5EGhpdg', FLOUR = '13bm6b223bAnXrUfWHSpx6u3RR2eUs1zrb';
const code = src.slice(src.indexOf('  async function taxUnknown(t) {'), src.indexOf('  async function doCreate() {'));
const ask = (t, settings = null, verified = [], fail = false) => new Function('window', 'provider', 'Contract', 'configTokens', code + ' return taxUnknown;')(
  { OFFICIAL_TOKENS: window.OFFICIAL_TOKENS, AFPLaunch: { OWNER_VERIFIED: verified, codeHex: String, readLaunchInfo: async () => { if (fail) throw new Error('down'); return { hash: 'aa', settings }; } } }, {}, null, () => [])(t);

test('a known tax is refused: from the official list, or from the token itself', async () => {
  await assert.rejects(ask({ id: FLOUR, sym: 'FLOUR' }), /FLOUR takes a tax on trades \(up to 2%\)/);
  await assert.rejects(ask({ id: ID, sym: 'NEW' }, { buy_tax_bps: 0, sell_tax_bps: 300 }), /up to 3%/);
  await assert.rejects(ask({ id: ID, sym: 'NEW' }, { buy_tax_bps: 100 }), /up to 1%/);
});
test('no tax: nothing to say; a token this page can\'t judge is named; an unread one stops the create', async () => {
  assert.equal(await ask({ id: KDX, sym: 'KOINDX' }), false);
  assert.equal(await ask({ id: ID, sym: 'NEW' }, { buy_tax_bps: 0, sell_tax_bps: 0 }), false);
  assert.equal(await ask({ id: ID, sym: 'NEW' }, null, [{ id: ID, code: 'aa', taxBps: 0 }]), false);
  assert.equal(await ask({ id: ID, sym: 'NEW' }, null, [{ id: ID, code: 'bb', taxBps: 0 }]), true, 'its code changed since it was checked');
  await assert.rejects(ask({ id: ID, sym: 'NEW' }, null, [{ id: ID, code: 'aa', taxBps: 50 }]), /up to 0\.5%/);
  assert.equal(await ask({ id: ID, sym: 'NEW' }), true);
  await assert.rejects(ask({ id: ID, sym: 'NEW' }, null, [], true), /tax is not known\. Try again/);
});
test('the create button asks about both tokens before anything is sent', () => {
  const body = src.slice(src.indexOf('  async function doCreate() {'), src.indexOf('  function afterCreate('));
  const at = body.indexOf('for (const t of [A, B]) if (await taxUnknown(t)) taxAsk.push(t.sym);');
  assert.ok(at > 0 && at < body.indexOf('await send('));
  assert.match(body, /taxAsk\.length \? `This page can't tell whether/);
});
