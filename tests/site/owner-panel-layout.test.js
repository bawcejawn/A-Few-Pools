// Carl (2026-12-09): the Owner panel was one long list; it should be organized, easy to move around in, and the action
// buttons easy to find. It now has five numbered sections with a jump list at the top, one card per action. Nothing
// about what the buttons do changed: every id the scripts use is still there, inside the owner-only box.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const ROOT = path.join(__dirname, '..', '..');
const src = f => fs.readFileSync(path.join(ROOT, f), 'utf8');
const html = src('index.html');
const box = html.slice(html.indexOf('id="ownerBox"'), html.indexOf('id="hoAcceptBox"'));
const groupOf = id => { const i = box.indexOf(`id="${id}"`); assert.ok(i > 0, id + ' is in the owner box'); return [...box.slice(0, i).matchAll(/<section class="ownGrp" id="(\w+)"/g)].pop()[1]; };

test('five sections, in order, each reachable from the jump list', () => {
  const groups = [...box.matchAll(/<section class="ownGrp" id="(\w+)"/g)].map(m => m[1]);
  assert.deepStrictEqual(groups, ['ownMoney', 'ownReq', 'ownPools', 'ownCode', 'ownRole']);
  const jump = box.match(/<nav class="ownJump"[^>]*>([\s\S]*?)<\/nav>/)[1];
  assert.deepStrictEqual([...jump.matchAll(/href="#(\w+)"/g)].map(m => m[1]), groups);
  assert.ok(box.indexOf('class="ownJump"') < box.indexOf('id="ownMoney"'), 'the jump list is at the top');
});

test('every action sits in the section it belongs to', () => {
  const want = {
    ownMoney: ['feeBody', 'fsAddr', 'fsGo', 'incBox', 'incGo', 'incDays', 'incBody', 'incFeeBody'],
    ownReq: ['bkOwner', 'bkWaitBody', 'vtOpen', 'vtItem', 'vtOpenBtn'],
    ownPools: ['cA', 'cB', 'cFee', 'cAx', 'cBx', 'cAmtA', 'cAmtB', 'cGo', 'pfPool', 'pfFee', 'pfOwner', 'pfGo', 'pzNow', 'pzGo'],
    ownCode: ['upNow', 'upAnnounce', 'upCancel', 'upSend', 'upFile', 'bkUp', 'bkAnnounce', 'bkCancel', 'bkUpSend', 'bkUpFile', 'bkSetup', 'bkSend', 'bkFile', 'vtSetup', 'vtSend', 'vtFile', 'slSetup', 'slSend', 'slFile', 'obSetup', 'obSend', 'obFile'],
    ownRole: ['hoBox', 'hoNow', 'hoAddr', 'hoPropose', 'hoCancel'],
  };
  for (const [g, ids] of Object.entries(want)) for (const id of ids) {
    assert.strictEqual(groupOf(id), g, id + ' is in ' + g);
    assert.strictEqual((html.match(new RegExp(`id="${id}"`, 'g')) || []).length, 1, id + ' appears once');
  }
});

test('the tools that need the v2+ pool still hide together when it is not readable', () => {
  const js = src('js/pools.js');
  assert.match(js, /document\.querySelectorAll\('#ownerBox \[data-v2\]'\)\.forEach\(el => \{ el\.hidden = !V2; \}\); if \(!V2\) return;/);
  // every v2 tool starts hidden, as the old single wrapper did, so a v1 contract never shows buttons that would fail
  const v2 = [...box.matchAll(/<(?:section|div) [^>]*data-v2[^>]*>/g)].map(m => m[0]);
  assert.strictEqual(v2.length, 5);
  for (const tag of v2) assert.match(tag, / hidden[ >]/, tag + ' starts hidden');
  for (const g of ['ownReq', 'ownCode', 'ownRole']) assert.match(box, new RegExp(`<section class="ownGrp" id="${g}" data-v2 hidden`), g + ' hides as a whole');
  // the pool-fees card keeps the old id v2Box (the integration test waits on it)
  const card = id => { const i = box.lastIndexOf('<div class="ownCard"', box.indexOf(`id="${id}"`)); return box.slice(i, box.indexOf('>', i) + 1); };
  assert.strictEqual(card('pfGo'), '<div class="ownCard" id="v2Box" data-v2 hidden>');
  assert.strictEqual(card('pzGo'), '<div class="ownCard" id="ownPause" data-v2 data-danger hidden>');
  // in the Pools section only fees and pause need v2: Create a pool always shows, as before
  const pools = box.slice(box.indexOf('id="ownPools"'), box.indexOf('id="ownCode"'));
  assert.ok(!/id="ownPools" data-v2/.test(pools));
  assert.match(pools, /<div class="ownCard" id="ownCreate">/);
  // a hidden card or section stays hidden even though the cards are laid out in a grid
  assert.match(src('css/views.css'), /#ownerBox \.ownGrp\[hidden\],#ownerBox \.ownCard\[hidden\]\{display:none!important\}/);
});

test('owner-only and untranslated, as before', () => {
  assert.match(html, /id="ownerBox" hidden data-i18n-skip/);
  assert.ok(/data-i18n-skip/.test(html.match(/<div[^>]*id="hoAcceptBox"[^>]*>/)[0]));
});

test('Contracts: a short how-to, then Upgrades (announce = step 1, send the file = step 2), then One-time setups', () => {
  const code = box.slice(box.indexOf('id="ownCode"'), box.indexOf('id="ownRole"'));
  const help = code.slice(code.indexOf('class="ownHelp"'), code.indexOf('class="ownSub"'));
  assert.match(help, /How an upgrade works/); assert.strictEqual((help.match(/<li>/g) || []).length, 3); assert.match(help, /Cancel/);
  const up = code.indexOf('>Upgrades</h4>'), once = code.indexOf('>One-time setups</h4>');
  assert.ok(code.indexOf('class="ownHelp"') < up && up < once);
  for (const id of ['upAnnounce', 'bkAnnounce', 'upSend', 'bkUpSend']) { const i = code.indexOf(`id="${id}"`); assert.ok(i > up && i < once, id + ' under Upgrades'); }
  for (const id of ['bkSetup', 'vtSetup', 'slSetup', 'obSetup']) assert.ok(code.indexOf(`id="${id}"`) > once, id + ' under One-time setups');
  // step 1 (announce) comes before step 2 (send) on both cards; button words unchanged (runbooks and tests name them)
  for (const [a, b] of [['upAnnounce', 'upSend'], ['bkAnnounce', 'bkUpSend']]) assert.ok(code.indexOf(`id="${a}"`) < code.indexOf(`id="${b}"`));
  for (const t of ['>Announce upgrade<', '>Cancel upgrade<', '>Send prepared upgrade<', '>Announce Baskets upgrade<', '>Cancel Baskets upgrade<', '>Send prepared Baskets upgrade<']) assert.ok(code.includes(t), t);
  assert.match(code, /All one-time setups are done\./);
  assert.match(src('css/views.css'), /#ownerBox \.ownCards:not\(:has\(\.ownCard:not\(\[hidden\]\)\)\) \.ownNone\{display:block\}/);
});

test('an open upgrade window is highlighted on its card', () => {
  const js = src('js/pools.js');
  assert.match(js, /\$\('upNow'\)\.classList\.toggle\('open', !!a && now >= Number\(V2\.up\.allowed_from\) && now <= Number\(V2\.up\.allowed_until\)\)/);
  assert.match(js, /el\.classList\.toggle\('open', open\);/);
  assert.match(src('css/views.css'), /#ownerBox \.ownState\.open\{/);
});
