// Pocket Signer (a web signer in its own tab at https://pocket-signer.pages.dev/) as an extra Koinos wallet.
// The client is the pinned Koinos Tools file vendor/pocket-link-*.js (MIT); these tests run it against a fake
// Pocket Signer tab and check the message rules: wrong origin ignored, wrong source ignored, a changed transaction
// refused, posts only to Pocket Signer's exact origin, refusals and disconnects handled. Plus the site wiring.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..', '..');
const read = (f) => fs.readFileSync(path.join(ROOT, f), 'utf8');
const VENDOR = fs.readdirSync(path.join(ROOT, 'vendor')).filter((f) => /^pocket-link-.*\.js$/.test(f));
const POCKET = 'https://pocket-signer.pages.dev';
const ME = '1AbCdEfGhJkLmNpQrStUvWxYz123456';
const OTHER = '1ZyXwVuTsRqPnMkJhGfEdCbA987654';

// ---- a fake browser, set up before the module loads (it starts listening at import) ----
const posted = []; // [{ msg, origin }] sent to the Pocket Signer tab
let handler = null;
const events = [];
const pocketWin = { closed: false, location: { href: 'about:blank' }, postMessage: (msg, origin) => posted.push({ msg, origin }), focus() {} };
const store = new Map();
globalThis.sessionStorage = { getItem: (k) => store.get(k) ?? null, setItem: (k, v) => store.set(k, String(v)), removeItem: (k) => store.delete(k) };
globalThis.location = { search: '', hostname: 'afewpools.com', origin: 'https://afewpools.com' };
const bars = [];
globalThis.document = {
  dispatchEvent: (e) => events.push(e.type),
  getElementById: () => null,
  createElement: () => {
    const el = { children: [], listeners: {}, setAttribute() {}, append: (...c) => el.children.push(...c), addEventListener: (t, f) => { el.listeners[t] = f; }, remove() {} };
    return el;
  },
  body: { append: (el) => bars.push(el) },
};
globalThis.window = { addEventListener: (t, f) => { if (t === 'message') handler = f; }, open: () => pocketWin };

let P;
test.before(async () => {
  assert.strictEqual(VENDOR.length, 1, 'exactly one pinned Pocket Signer client in vendor/');
  P = await import('data:text/javascript,' + encodeURIComponent(read('vendor/' + VENDOR[0])));
  assert.ok(handler, 'the client listens for messages');
  assert.ok(P.openPocket(), 'opens the Pocket Signer tab');
  assert.strictEqual(pocketWin.location.href, POCKET + '/', 'a new tab is sent to Pocket Signer itself');
  say({ type: 'hello', address: '' });
});

function say(data, { origin = POCKET, source = pocketWin } = {}) {
  handler({ origin, source, data: { protocol: 'pocket-signer/1', ...data } });
}
const lastPost = (type) => [...posted].reverse().find((p) => p.msg.type === type);
const tick = () => new Promise((r) => setImmediate(r));

const tx = () => ({
  id: '0x1220aa',
  header: { chain_id: 'EiBZK_GGVP0H_fXVAM3j6EAuz3-B-l3ejxRSewi7qIBfSA==', rc_limit: '800000000', nonce: 'KAE=', operation_merkle_root: 'EiA=', payer: ME },
  operations: [{ call_contract: { contract_id: '1Pool', entry_point: 1, args: 'AA==' } }],
  signatures: [],
});

test('an answer from the wrong origin, or from another window, is ignored', async () => {
  let got = null;
  const p = P.pocketAccounts().then((a) => { got = a; });
  await tick();
  const ask = lastPost('accounts');
  assert.ok(ask && /^[A-Za-z0-9_-]{1,64}$/.test(ask.msg.id), 'asks with a safe random id');
  say({ type: 'accounts', id: ask.msg.id, accounts: [OTHER] }, { origin: 'https://evil.example' });
  say({ type: 'accounts', id: ask.msg.id, accounts: [OTHER] }, { origin: 'https://pocket-signer.pages.dev.evil.example' });
  say({ type: 'accounts', id: ask.msg.id, accounts: [OTHER] }, { source: { postMessage() {} } });
  await tick();
  assert.strictEqual(got, null, 'nothing accepted yet');
  say({ type: 'accounts', id: ask.msg.id, accounts: [ME] });
  await p;
  assert.deepStrictEqual(got, [ME]);
  say({ type: 'hello', address: ME });
});

test('another Pocket Signer window cannot take over a live link', async () => {
  const intruder = { closed: false, postMessage: (msg, origin) => posted.push({ msg, origin, intruder: true }), focus() {} };
  say({ type: 'hello', address: OTHER }, { source: intruder });
  const p = P.pocketSigner(ME).signTransaction(tx());
  await tick();
  const ask = lastPost('sign');
  assert.ok(ask && !ask.intruder, 'the request still goes to the linked tab');
  say({ type: 'refused', id: ask.msg.id, message: 'no' });
  await assert.rejects(p, /no/);
});

test('a signed transaction that was changed is refused', async () => {
  const bad = [
    (t) => { t.operations[0].call_contract.args = 'AQ=='; },
    (t) => { t.header.rc_limit = '3000000000'; },
    (t) => { t.id = '0x1220bb'; },
    (t) => { t.signatures.push('sig2'); }, // two new signatures
    (t) => { t.operations.push({ call_contract: { contract_id: '1Evil', entry_point: 2, args: '' } }); },
  ];
  for (const change of bad) {
    const sent = tx();
    const p = P.pocketSigner(ME).signTransaction(sent);
    await tick();
    const ask = lastPost('sign');
    assert.deepStrictEqual(ask.msg.transaction, sent, 'the transaction is sent as it is');
    const back = JSON.parse(JSON.stringify(sent));
    back.signatures.push('sig1');
    change(back);
    say({ type: 'signed', id: ask.msg.id, transaction: back });
    await assert.rejects(p, /different transaction/);
  }
});

test('an old signature that was changed is refused', async () => {
  const sent = { ...tx(), signatures: ['first'] };
  const p = P.pocketSigner(ME).signTransaction(sent);
  await tick();
  const ask = lastPost('sign');
  say({ type: 'signed', id: ask.msg.id, transaction: { ...sent, signatures: ['changed', 'second'] } });
  await assert.rejects(p, /different transaction/);
});

test('the same transaction with exactly one more signature is accepted', async () => {
  const sent = tx();
  const p = P.pocketSigner(ME).signTransaction(sent);
  await tick();
  const ask = lastPost('sign');
  say({ type: 'signed', id: ask.msg.id, transaction: { ...sent, signatures: ['sig1'] } });
  const signed = await p;
  assert.deepStrictEqual(signed, { ...sent, signatures: ['sig1'] });
});

test('a refusal or the site\'s own Cancel leaves nothing signed, and Pocket Signer is told to stop', async () => {
  let p = P.pocketSigner(ME).signTransaction(tx());
  await tick();
  let ask = lastPost('sign');
  say({ type: 'refused', id: ask.msg.id, message: '<b>No</b> thanks' });
  await assert.rejects(p, (e) => e.message === '<b>No</b> thanks'); // plain text: the page shows it with textContent
  assert.strictEqual(lastPost('cancel').msg.id, ask.msg.id);

  p = P.pocketSigner(ME).signTransaction(tx());
  await tick();
  ask = lastPost('sign');
  const bar = bars[bars.length - 1];
  const cancel = bar.children.find((c) => c && c.textContent === 'Cancel');
  assert.ok(bar.children.some((c) => c && c.textContent === 'Go to Pocket Signer'), 'the waiting bar offers to go to Pocket Signer');
  cancel.listeners.click();
  await assert.rejects(p, /Nothing was signed/);
  assert.strictEqual(lastPost('cancel').msg.id, ask.msg.id);
});

test('a wallet other than the connected one is not signed for', async () => {
  await assert.rejects(P.pocketSigner(OTHER).signTransaction(tx()), /another wallet open/);
});

test('a disconnect in Pocket Signer is noticed: open requests fail and the page is told', async () => {
  const p = P.pocketSigner(ME).signTransaction(tx());
  await tick();
  say({ type: 'disconnected' }, { origin: 'https://evil.example' });
  await tick();
  assert.ok(!events.includes('koinos-tools:pocket-disconnected'), 'a fake disconnect from another site is ignored');
  say({ type: 'disconnected' });
  await assert.rejects(p, /disconnected/);
  assert.ok(events.includes('koinos-tools:pocket-disconnected'));
});

test('a blocked pop-up is reported: openPocket() returns false and connecting says so', async () => {
  P.resetPocketLink();
  const realOpen = globalThis.window.open;
  globalThis.window.open = () => null;
  try {
    assert.strictEqual(P.openPocket(), false);
    await assert.rejects(P.pocketAccounts(), /blocked the Pocket Signer tab\. Allow pop-ups for this site/);
  } finally {
    globalThis.window.open = realOpen;
  }
});

test('Pocket Signer is only ever posted to at its exact origin, never "*"', () => {
  assert.ok(posted.length > 5);
  for (const p of posted) assert.strictEqual(p.origin, POCKET);
});

// ---- the site's wiring ----
const pools = read('js/pools.js');
const index = read('index.html');
const bridge = read('js/pocket.js');

test('the pinned client is loaded as is, through js/pocket.js only', () => {
  const src = read('vendor/' + VENDOR[0]);
  assert.match(src, /^\/\/ Pocket Signer link from Koinos Tools \(github\.com\/bawcejawn\/Koinos-Tools\), MIT License/);
  assert.match(src, /export const POCKET_ORIGIN = 'https:\/\/pocket-signer\.pages\.dev';/);
  assert.match(read('vendor/SHA256SUMS'), new RegExp('vendor/' + VENDOR[0].replace(/\./g, '\\.')));
  assert.ok(fs.existsSync(path.join(ROOT, 'vendor', 'LICENSE-pocket-link')));
  assert.ok(bridge.includes(`from '../vendor/${VENDOR[0]}'`), 'js/pocket.js imports the pinned file');
  assert.match(index, /<script type="module" src="js\/pocket\.js\?v=\d+"><\/script>\s*<script src="js\/pools\.js/);
  assert.ok(!/postMessage\([^)]*'\*'/.test(src + bridge + pools), 'never posts to "*"');
});

test('the wallet menu offers "Use Pocket Signer" next to Kondor, without removing the others', () => {
  const nav = read('js/site-nav.js');
  for (const k of ['wConnect', 'wConnectKV', 'wConnectPS']) assert.ok(nav.includes(`data-k="${k}"`), k);
  assert.match(nav, /data-k="wConnectPS" data-go="pocket" role="menuitem">Use Pocket Signer/);
  assert.match(index, /id="wConnectPS" type="button"[^>]*>Use Pocket Signer</);
  assert.match(pools, /\$\('wConnectPS'\)\.onclick = guarded\(connectPS\)/);
});

test('the tab is opened straight from the click, before anything is awaited', () => {
  const body = pools.slice(pools.indexOf('function connectPS()'), pools.indexOf('// Pocket Signer was disconnected there'));
  assert.ok(body.indexOf('P.openPocket()') > 0 && body.indexOf('P.openPocket()') < body.indexOf('await'), 'openPocket comes before any await');
});

test('sending signs once in Pocket Signer and this page sends it; owner uploads stay Kondor only', () => {
  const s = pools.slice(pools.indexOf('async function send('), pools.indexOf('function getActs()'));
  assert.match(s, /AFPPocket\.pocketSigner\(W\.address\)\.signTransaction\(/);
  assert.match(s, /provider\.sendTransaction\(signed, true\)/);
  assert.ok(s.indexOf('manaLimit(') < s.indexOf('pocketSigner('), 'the mana limit is set before signing: one request, no dry run');
  assert.strictEqual((pools.match(/viaKV\(W\.address\) \|\| viaWC\(W\.address\) \|\| viaPS\(W\.address\)\) throw/g) || []).length, 3);
});

test('only the address and the choice "pocket" are remembered; no key field anywhere', () => {
  const c = pools.slice(pools.indexOf('function connectPS()'), pools.indexOf('// ---- KOIN Vault'));
  assert.ok(!/sessionStorage|localStorage\.setItem/.test(c.replace(/localStorage\.removeItem\('kc-wallet'\)/, '')), 'only saveAccts / useAccount store anything');
  assert.match(c, /via: 'pocket'/);
  assert.ok(!/(private[ -]?key|\bWIF\b|seed phrase)[^<]*<\/label>|type="password"/i.test(index), 'no key, WIF or seed input on the page');
});

test('a Pocket Signer disconnect stops this page from signing with that account', () => {
  assert.match(pools, /addEventListener\('koinos-tools:pocket-disconnected', \(\) => \{\s*if \(!W\.address \|\| !viaPS\(W\.address\)\) return;\s*W\.address = null;/);
});

// Pocket Signer moved to https://pocket-signer.pages.dev on 2026-12-10. The old GitHub addresses could be taken over by
// a stranger, so they must never be opened, posted to, trusted or linked again. Dated logs (PROGRESS.md and the
// docs/notes-archive-*.md history) may still mention them as history; everything else, bot docs included, may not.
const RETIRED = ['pocket-signer.github.io', 'bawcejawn.github.io'];
test('the retired pocket-signer.github.io and bawcejawn.github.io addresses appear nowhere in the site or its docs', () => {
  const skip = new Set(['node_modules', '.git']);
  const bad = [];
  const walk = (dir) => {
    for (const e of fs.readdirSync(path.join(ROOT, dir), { withFileTypes: true })) {
      const rel = path.join(dir, e.name);
      if (e.isDirectory()) { if (!skip.has(e.name)) walk(rel); continue; }
      if (!/\.(html|js|cjs|mjs|css|json|webmanifest|txt|toml|md|bat|ps1|sh|yml|yaml)$|^_headers$|^_redirects$|^CNAME$/.test(e.name)) continue;
      if (rel === path.join('tests', 'site', 'pocket-signer.test.js')) continue;
      if (rel === 'PROGRESS.md' || /^docs[\\/]notes-archive-.*\.md$/.test(rel)) continue;
      const text = fs.readFileSync(path.join(ROOT, rel), 'utf8');
      for (const old of RETIRED) if (text.includes(old)) bad.push(rel + ': ' + old);
    }
  };
  walk('.');
  assert.deepStrictEqual(bad, []);
});

test('the pinned client is the current Koinos Tools file, unedited, with its credit line and one origin', () => {
  const v = read('vendor/' + VENDOR[0]);
  assert.match(v.split('\n')[0], /^\/\/ Pocket Signer link from Koinos Tools \(github\.com\/bawcejawn\/Koinos-Tools\), MIT License\./);
  assert.match(v, /export const POCKET_ORIGIN = 'https:\/\/pocket-signer\.pages\.dev';/);
  assert.match(v, /sessionStorage/, 'random Pocket Signer tab name per site tab');
  assert.match(v, /STALE_LINK_MS = 90_000/, 'a quiet link may be replaced only after 90 seconds');
  assert.ok(!/koinos-pocket-signer'/.test(v), 'no fixed tab name');
  assert.ok(!/postMessage\([^)]*'\*'\)/.test(v), 'never posts to *');
  assert.match(read('js/pocket.js'), new RegExp("from '\\.\\./vendor/" + VENDOR[0].replace(/[.]/g, '\\.') + "'"));
});

test('"Use Pocket Signer" carries the one-line terms-and-privacy link (menu and wallet box), opening in a new tab', () => {
  const nav = read('js/site-nav.js');
  const line = 'Pocket Signer is a separate free tool. <a href="https://pocket-signer.pages.dev/legal.html" target="_blank" rel="noopener noreferrer">Its terms and privacy</a>.';
  assert.ok(nav.includes(line), 'wallet menu');
  assert.ok(nav.indexOf(line) > nav.indexOf('data-k="wConnectPS"') && nav.indexOf(line) < nav.indexOf('data-k="mm"'), 'right under Use Pocket Signer');
  assert.ok(index.includes(line), 'wallet box on the Pools page');
  assert.match(nav, /\[data-k=wConnectPS\]'\)\.hidden = !!KA; m\.querySelector\('\.psNote'\)\.hidden = !!KA;/, 'the note hides with the button once connected');
  for (const f of ['terms.html', 'privacy.html']) {
    assert.match(read(f), /Pocket Signer \(pocket-signer\.pages\.dev\) is a separate, free signer whose code is public under the MIT License\. When you use it, your key stays in its tab on your device; this site gets only\s+the public address you share and the transactions you sign there\. Its own terms apply:/, f);
  }
});

test('a blocked Pocket Signer tab gets the plain "allow pop-ups and tap again" message', () => {
  assert.match(pools, /if \(!P\.openPocket\(\)\) throw new Error\('Your browser blocked the Pocket Signer tab\. Allow pop-ups for this site and tap again\.'\)/);
});

test('?connect=pocket from another page opens the wallet menu at Pocket Signer and does not press it', () => {
  const app = read('js/app.js');
  const line = app.split('\n').find((l) => l.includes("cw === 'pocket'"));
  assert.ok(line, 'app.js handles ?connect=pocket');
  assert.match(line, /\.navW > button/);
  assert.match(line, /\[data-k="wConnectPS"\]'\); if \(it\) it\.focus\(\)/);
  assert.ok(!/wConnectPS'\)\.click\(\)|\[data-k="wConnectPS"\]'\)\.click\(\)/.test(line), 'never clicks the Pocket Signer item itself');
});

test('an address Kondor shares again signs with Kondor, not Pocket Signer', () => {
  const c = pools.slice(pools.indexOf('async function connect()'), pools.indexOf('async function wcClient()'));
  assert.match(c, /for \(const x of list\) if \(x\.via === 'pocket' && accounts\.some\(a => a\.address === x\.address\)\) delete x\.via;/);
  assert.ok(c.indexOf("delete x.via") < c.indexOf('saveAccts(list)'), 'cleared before the list is saved');
});
