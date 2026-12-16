// Carl, 2026-12-15: the Bot page's Recent trades and results showed "1A7ix1..." for DRUGS (a loop start token since
// that day). DRUGS, KOINDX and MK read by name on the Bot page now; unknown tokens still show a short address.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const ROOT = path.join(__dirname, '..', '..');
require('../../js/bottrades.js');
const { BotTrades } = globalThis;
const TOK = { DRUGS: '1A7ix1dr77wUVD3XtCwbthbysT5LeB1CeG', KOINDX: '1DdERbxQte8XCwLQT8KVDyq1NJo5EGhpdg', MK: '1HMmpaijocfMvTXDZ6hchQdqDfg2YoFdca' };

test('Recent trades name the loop start tokens', () => {
  for (const [name, id] of Object.entries(TOK)) assert.strictEqual(BotTrades.sym(id), name);
  assert.strictEqual(BotTrades.sym('1Fck65EpAr8za7FAHipC3wKdZswabGHHNM'), '1Fck65…');
});

test('the results cards name the loop start tokens too', () => {
  const src = fs.readFileSync(path.join(ROOT, 'js', 'dashboard.js'), 'utf8');
  const line = src.split('\n').find(l => l.includes('const NAMES = {'));
  for (const [name, id] of Object.entries(TOK)) assert.ok(line.includes(`'${id}': '${name}'`), name + ' missing in dashboard.js NAMES');
});

// Carl, 2026-12-15: the bot's holdings sit in a closed bar at the bottom of the Bot page (with the KOIN and mana that
// "Right now" showed). Balances are read from the chain only while the bar is open.
const vm = require('vm');
const enc = n => { const b = [8]; let v = BigInt(n); do { let c = Number(v & 127n); v >>= 7n; if (v) c |= 128; b.push(c); } while (v); return Buffer.from(b).toString('base64'); };
async function runPage(open, bals) {
  const els = {}, reads = [];
  const el = id => els[id] || (els[id] = { id, innerHTML: '', textContent: '', className: '', hidden: false, href: '', onclick: null, open: id === 'holdings' ? open : undefined });
  const ctx = {
    console, setInterval: () => 0, setTimeout, btoa: s => Buffer.from(s, 'binary').toString('base64'), atob: s => Buffer.from(s, 'base64').toString('binary'),
    document: { getElementById: el },
    POOLS_CONFIG: { feeTo: '17sSArs9dkLDbDjt9Vj3vjKz3Uw3o7pvQJ' },
    fetch: async (url, o) => {
      if (String(url).includes('api.koinos.io')) {
        const q = JSON.parse(o.body); reads.push(q.params.contract_id || q.method);
        if (q.method === 'chain.get_account_rc') return { json: async () => ({ result: { rc: '30000000000' } }) };
        const id = q.params.contract_id;
        if (bals[id] === 'fail') return { json: async () => ({ error: { message: 'down' } }) };
        return { json: async () => ({ result: { result: bals[id] ? enc(bals[id]) : '' } }) };
      }
      return { ok: false, json: async () => ({}), text: async () => '' };
    },
  };
  ctx.window = ctx;
  vm.createContext(ctx);
  vm.runInContext(fs.readFileSync(path.join(ROOT, 'js', 'dashboard.js'), 'utf8'), ctx, { filename: 'dashboard.js' });
  for (let i = 0; i < 20; i++) await new Promise(r => setImmediate(r));
  return { el, reads };
}

test('holdings bar: KOIN and mana plus each token held, read live; closed bar makes no token reads', async () => {
  const bals = { '19GYjDBVXU7keLbYvMLazsGQn3GTWHjHkK': 1234500000000, [TOK.DRUGS]: 150000000, [TOK.MK]: 12345, '12Y5vW6gk8GceH53YfRkRre2Rrcsgw7Naq': 'fail' };
  const open = await runPage(true, bals);
  const now = open.el('now').innerHTML, other = open.el('holdOther').innerHTML, note = open.el('holdNote').textContent;
  assert.match(now, /12,345/); assert.match(now, /KOIN in the bot/); assert.match(now, /300/);
  assert.match(other, /<b>1\.50<\/b><span>DRUGS<\/span>/);
  assert.match(other, /<b>0\.00012345<\/b><span>MK<\/span>/);
  assert.ok(!other.includes('KOINDX'), 'zero balances get no tile');
  assert.match(note, /None held: .*KOINDX/);
  assert.match(note, /Could not read VHP just now/);
  const closed = await runPage(false, bals);
  assert.ok(!closed.reads.includes(TOK.DRUGS), 'closed bar must not read token balances');
  assert.strictEqual(closed.el('holdOther').innerHTML, '');
});

test('bot.html: holdings bar is closed by default, sits at the bottom, and "Right now" is gone', () => {
  const html = fs.readFileSync(path.join(ROOT, 'bot.html'), 'utf8');
  assert.ok(!/<h2>Right now<\/h2>/.test(html));
  assert.match(html, /<details class="holdBar" id="holdings">/);
  assert.ok(!/<details[^>]*id="holdings"[^>]*\sopen/.test(html), 'starts closed');
  assert.ok(html.indexOf('id="holdings"') > html.indexOf('id="spark"'), 'below everything else');
  for (const id of ['now', 'nowNote', 'holdOther', 'holdNote']) assert.ok(html.includes(`id="${id}"`), id);
});
