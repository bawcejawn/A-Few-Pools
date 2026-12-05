// "Who provides liquidity" on the Pools page: the wallets come from the pool's liquidity events, their shares from
// the contract's read-only get_shares; locked and not-found shares are shown, never hidden. Also has a phone-app slot.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const ROOT = path.join(__dirname, '..', '..');
const src = f => fs.readFileSync(path.join(ROOT, f), 'utf8');

function load(afp) {
  const ctx = { console, setTimeout: () => 0, setInterval: () => 0, AFP_TEST: true,
    utils: { isChecksumAddress: () => true, encodeBase58: u8 => String(u8) },
    document: { getElementById: () => null, addEventListener() {}, querySelectorAll: () => [] } };
  ctx.window = ctx; ctx.AFP = afp;
  vm.createContext(ctx);
  vm.runInContext(src('js/pools-insights.js'), ctx, { filename: 'pools-insights.js' });
  return ctx.AFPProvidersTest;
}

test('every wallet that added or removed liquidity is a candidate, grouped by pool whatever the token order', () => {
  // fake decoder: the event data is already the decoded fields (1 account, 2 token_a, 3 token_b)
  const P = load({ CONTRACT: 'pool', b64: x => x, pb: x => x });
  const ev = (src, name, d) => ({ trx: { receipt: { events: [{ source: src, name, data: d }] } } });
  const vals = [
    ev('pool', 'pool.liquidity_event', { 1: 'me', 2: 'UP', 3: 'KOIN' }),
    ev('pool', 'pool.liquidity_event', { 1: 'other', 2: 'KOIN', 3: 'UP' }),
    ev('pool', 'pool.liquidity_event', { 1: 'other', 2: 'UP', 3: 'KOIN' }),
    ev('pool', 'pool.liquidity_event', { 1: 'x', 2: 'UP', 3: 'RLE' }),
    ev('pool', 'pool.swap_event', { 1: 'trader', 2: 'UP', 3: 'KOIN' }),        // a swap is not liquidity
    ev('fake', 'pool.liquidity_event', { 1: 'liar', 2: 'UP', 3: 'KOIN' }),     // another contract's event is ignored
  ];
  const by = P.providerAccounts(vals);
  assert.deepEqual([...by[P.pairKey('UP', 'KOIN')]].sort(), ['me', 'other']);
  assert.deepEqual([...by[P.pairKey('RLE', 'UP')]], ['x']);
});

test('UP/KOIN as on chain 2026-12-05: 13.63% and 86.37%, locked sliver and nothing missing', () => {
  const P = load({});
  const total = 24689007651107n;
  const r = P.providerRows(total, { liq: 3364792410154n, out: 21324215239953n, none: 0n });
  assert.deepEqual(r.rows.map(x => x.addr), ['out', 'liq'], 'largest first, empty wallets left out');
  assert.equal(r.rows[0].pct, 86.3712); // shown as 86.37%
  assert.equal(r.rows[1].pct, 13.6287); // shown as 13.63%
  assert.equal(r.locked, 1000n);
  assert.equal(r.missing, 0n);
});

test('shares no wallet was found for are reported as missing', () => {
  const P = load({});
  const r = P.providerRows(10000n, { a: 4000n });
  assert.equal(r.missing, 5000n);
  assert.equal(P.providerRows(500n, {}).locked, 500n, 'a pool smaller than the lock is all locked');
});

test('read only: the providers code never builds or sends a transaction', () => {
  const part = src('js/pools-insights.js').split('Who provides liquidity (read only)')[1].split('Pool chart')[0];
  assert.ok(!/\b(send|op|ensureConnected|review|guarded)\(/.test(part), 'no signing calls');
  assert.match(part, /get_shares\(/);
});

test('the page tucks it away: a closed "Who provides liquidity" inside Check any address (also in the phone app there)', () => {
  const h = src('index.html');
  assert.match(h, /<section class="sec" id="lookup">[\s\S]*<details id="providers"[^>]*><summary>Who provides liquidity to a pool\?<\/summary>[\s\S]*id="lpPool"[\s\S]*id="lpBody"[\s\S]*<\/details>\s*<\/div>\s*<\/section>/);
  assert.ok(!/<details id="providers"[^>]*\bopen\b/.test(h), 'closed until clicked');
});
