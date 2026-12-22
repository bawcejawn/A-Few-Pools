// The Rebalance page reads four things from the Baskets contract: settings, sponsored Baskets, waiting requests and the
// wallet's own Baskets. Each must load on its own: one that can't be read never hides the others, and one entry of a list
// that can't be read is skipped and counted.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const src = fs.readFileSync(path.join(__dirname, '..', '..', 'js', 'baskets.js'), 'utf8');

const req = (id, extra = {}) => ({ id: String(id), sponsor: 'S' + id, weeks: 1, paid: '1000000000', start: String(Date.now() - 1000), end: String(Date.now() + 86400000), basket: { name: 'Mix ' + id, entries: [{ token: 'AAA', bps: 10000 }] }, ...extra });
// chain: { sponsored, waiting (arrays), wallet, badWaiting: ids whose record can't be read, down: names of calls that fail }
function page(chain) {
  const els = {}, calls = [], sends = [];
  const el = id => (els[id] = els[id] || { id, hidden: false, textContent: '', innerHTML: '', value: '1', scrollIntoView() {} });
  const list = (rows, bad) => ({ offset, limit }) => {
    const got = rows.slice(offset, offset + limit);
    if (got.some(r => (bad || []).includes(Number(r.id)))) throw new Error('read failed');
    return { requests: got, total: rows.length };
  };
  const fns = {
    get_settings: () => ({ owner: 'OWNER', pay_token: 'VUSDT', price_per_week: '1000000000', request_fee: '100000000', max_active: 50 }),
    get_sponsored: a => list(chain.sponsored || [], chain.badSponsored)(a), get_waiting: a => list(chain.waiting || [], chain.badWaiting)(a),
    get_baskets: ({ value }) => ({ baskets: (chain.wallets || {})[value] || [] }),
  };
  const ctx = {
    AFP_TEST: true, console: { log() {}, warn() {}, error() {} }, TextEncoder, setInterval: () => 0, setTimeout: (f, ms) => { if (chain.fast) setImmediate(f); return ms; }, clearTimeout() {},
    POOLS_CONFIG: { baskets: 'BASKETS' }, BASKETS_ABI: {}, OFFICIAL_TOKENS: { koinos: [{ sym: 'vUSDT', id: 'VUSDT' }] },
    document: { readyState: 'complete', getElementById: el },
    AFP: { provider: {}, guarded: f => f, wallet: 'ME', fmt: String, fromRaw: v => Number(v) / 1e8, ensureConnected: async () => true, review: async () => true, op: async (c, name, args) => ({ name, args }), send: async ops => { sends.push(ops); } },
    AFPRebalance: { addSource() {}, repaint() {}, symOf: String, tradable: t => t === 'AAA', problems: () => '', name: () => 'New', mix: () => [{ to: 'AAA', bps: 10000 }] },
    Contract: function () { this.functions = new Proxy({}, { get: (_, fn) => async a => { calls.push(fn); if ((chain.hang || []).includes(fn)) return new Promise(() => {}); if ((chain.down || []).includes(fn)) throw new Error('read failed'); return { result: fns[fn](a) }; } }); },
  };
  ctx.window = ctx; vm.createContext(ctx); vm.runInContext(src, ctx);
  const B = ctx.AFPBasketsTest;
  return { B, el, calls, sends, chain, ctx, names: () => [...B.source().map(b => b.name)], load: () => B.load(true) };
}

test('nothing wrong: one read per list, everything shows', async () => {
  const P = page({ sponsored: [req(1)], waiting: [req(2)], wallets: { ME: [{ slot: 0, basket: { name: 'Mine', entries: [{ token: 'AAA', bps: 10000 }] } }] } });
  await P.load(); P.calls.length = 0; await P.load();
  assert.deepStrictEqual([...P.calls].sort(), ['get_baskets', 'get_settings', 'get_sponsored', 'get_waiting']);
  assert.deepStrictEqual(P.names(), ['Mix 1', 'Mine']);
});

for (const down of ['get_waiting', 'get_sponsored', 'get_baskets', 'get_settings']) {
  test(`${down} fails: the other three still show`, async () => {
    const P = page({ down: [down], sponsored: [req(1)], waiting: [req(2)], wallets: { ME: [{ slot: 0, basket: { name: 'Mine', entries: [{ token: 'AAA', bps: 10000 }] } }] } });
    await P.load();
    assert.deepStrictEqual(P.names(), [...(down === 'get_sponsored' ? [] : ['Mix 1']), ...(down === 'get_baskets' ? [] : ['Mine'])]);
    assert.strictEqual(P.B.get().waiting.length, down === 'get_waiting' ? 0 : 1);
    assert.strictEqual(!!P.B.get().settings, down !== 'get_settings');
  });
}

test('one waiting request that can\'t be read is skipped and counted; every other one is listed once', async () => {
  const waiting = Array.from({ length: 60 }, (_, i) => req(i + 1));
  const P = page({ sponsored: [req(100)], waiting, badWaiting: [30] });
  P.ctx.AFP.wallet = 'OWNER'; await P.load();
  assert.deepStrictEqual([...P.B.get().waiting.map(r => Number(r.id))].sort((a, b) => a - b), waiting.map(r => Number(r.id)).filter(n => n !== 30));
  assert.match(P.el('bkOwnerNow').textContent, /^60 waiting \(1 can't be read, so not listed\)/);
  assert.deepStrictEqual(P.names(), ['Mix 100']);
  assert.ok(/data-ok="31"/.test(P.el('bkWaitBody').innerHTML), 'the others can still be decided');
});

test('only one request waits and it can\'t be read: the owner is told', async () => {
  const P = page({ waiting: [req(1)], badWaiting: [1] }); P.ctx.AFP.wallet = 'OWNER'; await P.load();
  assert.match(P.el('bkOwnerNow').textContent, /^1 waiting \(1 can't be read/);
  assert.match(P.el('bkWaitBody').innerHTML, /No other requests waiting/);
});

test('one sponsored Basket that can\'t be read does not hide the others', async () => {
  const P = page({ sponsored: [req(1), req(2), req(3)], badSponsored: [2] }); await P.load();
  assert.deepStrictEqual(P.names(), ['Mix 1', 'Mix 3']);
});

test('a list that can\'t be read at all: said so, and the last good one stays', async () => {
  const P = page({ waiting: [req(1)] }); P.ctx.AFP.wallet = 'OWNER'; await P.load();
  P.chain.down = ['get_waiting']; P.calls.length = 0; await P.load();
  assert.ok(P.calls.filter(c => c === 'get_waiting').length <= 2, 'no storm of reads when the node is down');
  assert.strictEqual(P.B.get().waiting.length, 1);
  assert.match(P.el('bkOwnerNow').textContent, /could not be read just now/);
  const Q = page({ down: ['get_waiting'] }); Q.ctx.AFP.wallet = 'OWNER'; await Q.load();
  assert.match(Q.el('bkWaitBody').innerHTML, /Could not read the waiting requests/);
});

test('saving refuses when the wallet\'s Baskets could not be read (it could replace one), and never uses another wallet\'s', async () => {
  const mine = [{ slot: 0, basket: { name: 'Mine', entries: [{ token: 'AAA', bps: 10000 }] } }];
  const P = page({ wallets: { ME: mine }, down: ['get_baskets'] }); await P.load();
  await assert.rejects(P.B.saveWallet(), /Could not read the Baskets saved in your wallet/);
  P.chain.down = []; await P.load(); assert.strictEqual(P.B.get().wallet.length, 1);
  P.chain.down = ['get_baskets'];
  await assert.rejects(P.B.saveWallet(), /Could not read the Baskets saved in your wallet/); // read before, not now
  P.ctx.AFP.wallet = 'OTHER'; await P.load();
  assert.strictEqual(P.B.get().wallet.length, 0);
  await assert.rejects(P.B.saveWallet(), /Could not read the Baskets saved in your wallet/);
  assert.strictEqual(P.sends.length, 0);
  P.chain.down = []; P.ctx.AFP.wallet = 'ME'; await P.B.saveWallet();
  assert.strictEqual(P.sends[0][0].args.slot, 1);
});

test('no sponsor payment when the price could not be read just now', async () => {
  const P = page({}); await P.load(); P.chain.down = ['get_settings'];
  P.ctx.AFP.upgradeCheck = async () => {};
  await assert.rejects(P.B.sponsor(), /Could not read the price/); assert.strictEqual(P.sends.length, 0);
});

test('a read that never answers holds up nothing else, and ends as failed', async () => {
  const P = page({ sponsored: [req(1)], waiting: [req(2)], hang: ['get_waiting'] }); P.ctx.AFP.wallet = 'OWNER';
  P.load(); for (let i = 0; i < 20; i++) await new Promise(r => setImmediate(r));
  assert.deepStrictEqual(P.names(), ['Mix 1'], 'shown while the slow read is still out');
  assert.match(P.el('bkWaitBody').innerHTML, /Loading/); assert.match(P.el('bkOwnerNow').textContent, /^… waiting · 1 of 50/);
  const Q = page({ sponsored: [req(1)], hang: ['get_waiting'], fast: true }); Q.ctx.AFP.wallet = 'OWNER'; await Q.load();
  assert.strictEqual(Q.B.get().failed.waiting, true);
  assert.ok(Q.calls.filter(c => c === 'get_waiting').length <= 2);
});

test('a list with an entry that can\'t be read is not read again every minute, unless the person did something', async () => {
  const P = page({ sponsored: [req(1)], waiting: [req(2), req(3)], badWaiting: [3] }); await P.load();
  const next = async force => { P.calls.length = 0; P.B.set({ at: 0 }); await P.B.load(force); return P.calls.filter(c => c === 'get_waiting').length; };
  assert.strictEqual(await next(false), 0); assert.strictEqual(P.B.get().waiting.length, 1);
  P.B.set({ listAt: { waiting: Date.now() - 700000 } }); assert.ok(await next(false) > 0);
  assert.ok(await next(true) > 0);
});

test('many callers during a slow load share one more load; a wallet switch never shows the other wallet\'s Baskets', async () => {
  const saved = name => [{ slot: 0, basket: { name, entries: [{ token: 'AAA', bps: 10000 }] } }];
  const P = page({ wallets: { ME: saved('Mine'), OTHER: saved('Theirs') } }); await P.load();
  P.calls.length = 0;
  const first = P.load(); P.ctx.AFP.wallet = 'OTHER';
  await Promise.all([first, P.load(), P.load(), P.B.load(false), P.load()]);
  assert.strictEqual(P.calls.filter(c => c === 'get_baskets').length, 2);
  assert.deepStrictEqual(P.names(), ['Theirs']);
  P.ctx.AFP.wallet = 'ME'; assert.deepStrictEqual(P.names(), [], 'until its own are read');
  await P.load(); assert.deepStrictEqual(P.names(), ['Mine']);
});

test('a busy node that only answers the count: the last good list stays', async () => {
  const P = page({ waiting: [req(1), req(2), req(3)] }); await P.load();
  P.chain.badWaiting = [1, 2, 3]; await P.load();
  assert.strictEqual(P.B.get().waiting.length, 3); assert.strictEqual(P.B.get().failed.waiting, true);
  const Q = page({ sponsored: [req(1)] }); await Q.load(); Q.chain.badSponsored = [1]; await Q.load();
  assert.deepStrictEqual(Q.names(), ['Mix 1'], 'also a list of one');
});

test('the owner\'s count of shown Baskets includes one that can\'t be read; a paint that throws stops no read', async () => {
  const P = page({ sponsored: [req(1), req(2)], badSponsored: [2] }); P.ctx.AFP.wallet = 'OWNER'; await P.load();
  assert.match(P.el('bkOwnerNow').textContent, /2 of 50 shown now/);
  const Q = page({ sponsored: [req(1)] }); Q.ctx.AFPRebalance.repaint = () => { throw new Error('x'); };
  await Q.load(); assert.strictEqual(Q.B.get().sponsored.length, 1);
});
