// Node reads stay fast when a public node is slow or limits requests (js/rpc-failover.js, used by the pools page):
// a timeout per request, failover only when a node fails (never on a chain error), back to the first node after a
// minute, and a transaction submit is never sent twice.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const { harden } = require('../../js/rpc-failover.js');
const ROOT = path.join(__dirname, '..', '..');

const A = 'https://a.node', B = 'https://b.node';
// a fake network: per node a behaviour; records which node each request went to
function net(behave) {
  const hits = [];
  const fetch = (url, opts) => {
    const body = JSON.parse(opts.body); hits.push([url, body.method]);
    const b = behave[url](body);
    if (b === 'hang') return new Promise((res, rej) => opts.signal.addEventListener('abort', () => { const e = new Error('aborted'); e.name = 'AbortError'; rej(e); }));
    if (b === 'down') return Promise.reject(new TypeError('Failed to fetch'));
    if (b === 429) return Promise.resolve({ ok: false, status: 429, json: async () => { throw new Error('not json'); } });
    if (b && b.status) return Promise.resolve({ ok: false, status: b.status, json: async () => b.body });
    if (b === 'html') return Promise.resolve({ ok: true, status: 200, json: async () => { throw new SyntaxError('Unexpected token <'); } });
    return Promise.resolve({ ok: true, status: 200, json: async () => b });
  };
  return { fetch, hits };
}
const make = (behave, clock = { t: 0 }) => {
  const n = net(behave), p = {};
  harden(p, [A, B, A], { fetch: n.fetch, now: () => clock.t, readMs: 30, sendMs: 30, slowMs: 300 });
  return { p, hits: n.hits, clock };
};

test('a healthy first node answers every read, the backup is never asked', async () => {
  const { p, hits } = make({ [A]: () => ({ result: { value: '5' } }), [B]: () => ({ result: {} }) });
  assert.deepStrictEqual(await p.call('chain.read_contract', {}), { value: '5' });
  await p.call('chain.read_contract', {});
  assert.deepStrictEqual(hits.map(h => h[0]), [A, A]);
});

for (const how of ['hang', 'down', 429, 'html']) {
  test(`a first node that ${how === 'hang' ? 'never answers' : how === 'down' ? 'is down' : how === 429 ? 'limits requests (HTTP 429)' : 'answers with an error page'} fails over to the backup at once`, async () => {
    const { p, hits } = make({ [A]: () => how, [B]: () => ({ result: { value: '7' } }) });
    const t0 = Date.now();
    assert.deepStrictEqual(await p.call('chain.read_contract', {}), { value: '7' });
    assert.ok(Date.now() - t0 < 1000, 'the timeout ends a hanging request');
    assert.deepStrictEqual(hits.map(h => h[0]), [A, B]);
  });
}

test('after a failover the backup is used, and the first node again a minute later', async () => {
  let aDown = true;
  const { p, hits, clock } = make({ [A]: () => (aDown ? 'down' : { result: 'a' }), [B]: () => ({ result: 'b' }) });
  assert.strictEqual(await p.call('m', {}), 'b');
  clock.t = 30000; assert.strictEqual(await p.call('m', {}), 'b'); // stays on the backup: no wasted try on the bad node
  aDown = false;
  clock.t = 61000; assert.strictEqual(await p.call('m', {}), 'a');
  assert.deepStrictEqual(hits.map(h => h[0]), [A, B, B, A]);
});

test('an error from the chain itself is passed back as koilib does, and does NOT move to the next node', async () => {
  const { p, hits } = make({ [A]: () => ({ error: { message: 'contract revert', data: '{"logs":["no pool"]}' } }), [B]: () => ({ result: 'b' }) });
  await assert.rejects(p.call('chain.read_contract', {}), e => JSON.parse(e.message).error === 'contract revert' && JSON.parse(e.message).logs[0] === 'no pool');
  const { p: p2 } = make({ [A]: () => ({ error: { message: 'plain' } }), [B]: () => ({ result: 'b' }) });
  await assert.rejects(p2.call('x', {}), /^Error: plain$/);
  assert.deepStrictEqual(hits.map(h => h[0]), [A]);
  // and the next read still goes to the first node
  await assert.rejects(p.call('chain.read_contract', {}));
  assert.deepStrictEqual(hits.map(h => h[0]), [A, A]);
});

test('every node failing gives one clear error', async () => {
  const { p } = make({ [A]: () => 'down', [B]: () => 429 });
  await assert.rejects(p.call('m', {}), /Koinos node b\.node HTTP 429/);
});

test('a transaction submit is never sent twice, even when the node times out or fails', async () => {
  for (const how of ['hang', 'down', 429]) {
    const { p, hits } = make({ [A]: () => how, [B]: () => ({ result: { receipt: {} } }) });
    await assert.rejects(p.call('chain.submit_transaction', { transaction: {} }), /may still have gone through/);
    assert.deepStrictEqual(hits, [[A, 'chain.submit_transaction']], `exactly one submit when the node is ${how}`);
  }
  const { p } = make({ [A]: () => ({ result: { receipt: { id: 'x' } } }), [B]: () => 'down' });
  assert.deepStrictEqual(await p.call('chain.submit_transaction', {}), { receipt: { id: 'x' } });
});

test('the pools page loads it before pools.js and uses it for its one shared provider', () => {
  const html = fs.readFileSync(path.join(ROOT, 'index.html'), 'utf8');
  const a = html.indexOf('src="js/rpc-failover.js'), b = html.indexOf('src="js/pools.js');
  assert.ok(a > 0 && a < b, 'rpc-failover.js comes before pools.js');
  const s = fs.readFileSync(path.join(ROOT, 'js', 'pools.js'), 'utf8');
  assert.match(s, /window\.AFPRpc\.harden\(provider, NODES\)/);
  assert.strictEqual((s.match(/new Provider\(/g) || []).length, 1, 'one provider for the whole page');
});

test('a failed share or owner read keeps what was last seen instead of dropping the pool or the owner area', () => {
  const s = fs.readFileSync(path.join(ROOT, 'js', 'pools.js'), 'utf8');
  assert.match(s, /catch \(e\) \{ p\.mine = SEEN\[key\] && SEEN\[key\]\.who === W\.address \? SEEN\[key\]\.mine : 0n; \} p\.who = W\.address;/, 'last shares are reused only for the same account');
  assert.match(s, /if \(V2\) V2\.stale = true;/);
  assert.doesNotMatch(s, /catch \(e\) \{ OWNER = null; \}/);
  assert.doesNotMatch(s, /catch \(e\) \{ V2 = null; \}/);
});

test('the wallet box says "Reading balances" until this account\'s balances arrive, not "No KOIN … in this account"', () => {
  const s = fs.readFileSync(path.join(ROOT, 'js', 'pools.js'), 'utf8');
  assert.match(s, /W\.balFor = addr;/);
  assert.match(s, /W\.balFor !== W\.address && !held\.length \? '<div[^']*>Reading balances…<\/div>'/);
});

test('a chain error sent with a non-200 status is still passed back as the chain error (no failover, no "may have gone through")', async () => {
  const err = { status: 500, body: { jsonrpc: '2.0', error: { message: 'insufficient rc', data: '{"logs":["mana"]}' } } };
  const { p, hits } = make({ [A]: () => err, [B]: () => ({ result: 'b' }) });
  await assert.rejects(p.call('chain.read_contract', {}), e => JSON.parse(e.message).error === 'insufficient rc');
  await assert.rejects(p.call('chain.submit_transaction', {}), e => /insufficient rc/.test(e.message) && !/may still/.test(e.message));
  assert.deepStrictEqual(hits.map(h => h[0]), [A, A]);
});

test('big history reads get a longer limit than ordinary reads', async () => {
  const slow = ms => () => new Promise(r => setTimeout(r, ms)).then(() => ({ result: 'late' }));
  const n = { [A]: null, [B]: () => ({ result: 'b' }) };
  const hits = [];
  const fetch = (url, opts) => { hits.push(url); if (url === B) return Promise.resolve({ ok: true, json: async () => ({ result: 'b' }) });
    return new Promise((res, rej) => { const t = setTimeout(() => res({ ok: true, json: async () => ({ result: 'late' }) }), 100); opts.signal.addEventListener('abort', () => { clearTimeout(t); const e = new Error('x'); e.name = 'AbortError'; rej(e); }); }); };
  const p = {}; harden(p, [A, B], { fetch, readMs: 30, slowMs: 300 });
  assert.strictEqual(await p.call('chain.read_contract', {}), 'b', 'an ordinary read gives up on the slow node');
  const p2 = {}; harden(p2, [A, B], { fetch, readMs: 30, slowMs: 300 });
  assert.strictEqual(await p2.call('account_history.get_account_history', {}), 'late', 'a history page may take longer');
});
