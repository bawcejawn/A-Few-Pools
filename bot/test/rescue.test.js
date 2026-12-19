// Emergency rescue (rescue-bot.bat): moves everything out of the bot's address to a new address.
// These tests use a fake chain; integration/guard.js runs the real thing on the local chain with the Bot Guard on.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { planRescue, runRescue, rescueTokens, checkDestination, parseArgs, KNOWN, RC_KOIN, MARGIN } = require('../src/rescue');

const E8 = 100000000n;
const BOT = '17sSArs9dkLDbDjt9Vj3vjKz3Uw3o7pvQJ';
const SAFE = '1BqtgWBcqm9cSZ97avLGZGJdgso7wx6pCA';
const VETH = '1Tf1QKv3gVYLjq34yURSHw5ErTYbFjqTG', UP = '17t977jJZ7DYKPQsjqtStbpvmde1DditXW';
const ODD = '1HmmeCrX6Fv5gYUXjSEPUjhEDK8UoSvBX5'; // some fee token the bot picked up

function fakeChain(bal, mana, opts = {}) {
  const sent = [];
  const c = {
    sent,
    async balance(t, who) { assert.strictEqual(who, BOT); return bal[t] || 0n; },
    async mana() { return c.manaNow; },
    async isContract() { return false; }, // the destination is a plain wallet (AB-056)
    manaNow: mana,
    async guardActive() { return opts.guard !== undefined ? opts.guard : true; }, // AB-107: Guard on unless a test turns it off
    async codeHash(t) { return (opts.code || {})[t] || ''; },
    async transferOp(token, from, to, value) { return { token, from, to, value: BigInt(value) }; },
    async send(signer, ops, maxMana) {
      if (opts.fail && ops.some(o => o.token === opts.fail)) throw new Error('reverted');
      for (const o of ops) {
        assert.strictEqual(o.from, BOT);
        if (o.token === 'koin') {
          // the KOIN contract: only what mana allows, after this transaction's own mana ceiling
          if (o.value > c.manaNow - maxMana) throw new Error('insufficient mana for koin transfer');
          c.manaNow -= o.value;
        }
        bal[o.token] = (bal[o.token] || 0n) - o.value;
      }
      sent.push({ ops, maxMana });
      return { id: '0x' + sent.length };
    },
  };
  return c;
}
const signer = { getAddress: () => BOT };
const quiet = () => {};

test('destination checks: refuses a bad address, the bot itself and token or pool contracts', () => {
  assert.match(checkDestination('hello', BOT), /does not look like/);
  assert.match(checkDestination(BOT, BOT), /bot's own address/);
  assert.match(checkDestination('19GYjDBVXU7keLbYvMLazsGQn3GTWHjHkK', BOT), /contract/);
  assert.match(checkDestination('17JXKTCKbhAemkUnU7414frEXBj2X6DebR', BOT), /contract/);
  assert.strictEqual(checkDestination(SAFE, BOT), null);
  // one wrong letter: right shape, wrong checksum
  assert.match(checkDestination(SAFE.slice(0, -1) + (SAFE.endsWith('A') ? 'B' : 'A'), BOT), /not a valid Koinos address/);
});

test('arguments: the address after --token is never taken as the destination', () => {
  assert.deepStrictEqual(parseArgs(['--token', ODD, SAFE, '--watch']), { to: SAFE, extra: [ODD] });
  assert.deepStrictEqual(parseArgs([SAFE, '--token', ODD]), { to: SAFE, extra: [ODD] });
  assert.strictEqual(parseArgs(['--token', ODD]).to, undefined);
  assert.strictEqual(parseArgs(['--dry']).to, undefined);
});

test('token list: the known tokens, plus fee tokens the bot has booked, plus extras, each once', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rescue-'));
  fs.writeFileSync(path.join(dir, 'agg-fees.json'), JSON.stringify({ owed: { [ODD]: '5', 'not an address': 1 }, parked: { [VETH]: '1' }, small: { '1Fq2YyBCm5WmxKjthcJCBFBtW8ptyfR4sx': 1 } }));
  const list = rescueTokens(dir, [UP, '1Fq2YyBCm5WmxKjthcJCBFBtW8ptyfR4sq']);
  for (const k of KNOWN) assert.ok(list.includes(k.id), k.sym);
  assert.ok(list.includes(ODD));
  assert.ok(list.includes('1Fq2YyBCm5WmxKjthcJCBFBtW8ptyfR4sq'));
  assert.ok(!list.includes('not an address'));
  assert.ok(!list.includes('1Fq2YyBCm5WmxKjthcJCBFBtW8ptyfR4sx'), 'dust the bot stopped tracking is left out');
  assert.strictEqual(new Set(list).size, list.length);
  assert.deepStrictEqual(rescueTokens(path.join(dir, 'missing'), []).length, KNOWN.length + 4, 'the known tokens plus RLE and the 3 loop start tokens (AB-107)');
});

test('plan: known tokens go together, other tokens one by one and last, KOIN limited by mana', () => {
  const bal = { vhp: 7n * E8, [VETH]: 2n, [UP]: 0n, [ODD]: 9n, koin: 1000n * E8 };
  const p = planRescue(bal, 300n * E8);
  assert.deepStrictEqual(p.known.map(x => x.token).sort(), ['vhp', VETH].sort());
  assert.deepStrictEqual(p.others, [{ token: ODD, amount: 9n }]);
  assert.strictEqual(p.koinNow, 300n * E8 - RC_KOIN - MARGIN);
  assert.strictEqual(p.koinLater, 1000n * E8 - (300n * E8 - RC_KOIN - MARGIN));
});

test('plan: KOIN is all sent when mana covers it; nothing when mana is below the ceiling', () => {
  assert.strictEqual(planRescue({ koin: 50n * E8 }, 500n * E8).koinNow, 50n * E8);
  assert.strictEqual(planRescue({ koin: 50n * E8 }, 500n * E8).koinLater, 0n);
  const low = planRescue({ koin: 50n * E8 }, RC_KOIN + MARGIN);
  assert.strictEqual(low.koinNow, 0n);
  assert.strictEqual(low.koinLater, 50n * E8);
});

test('run: refuses without the exact confirmation and signs nothing', async () => {
  const chain = fakeChain({ vhp: E8, koin: 10n * E8 }, 100n * E8);
  const r = await runRescue({ chain, signer, to: SAFE, tokens: rescueTokens(null, []), confirm: async () => false, log: quiet });
  assert.strictEqual(r.done, false);
  assert.strictEqual(chain.sent.length, 0);
});

test('run: dry run shows the plan and signs nothing', async () => {
  const chain = fakeChain({ vhp: E8, koin: 10n * E8 }, 100n * E8);
  const r = await runRescue({ chain, signer, to: SAFE, tokens: rescueTokens(null, []), dry: true, confirm: async () => true, log: quiet });
  assert.strictEqual(chain.sent.length, 0);
  assert.strictEqual(r.plan.koinNow, 10n * E8);
});

test('run: moves everything to the new address, KOIN last, every transfer from the bot to that address', async () => {
  const bal = { vhp: 3n * E8, [VETH]: 5n, [ODD]: 9n, koin: 40n * E8 };
  const chain = fakeChain(bal, 500n * E8);
  const r = await runRescue({ chain, signer, to: SAFE, tokens: rescueTokens(null, [ODD]), confirm: async () => true, log: quiet });
  assert.strictEqual(r.done, true);
  const all = chain.sent.flatMap(s => s.ops);
  assert.ok(all.every(o => o.to === SAFE && o.from === BOT));
  assert.strictEqual(chain.sent.length, 3); // known tokens together, the other token alone, then KOIN
  assert.deepStrictEqual(chain.sent[1].ops.map(o => o.token), [ODD]);
  assert.deepStrictEqual(chain.sent[2].ops.map(o => o.token), ['koin']);
  assert.strictEqual(chain.sent[2].maxMana, RC_KOIN);
  for (const t of ['vhp', VETH, ODD, 'koin']) assert.strictEqual(bal[t], 0n, t);
});

test('run: one token that refuses does not stop the rest', async () => {
  const bal = { vhp: 3n * E8, [VETH]: 5n, [ODD]: 9n, koin: 40n * E8 };
  const chain = fakeChain(bal, 500n * E8, { fail: VETH });
  const lines = [];
  const r = await runRescue({ chain, signer, to: SAFE, tokens: rescueTokens(null, [ODD]), confirm: async () => true, log: s => lines.push(s) });
  assert.strictEqual(bal.vhp, 0n);
  assert.strictEqual(bal[ODD], 0n);
  assert.strictEqual(bal.koin, 0n);
  assert.strictEqual(bal[VETH], 5n);
  assert.ok(r.failed.includes(VETH));
  assert.ok(lines.some(l => /could not send vETH/.test(l)));
});

test('watch: sends KOIN again as mana comes back, until the KOIN is out', async () => {
  const bal = { koin: 100n * E8 };
  const chain = fakeChain(bal, 30n * E8);
  let ticks = 0;
  const r = await runRescue({
    chain, signer, to: SAFE, tokens: rescueTokens(null, []), confirm: async () => true, log: quiet, watch: true,
    sleep: async () => { ticks++; chain.manaNow += 40n * E8; if (ticks > 10) throw new Error('loop did not stop'); },
  });
  assert.strictEqual(bal.koin, 0n);
  assert.ok(chain.sent.length >= 3);
  assert.strictEqual(r.done, true);
});

test('the hard-coded token and pool addresses still match js/pools-config.js', () => {
  globalThis.window = globalThis;
  require('../../js/pools-config.js');
  const C = globalThis.POOLS_CONFIG;
  const { POOL_CONTRACT, KOIN_USD_POOL } = require('../src/rescue');
  assert.strictEqual(POOL_CONTRACT, C.contract);
  assert.strictEqual(KOIN_USD_POOL, C.koinUsdPool);
  for (const t of C.tokens.filter(t => t.sym !== 'KOIN')) assert.strictEqual((KNOWN.find(k => k.sym === t.sym) || {}).id, t.id, t.sym);
});

test('rescue only needs files that update-bot.bat installs (bot/ and the shared ABI files)', () => {
  const src = fs.readFileSync(path.join(__dirname, '..', 'src', 'rescue.js'), 'utf8');
  const reqs = [...src.matchAll(/require\(([^)]*)\)/g)].map(m => m[1]);
  assert.ok(reqs.every(r => !/\.\.\/\.\.\//.test(r)), reqs.join(' '));
});

test('run: a token whose balance cannot be read is reported as not moved, never skipped quietly', async () => {
  const bal = { vhp: 3n * E8, koin: 10n * E8 };
  const chain = fakeChain(bal, 500n * E8);
  const real = chain.balance;
  chain.balance = async (t, who) => { if (t === VETH) throw new Error('node hiccup'); return real(t, who); };
  const lines = [];
  const r = await runRescue({ chain, signer, to: SAFE, tokens: rescueTokens(null, []), confirm: async () => true, log: s => lines.push(s), sleep: async () => {} });
  assert.deepStrictEqual(r.unreadable, [VETH]);
  assert.strictEqual(bal.vhp, 0n);
  assert.ok(lines.some(l => /NOT moved: .*vETH/.test(l)));
});

test('run: the KOIN balance cannot be read: says so, and --watch keeps trying', async () => {
  const bal = { koin: 10n * E8 };
  const chain = fakeChain(bal, 500n * E8);
  const real = chain.balance; let fails = 4; // first read for the plan, then the KOIN step twice
  chain.balance = async (t, who) => { if (t === 'koin' && fails-- > 0 && fails < 3) throw new Error('node hiccup'); return real(t, who); };
  const lines = [];
  const r = await runRescue({ chain, signer, to: SAFE, tokens: rescueTokens(null, []), confirm: async () => true, log: s => lines.push(s), watch: true, sleep: async () => {} });
  assert.ok(lines.some(l => /could not read the KOIN balance/.test(l)));
  assert.strictEqual(bal.koin, 0n);
  assert.strictEqual(r.koinLeft, 0n);
});

test('dry run and cancel do not stop the bot (STOP is written only after you confirm)', async () => {
  let stopped = 0;
  const mk = () => fakeChain({ vhp: E8, koin: 10n * E8 }, 100n * E8);
  await runRescue({ chain: mk(), signer, to: SAFE, tokens: rescueTokens(null, []), dry: true, confirm: async () => true, log: quiet, onConfirmed: () => stopped++ });
  await runRescue({ chain: mk(), signer, to: SAFE, tokens: rescueTokens(null, []), confirm: async () => false, log: quiet, onConfirmed: () => stopped++ });
  assert.strictEqual(stopped, 0);
  await runRescue({ chain: mk(), signer, to: SAFE, tokens: rescueTokens(null, []), confirm: async () => true, log: quiet, onConfirmed: () => stopped++ });
  assert.strictEqual(stopped, 1);
});

// ---- AB-056 (audit round 3): any contract is refused as a destination; kept, claimed and RLE are rescued ----
const { checkNotContract, RLE } = require('../src/rescue');
test('ab056: a destination with contract code (Baskets, a KoinDX pair, any token) is refused; a failed check refuses too', async () => {
  const BASKETS = '175Wqv9SybhhC4j27wRYqFGRHmQ3k153Ch';
  assert.match(await checkNotContract({ async isContract(a) { return a === BASKETS; } }, BASKETS), /contract/);
  assert.strictEqual(await checkNotContract({ async isContract() { return false; } }, SAFE), null);
  assert.match(await checkNotContract({ async isContract() { throw new Error('down'); } }, SAFE, async () => {}), /Nothing was sent/);
  let n = 0;
  assert.strictEqual(await checkNotContract({ async isContract() { if (++n < 3) throw new Error('blip'); return false; } }, SAFE, async () => {}), null, 'a node blip is tried again');
  assert.match(await checkNotContract({}, SAFE), /Nothing was sent/);
});
test('ab056: rescue to a contract address signs nothing', async () => {
  const c = fakeChain({ koin: 10n * E8 }, 100n * E8);
  c.isContract = async () => true;
  await assert.rejects(runRescue({ chain: c, signer: { getAddress: () => BOT }, to: SAFE, tokens: ['koin'], confirm: async () => true, log: () => {} }), /contract/);
  assert.strictEqual(c.sent.length, 0);
});
test('ab056: the token list includes kept fees, claimed fees and RLE', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rescue-'));
  const K = '1Fq2YyBCm5WmxKjthcJCBFBtW8ptyfR4sq', C = '1HmmeCrX6Fv5gYUXjSEPUjhEDK8UoSvBX5'; // neither is in KNOWN
  fs.writeFileSync(path.join(dir, 'agg-fees.json'), JSON.stringify({ kept: { [K]: '5' } }));
  fs.writeFileSync(path.join(dir, 'claimed.json'), JSON.stringify({ [C]: '7', junk: '1' }));
  const list = rescueTokens(dir, []);
  assert.ok(list.includes(K), 'kept');
  assert.ok(list.includes(C), 'claimed');
  assert.ok(list.includes(RLE), 'RLE');
  assert.ok(!list.includes('junk'));
});

// Dec 2026: with the Bot Guard on, a transfer costs several KOIN of mana; rescue measures it on the node first
test('rescue: mana ceilings come from a real measurement; KOIN keeps room for its own transfer', async () => {
  const bal = { vhp: E8, koin: 100n * E8 };
  const chain = fakeChain(bal, 50n * E8);
  chain.measureMana = async () => 6n * E8; // ceiling 12.5 KOIN
  const r = await runRescue({ chain, signer, to: SAFE, tokens: ['vhp', 'koin'], confirm: async () => true, log: () => {} });
  assert.ok(chain.sent.every(x => x.maxMana === 12n * E8 + E8 / 2n), JSON.stringify(chain.sent.map(x => String(x.maxMana))));
  const koinSent = chain.sent.flatMap(x => x.ops).filter(o => o.token === 'koin').reduce((a, o) => a + o.value, 0n);
  assert.strictEqual(koinSent, 50n * E8 - (12n * E8 + E8 / 2n) - MARGIN);
  assert.ok(r.koinLeft > 0n);
});

// AB-107: with the Bot Guard off, a token whose code was not checked goes AFTER the KOIN, on its own
test('ab107: Guard off: unchecked tokens are sent after the KOIN; checked ones (listed code) before it', async () => {
  const UPCODE = 'ad3776a10baeca82b244292daef4217fc09071e1faa920838f1d979c9ea223dc';
  const bal = { vhp: 3n * E8, [UP]: 7n, [VETH]: 5n, [ODD]: 9n, koin: 40n * E8 };
  const chain = fakeChain(bal, 500n * E8, { guard: false, code: { [UP]: UPCODE, [VETH]: 'ab'.repeat(32), [ODD]: 'cd'.repeat(32) } });
  const lines = [];
  const r = await runRescue({ chain, signer, to: SAFE, tokens: rescueTokens(null, [ODD]), confirm: async () => true, log: s => lines.push(s) });
  assert.strictEqual(r.done, true);
  const order = chain.sent.map(s => s.ops.map(o => o.token));
  const koinAt = order.findIndex(o => o.includes('koin'));
  assert.deepStrictEqual(order[0].sort(), ['vhp', UP].sort(), 'VHP and UP (its listed code) go first');
  assert.ok(koinAt > 0 && order.slice(koinAt + 1).flat().sort().join() === [VETH, ODD].sort().join(), JSON.stringify(order));
  assert.ok(order.slice(koinAt + 1).every(o => o.length === 1), 'each unchecked token on its own');
  for (const t of ['vhp', UP, VETH, ODD, 'koin']) assert.strictEqual(bal[t], 0n, t);
  assert.ok(lines.some(l => /vETH.*sent after the KOIN/.test(l)));
});

test('ab107: Guard off: a token at the bot\'s own pin counts as checked', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rs107-'));
  fs.writeFileSync(path.join(dir, 'code-pins.json'), JSON.stringify({ since: 1, tokens: { [ODD]: { hash: 'cd'.repeat(32) } } }));
  const bal = { [ODD]: 9n, [VETH]: 5n, koin: 40n * E8 };
  const chain = fakeChain(bal, 500n * E8, { guard: false, code: { [ODD]: 'cd'.repeat(32), [VETH]: 'ab'.repeat(32) } });
  await runRescue({ chain, signer, to: SAFE, tokens: [ODD, VETH, 'koin'], dataDir: dir, confirm: async () => true, log: quiet });
  assert.deepStrictEqual(chain.sent.map(s => s.ops[0].token), [ODD, 'koin', VETH], 'pinned ODD before the KOIN, changed vETH after it');
});

test('ab107: Guard off and the KOIN cannot go out (no mana): unchecked tokens are NOT signed, and said so', async () => {
  const bal = { [VETH]: 5n, koin: 40n * E8 };
  const chain = fakeChain(bal, 0n, { guard: false, code: { [VETH]: 'ab'.repeat(32) } });
  const lines = [];
  const r = await runRescue({ chain, signer, to: SAFE, tokens: [VETH, 'koin'], confirm: async () => true, log: s => lines.push(s) });
  assert.strictEqual(chain.sent.length, 0);
  assert.deepStrictEqual(r.held, [VETH]);
  assert.ok(lines.some(l => /NOT moved: .*vETH/.test(l)));
});

test('ab107: code that changes while you confirm is caught before sending', async () => {
  const UPCODE = 'ad3776a10baeca82b244292daef4217fc09071e1faa920838f1d979c9ea223dc';
  const code = { [UP]: UPCODE };
  const bal = { [UP]: 7n, koin: 0n };
  const chain = fakeChain(bal, 500n * E8, { guard: false, code });
  const r = await runRescue({ chain, signer, to: SAFE, tokens: [UP, 'koin'], confirm: async () => { code[UP] = 'ab'.repeat(32); return true; }, log: quiet });
  assert.deepStrictEqual(chain.sent.map(s => s.ops[0].token), [UP], 'sent only after the (empty) KOIN step, as unchecked');
  assert.ok(r.plan.late.some(x => x.token === UP));
});

test('ab056/107: the token list also covers the loop start tokens and every token the loops pinned (not router/pair contracts)', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rs107b-'));
  const PAIR = '1AjXyoiyiGFj2Fkf5uaqZ45sKaG7CfQwRq';
  fs.writeFileSync(path.join(dir, 'code-pins.json'), JSON.stringify({ since: 1, tokens: { [ODD]: { hash: 'cd'.repeat(32) }, [PAIR]: { hash: 'ef'.repeat(32), kind: 'contract' } } }));
  const list = rescueTokens(dir, []);
  for (const t of ['1A7ix1dr77wUVD3XtCwbthbysT5LeB1CeG', '1DdERbxQte8XCwLQT8KVDyq1NJo5EGhpdg', '1HMmpaijocfMvTXDZ6hchQdqDfg2YoFdca', ODD]) assert.ok(list.includes(t), t);
  assert.ok(!list.includes(PAIR));
});

// AB-056 (RUN 5 part): fee piles the bot evicted from its owed list (it still holds them) are rescued too
test('AB-056: rescueTokens includes the evicted fee piles of agg-fees.json', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rescue-evicted-'));
  const EV = '1Fck65EpAr8za7FAHipC3wKdZswabGHHNM'; // not a known token
  fs.writeFileSync(path.join(dir, 'agg-fees.json'), JSON.stringify({ owed: {}, evicted: { [EV]: '5' } }));
  assert.ok(rescueTokens(dir, []).includes(EV));
});
