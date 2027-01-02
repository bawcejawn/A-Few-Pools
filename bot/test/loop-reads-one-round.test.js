// 2026-12-31 speed: on Carl's PC a block pass still took ~600 ms, most of it waiting on the node: the pools the watched
// loops go through were read 16 at a time, 5 rounds one after another. On your own node they are now read in one round;
// a public node still gets 16 at a time. Each test fails on the code before the change.
const test = require('node:test');
const assert = require('node:assert');
const { Bot } = require('../src/bot');

test('your own node gets every pool read at once, a public node 16 at a time', () => {
  assert.equal(typeof Bot.readBatch, 'function');
  const local = ['http://127.0.0.1:8080', 'https://api.koinos.io'];
  assert.equal(Bot.readBatch('http://127.0.0.1:8080', local), 64);
  assert.equal(Bot.readBatch('http://localhost:8080', ['http://localhost:8080']), 64);
  assert.equal(Bot.readBatch('http://192.168.1.20:8080', ['http://192.168.1.20:8080']), 64);
  // after a fail-over to a public node: 16
  assert.equal(Bot.readBatch('https://api.koinos.io', local), 16);
  // a public node first in the list is still a public node
  assert.equal(Bot.readBatch('https://api.koinos.io', ['https://api.koinos.io']), 16);
  assert.equal(Bot.readBatch('http://8.8.8.8:8080', ['http://8.8.8.8:8080']), 16);
  assert.equal(Bot.readBatch(undefined, local), 16);
  assert.equal(Bot.readBatch('x', ['not a url']), 16);
  assert.equal(Bot.readBatch('http://127.0.0.1:8080', undefined), 16);
  assert.equal(Bot.readBatch('http://[::1]:8080', ['http://[::1]:8080']), 64);
  assert.equal(Bot.readBatch('http://user:pw@127.0.0.1:8080', ['http://user:pw@127.0.0.1:8080']), 64);
  assert.equal(Bot.readBatch('http://172.15.0.1:8080', ['http://172.15.0.1:8080']), 16);
  assert.equal(Bot.readBatch('http://172.32.0.1:8080', ['http://172.32.0.1:8080']), 16);
});

test('a block pass keeps up to 64 pool reads open on your own node, and at most 16 once it fails over', async () => {
  const E8 = 100000000n;
  const KOIN = '19GYjDBVXU7keLbYvMLazsGQn3GTWHjHkK';
  // 100 loops KOIN > Tn > KOIN through pools Pn/Qn: 200 pools to read
  const pairs = [];
  for (let i = 0; i < 100; i++) { const t = 'T' + i; pairs.push({ id: 'P' + i, t0: 'koin', t1: t, d0: 8, d1: 8, r0: 1000, r1: 1000, usd: 1e6 }, { id: 'Q' + i, t0: 'koin', t1: t, d0: 8, d1: 8, r0: 1000, r1: 1010, usd: 1e6 }); }
  let open = 0, most = 0, done = 0, openAfter = 0, mostAfter = 0, failed = false;
  const LOCAL = 'http://127.0.0.1:8080', PUBLIC = 'https://api.koinos.io';
  const chain = {
    node: LOCAL,
    async head() { return { height: 5 } },
    async reserves(id) {
      // (reads started after the fail-over are counted on their own: the ones already open were sent to the local node)
      const after = failed;
      open++; most = Math.max(most, open); if (after) { openAfter++; mostAfter = Math.max(mostAfter, openAfter); }
      await new Promise(r => setTimeout(r, 5));
      open--; done++; if (after) openAfter--;
      if (done === 60 && !failed) { failed = true; chain.node = PUBLIC; } // the local node stops answering: fail-over
      return { a: 1000n * E8, b: 1000n * E8 };
    },
    async token0() { return KOIN },
    async ownPools() { return [] },
    async balance() { return 0n },
    async mana() { return 0n },
  };
  const bot = new Bot({ mode: 'paper', rpc: [LOCAL, PUBLIC], loops: { enabled: true, starts: ['koin'], minProfitKoin: 1e9, maxHops: 2, scanEverySec: 60 }, vhp: { enabled: false }, paper: { startKoin: 1 } },
    { chain, dataDir: require('fs').mkdtempSync(require('path').join(require('os').tmpdir(), 'rd-')), notifier: { async send() { return true }, dailyDue() { return null } }, signer: { getAddress: () => '1BotAddressxxxxxxxxxxxxxxxxxxxxxx' } });
  bot.scan = { koindx: pairs, listed: new Set(pairs.map(p => p.t1).concat(['koin'])), codeOk: new Set(), at: Date.now() };
  bot.lastLoopScan = Date.now();
  bot.cycles = require('../src/chain').LoopCore.findLoops(pairs, ['koin'], { maxHops: 2, minEdge: 0, minUsd: 0 });
  assert.ok(bot.cycles.length >= 100);
  await bot.loopFind(1).catch(() => {}); // (this bare bot stops after the reads; only the reads are looked at)
  assert.ok(done >= 100, `pools read: ${done}`);
  assert.ok(most > 16 && most <= 64, `open at once on the local node: ${most}`);
  assert.ok(failed && mostAfter > 0 && mostAfter <= 16, `open at once after the fail-over: ${mostAfter}`);
});

test('the block pass reads its pools in batches of Bot.readBatch', () => {
  const src = require('fs').readFileSync(require.resolve('../src/bot'), 'utf8');
  const body = src.slice(src.indexOf('  async loopFind('), src.indexOf('  gapBook()'));
  assert.ok(/Bot\.readBatch\(this\.chain\.node, this\.cfg\.rpc\)/.test(body));
  assert.ok(!/poolIds\.length; i \+= 16\)/.test(body), 'no fixed 16 left in the pool reads');
});
