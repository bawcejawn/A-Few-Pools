// bot.html says whether the bot is watching and why it did not trade (status "watch" block, outside data),
// so a quiet night looks different from a broken bot.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const ROOT = path.join(__dirname, '..', '..');

async function render(extra) {
  const els = {};
  const el = id => els[id] || (els[id] = { id, innerHTML: '', textContent: '', className: '', hidden: false, href: '', onclick: null });
  const status = { at: new Date().toISOString(), koin: 10, vhp: 1, mana: 5, mode: 'live', paused: false, totals: {}, today: {}, ...extra };
  const ctx = {
    console, setInterval: () => 0, setTimeout, document: { getElementById: el },
    fetch: async url => (String(url).includes('status.json') ? { ok: true, json: async () => JSON.parse(JSON.stringify(status)) } : { ok: true, text: async () => '' }),
  };
  ctx.window = ctx;
  vm.createContext(ctx);
  vm.runInContext(fs.readFileSync(path.join(ROOT, 'js', 'dashboard.js'), 'utf8'), ctx, { filename: 'dashboard.js' });
  for (let i = 0; i < 10; i++) await new Promise(r => setImmediate(r));
  return { note: el('watchNote'), state: el('stateLine') };
}
const W = { minutes: 30, scans: 590, errors: 0, lastScanAt: new Date().toISOString(), vhpBestPct: 0.003, vhpBuyAtPct: 1, loopBestKoin: 0.0002, loopMinKoin: 0.001 };

test('a quiet but working bot: checks, best gaps vs triggers, and "waited"', async () => {
  const { note, state } = await render({ watch: W });
  assert.strictEqual(note.hidden, false);
  assert.match(note.textContent, /Watching: 590 price checks in the 30 min before this report\./);
  assert.match(note.textContent, /Best VHP gap seen: 0\.00% \(buys at 1%\+\)/);
  assert.match(note.textContent, /Best KOIN loop seen: \+0\.0002 KOIN \(needs \+0\.001 KOIN\)/);
  assert.match(note.textContent, /so it waited/);
  assert.strictEqual(state.textContent, 'Running');
});

test('a gap at its trigger says it traded or tried to', async () => {
  const { note } = await render({ watch: { ...W, loopBestKoin: 0.5 } });
  assert.match(note.textContent, /reached its trigger/);
});

test('no finished price check marks the bot as not checking prices', async () => {
  const { note, state } = await render({ watch: { ...W, scans: 0, errors: 12 } });
  assert.match(note.textContent, /No price check finished/);
  assert.match(note.textContent, /12 errors/);
  assert.strictEqual(state.textContent, 'Running, but not checking prices');
  assert.match(state.className, /bad/);
});

test('older bots, paused bots and junk show no watch line', async () => {
  for (const extra of [{}, { watch: null }, { watch: 'x' }, { watch: { scans: '<img src=x>' } }, { paused: true, watch: W }]) {
    const { note } = await render(extra);
    assert.strictEqual(note.hidden, true, JSON.stringify(extra));
    assert.strictEqual(note.innerHTML, '');
  }
});

test('bot.html has the watch line', () => {
  assert.match(fs.readFileSync(path.join(ROOT, 'bot.html'), 'utf8'), /id="watchNote"/);
});
