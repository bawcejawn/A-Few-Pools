// Since 2026-12-10 the site's data comes from data.afewpools.com (Cloudflare R2, uploaded by the PC job runner),
// never from GitHub: a page that still reads raw.githubusercontent.com or the old status repo would show nothing.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const ROOT = path.join(__dirname, '..', '..');

test('no page or script reads its data from GitHub', () => {
  const files = [...fs.readdirSync(path.join(ROOT, 'js')).filter(f => f.endsWith('.js')).map(f => 'js/' + f), ...fs.readdirSync(ROOT).filter(f => f.endsWith('.html'))];
  for (const f of files) {
    const s = fs.readFileSync(path.join(ROOT, f), 'utf8');
    assert.ok(!/raw\.githubusercontent\.com/.test(s), `${f} still reads raw.githubusercontent.com`);
    assert.ok(!/A-Few-Pools-status/.test(s), `${f} still reads the old status repo`);
  }
});

test('data reads use one URL per minute or longer, so Cloudflare can cache them', () => {
  for (const f of ['js/dashboard.js', 'js/holders.js', 'js/pools.js']) {
    const s = fs.readFileSync(path.join(ROOT, f), 'utf8');
    assert.ok(!/data\.afewpools\.com[^\n]*\?t=' \+ Date\.now\(\)/.test(s) && !/RAW \+ '[\w.-]+\?t=' \+ Date\.now\(\)/.test(s) && !/\?t=\$\{Date\.now\(\)\}/.test(s), `${f} busts the cache on every read`);
  }
});

test('pages no longer tell visitors the data comes from GitHub jobs or branches', () => {
  // Since 2026-12-10 the PC job runner makes and uploads the data; wording about a GitHub job, the bot-status branch or a
  // GitHub token in the bot's config is out of date and sends people (and Carl) looking in the wrong place.
  const files = [...fs.readdirSync(path.join(ROOT, 'js')).filter(f => f.endsWith('.js')).map(f => 'js/' + f), ...fs.readdirSync(ROOT).filter(f => f.endsWith('.html'))];
  for (const f of files) {
    const s = fs.readFileSync(path.join(ROOT, f), 'utf8');
    assert.ok(!/GitHub job/i.test(s), `${f} still says "GitHub job"`);
    assert.ok(!/branch <code>bot-status<\/code>|bot-status branch/.test(s), `${f} still points at the bot-status branch`);
    assert.ok(!/needs a GitHub token in config\.json/.test(s), `${f} still says the bot needs a GitHub token`);
  }
});
