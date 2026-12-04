// bot.html shows which commit the bot runs, from the status file (outside data): only a 40-hex commit id is ever
// put into a link; anything else shows a plain "not reported yet".
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const ROOT = path.join(__dirname, '..', '..');
const C = '0123456789abcdef0123456789abcdef01234567';

async function render(version) {
  const els = {};
  const el = id => els[id] || (els[id] = { id, innerHTML: '', textContent: '', className: '', hidden: false, href: '', onclick: null });
  const status = { at: new Date().toISOString(), koin: 10, vhp: 1, mana: 5, mode: 'live', paused: false, totals: {}, today: {}, version };
  const ctx = {
    console, setInterval: () => 0, setTimeout, document: { getElementById: el },
    fetch: async url => (String(url).includes('status.json') ? { ok: true, json: async () => JSON.parse(JSON.stringify(status)) } : { ok: true, text: async () => '' }),
  };
  ctx.window = ctx;
  vm.createContext(ctx);
  vm.runInContext(fs.readFileSync(path.join(ROOT, 'js', 'dashboard.js'), 'utf8'), ctx, { filename: 'dashboard.js' });
  for (let i = 0; i < 10; i++) await new Promise(r => setImmediate(r));
  return el('versionNote');
}

test('a reported commit links to it and to what is new on main since', async () => {
  const v = await render({ commit: C, at: '2026-12-01T22:30:00.000Z' });
  assert.match(v.innerHTML, new RegExp(`/commit/${C}"`));
  assert.match(v.innerHTML, new RegExp(`/compare/${C}\\.\\.\\.main"`));
  assert.match(v.innerHTML, /<code>0123456<\/code>/);
});

test('no version, or anything that is not a 40-hex commit, is plain text', async () => {
  for (const bad of [undefined, null, {}, { commit: 'main' }, { commit: '"><img src=x onerror=1>' + C }, { commit: 'javascript:alert(1)' }]) {
    const v = await render(bad);
    assert.strictEqual(v.innerHTML, '', JSON.stringify(bad));
    assert.match(v.textContent, /not reported yet/);
  }
});

test('a hostile install time cannot inject markup', async () => {
  for (const at of ['<img src=x>', '2026-12-01T22:30:00.000Z<img src=x>']) {
    const v = await render({ commit: C, at });
    assert.ok(!/<img/i.test(v.innerHTML), at);
  }
});

test('bot.html has the versionNote line and loads the new dashboard.js', () => {
  const html = fs.readFileSync(path.join(ROOT, 'bot.html'), 'utf8');
  assert.match(html, /id="versionNote"/);
  // owner-only (Carl 2026-12-04): the version line sits inside the owner block, hidden until Owner sign-in
  assert.match(html, /<div id="ownerCtl" hidden>\s*<p[^>]*id="versionNote"/);
  // the stamp must be newer than the last one before this change (202612020150), so browsers fetch the new file
  const v = Number((html.match(/js\/dashboard\.js\?v=(\d+)/) || [])[1]);
  assert.ok(v > 202612020150, 'dashboard.js ?v= stamp not bumped');
});
