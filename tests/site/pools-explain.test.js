// Carl, 2026-12-08: "This pools explanation is kind of confusing. Put less words and move the FAQ and details lower
// on the page, but make sure they are included wherever transactions are happening."
// So: a short line at the top of Pools, a "How pools work" section at the bottom of the Pools view, and the facts a
// user needs right before they sign next to the Add liquidity button (fee can change up to 3%, adds are never locked).
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const ROOT = path.join(__dirname, '..', '..');
const read = f => fs.readFileSync(path.join(ROOT, f), 'utf8');
const html = read('index.html');
const words = s => s.replace(/<[^>]+>/g, ' ').trim().split(/\s+/).length;

test('the Pools intro is one short line with a link to How pools work', () => {
  const p = html.match(/<h2>Pools<\/h2><p data-i18n="pools\.intro">([\s\S]*?)<\/p>/);
  assert.ok(p, 'Pools intro paragraph');
  assert.ok(words(p[1]) <= 25, `intro has ${words(p[1])} words`);
  assert.match(p[1], /href="#howPools"/);
});

test('How pools work sits at the bottom of the page, after Your activity, and keeps the fee facts', () => {
  const at = html.indexOf('<section class="sec" id="howPools">');
  assert.ok(at > html.indexOf('<section class="sec" id="acts">'), 'after Your activity');
  assert.ok(at < html.indexOf('<p class="foot">'), 'before the footer');
  const faq = html.slice(at, html.indexOf('</section>', at));
  assert.match(faq, /never above 3%: the contract refuses more/);
  assert.match(faq, /at most 20% of the fee \(10% today\)/);
  assert.match(faq, /You can remove it any time\. Only the first deposit that opens a new pool on the Launch a pair page can need a lock/);
});

test('How pools work shows only in the Pools view', () => {
  assert.match(read('js/views.js'), /html:not\(\[data-view=pools\]\) #howPools\{display:none!important\}/);
});

test('the Add liquidity panel says, next to the button, that the fee can change and adds are never locked', () => {
  const add = html.match(/<div id="lAdd">[\s\S]*?<div id="lRem"/)[0];
  const go = add.indexOf('id="lGo"'), note = add.indexOf('data-i18n="liq.how"');
  assert.ok(note > go, 'note right under the button');
  assert.match(add, /never above 3%/);
  assert.match(add, /never locks your tokens/);
});

test('the launch rules (when a lock is needed) are still on the Launch a pair panel', () => {
  const launch = html.match(/<section class="sec" id="launch"[\s\S]*?<\/section>/)[0];
  assert.match(launch, /80% of it is locked for at least 12 months/);
});
