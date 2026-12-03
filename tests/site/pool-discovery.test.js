// AB-032: the pools page finds owner pools through js/pool-discovery.js (newest history first), decoded with the
// pool ABI, not a hand-made reader. The finder's behaviour is tested in bot/test/site-discovery.test.js (it needs
// koilib, which the site tests don't install).
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const ROOT = path.join(__dirname, '..', '..');

test('pools.js uses the shared finder (no hand-made protobuf reader) and index.html loads it first', () => {
  const pools = fs.readFileSync(path.join(ROOT, 'js', 'pools.js'), 'utf8');
  const index = fs.readFileSync(path.join(ROOT, 'index.html'), 'utf8');
  assert.ok(!/decodeCreated/.test(pools));
  assert.match(pools, /AFPDiscover\.discover\(/);
  assert.match(pools, /decode: e => pool\.decodeEvent\(e\)/);
  const i = index.indexOf('js/pool-discovery.js?v='), j = index.indexOf('js/pools.js?v=');
  assert.ok(i > 0 && j > i);
});

test('the bot and the website use the very same pool finder (two copies kept identical)', () => {
  const site = fs.readFileSync(path.join(ROOT, 'js', 'pool-discovery.js'), 'utf8');
  const bot = fs.readFileSync(path.join(ROOT, 'bot', 'src', 'pool-discovery.js'), 'utf8');
  assert.strictEqual(bot, site, 'copy js/pool-discovery.js to bot/src/pool-discovery.js (the bot update copies only the bot folder)');
});
