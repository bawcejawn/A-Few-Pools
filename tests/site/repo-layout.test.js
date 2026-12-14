// Keeps the top level of the repo tidy (Carl asked for it on 2026-12-02).
// The website is served straight from the repo root, so pages and Pages/browser files must stay at the top;
// everything else belongs in a folder. A new top-level file or folder fails this test until it is added here
// AND to the "Where things are" map in README.md.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const ROOT = path.join(__dirname, '..', '..');

const ALLOWED = [
  // website pages (live afewpools.com addresses)
  'index.html', 'learn.html', 'roadmap.html', 'install.html', 'market.html', 'route.html', 'vhp.html', 'tokens.html', 'explorer.html', 'holders.html', 'bot.html', 'terms.html', 'pools.html', 'rebalance.html', 'baskets.html', 'dust.html', 'koincity.html', 'launch.html', 'owner.html', 'swap-box.html', 'press.html', 'embed.html', 'swap.html', 'liquidity.html', 'escrow.html', 'cross-chain.html',
  // GitHub Pages and browser files that must sit at the root
  'CNAME', '.nojekyll', 'robots.txt', 'sitemap.xml', 'sw.js', 'manifest.webmanifest', '.well-known',
  // folders
  'js', 'css', 'img', 'vendor', 'kt', 'bot', 'contracts', 'scripts', 'tests', 'integration', 'docs', '.claude', '.cursor', '.github', 'workers', 'ai-engine',
  // project notes Claude reads by name, plus repo basics
  'CLAUDE.md', 'AGENTS.md', 'STATUS.md', 'TASKS.md', 'PROGRESS.md', 'LESSONS.md', 'NOTES.md', 'README.md', 'LICENSE', 'LICENSE-MIT', 'package.json', '.env.example',
  '.gitignore', '.gitattributes',
];
// Only files git tracks count, so local things on a PC (.vscode, .cursor, node_modules, .kit) never fail the check.
const { spawnSync } = require('child_process');
const tracked = () => {
  const r = spawnSync('git', ['ls-files'], { cwd: ROOT, encoding: 'utf8' });
  return r.status === 0 ? [...new Set(r.stdout.split(/\r?\n/).filter(Boolean).map(f => f.split('/')[0]))] : null;
};

test('nothing new at the top of the repo without a place in the README map', (t) => {
  const top = tracked();
  if (!top) return t.skip('git not available');
  const extra = top.filter(n => !ALLOWED.includes(n));
  assert.deepEqual(extra, [], 'new top-level entries: put them in a folder, or add them to ALLOWED and the README "Where things are" map');
});

test('every allowed top-level page, file and folder still exists (old links keep working)', () => {
  for (const n of ALLOWED) assert.ok(fs.existsSync(path.join(ROOT, n)), `${n} is missing`);
});

test('README "Where things are" names every top-level entry', () => {
  const readme = fs.readFileSync(path.join(ROOT, 'README.md'), 'utf8');
  const missing = ALLOWED.filter(n => !['.gitignore', '.gitattributes'].includes(n) && !readme.includes('`' + n + '`') && !readme.includes('`' + n + '/'));
  assert.deepEqual(missing, []);
});

test('the bot update still finds the 3 files it copies from outside bot/', () => {
  const src = fs.readFileSync(path.join(ROOT, 'bot', 'src', 'update.js'), 'utf8');
  const m = src.match(/const OUTSIDE = \[([^\]]*)\]/);
  assert.ok(m, 'OUTSIDE list not found in bot/src/update.js');
  const files = [...m[1].matchAll(/'([^']+)'/g)].map(x => x[1]);
  assert.equal(files.length, 3);
  for (const f of files) assert.ok(fs.existsSync(path.join(ROOT, f)), `${f} is missing; update-bot.bat would install a broken bot`);
  assert.ok(fs.existsSync(path.join(ROOT, 'bot', 'src', 'bot.js')), 'update.js refuses a download without bot/src/bot.js');
});
