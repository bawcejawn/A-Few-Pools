// Terms 1.11 section 6D says which Escrow swap / Cross-chain swap / offer board parts take new deals today, and section 15
// says the Site collects no personal data. These checks fail when the config or the code moves past what the Terms say,
// so the Terms are updated (new version) before a new contract goes live.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const root = path.join(__dirname, '..', '..');
const read = f => fs.readFileSync(path.join(root, f), 'utf8');
const terms = read('terms.html');
const ctx = {}; ctx.window = ctx; ctx.globalThis = ctx;
vm.runInNewContext(read('js/pools-config.js'), ctx);
const CFG = ctx.POOLS_CONFIG || ctx.window.POOLS_CONFIG;

test('Terms 6D matches what is live: no new escrow deals, cross-chain on test networks, no offer board', () => {
  assert.ok(CFG, 'pools-config loads');
  assert.strictEqual(CFG.escrow, '1JdWbd5SrK4rkmqNABubLr4q8JPbpq5vhJ', 'a new Koinos escrow needs a Terms update first (section 6D)');
  assert.deepStrictEqual(Object.values(CFG.escrowEvm || {}), [], 'a new EVM escrow needs a Terms update first (section 6D)');
  assert.strictEqual(CFG.offers, '', 'publishing the offer board needs a Terms update first (section 6D)');
  assert.strictEqual(CFG.crossChain.mainnet, false, 'Cross-chain swap on mainnet needs a Terms update first (section 6D)');
  assert.match(terms, /the Cross-chain swap runs on test networks only, and the offer board is not yet published/);
  // AB-108: the first Base escrow is named so its makers can find it, and the Terms say the Site no longer shows it
  assert.match(terms, /The Site no longer shows the first Base escrow contract \(<code>0xeE974e00E1bc9cF38bB6315c801076a9183e08a7<\/code>\)/);
  assert.match(terms, /no new deals on Koinos \(see below\) or on Base and Ethereum/);
  // 7A names the one EVM fee wallet, and it is the one the config pays (escrow, cross-chain, Uniswap)
  assert.match(terms, /every other EVM chain, the operator's fee wallet for all of these fees is <code>0xa7EDEaD00cA59C8Ef6c83Db9A328c5Af985B52Cb<\/code>/);
  for (const w of Object.values(CFG.crossChain.feeTo).concat(CFG.ethFeeTo)) assert.strictEqual(w, '0xa7EDEaD00cA59C8Ef6c83Db9A328c5Af985B52Cb');
});

test('Terms 15: no personal data, and the Site loads no outside analytics or tracking script', () => {
  assert.match(terms, /we do not collect personal data about you/);
  for (const f of fs.readdirSync(root).filter(x => x.endsWith('.html'))) {
    const html = read(f);
    assert.doesNotMatch(html, /cloudflareinsights|googletagmanager|google-analytics|plausible\.io|hotjar|segment\.(com|io)|facebook\.net/i, `${f} loads a tracking script`);
    const csp = (html.match(/script-src([^;"]*)/) || [])[1];
    if (csp !== undefined) assert.doesNotMatch(csp, /https?:/, `${f} allows scripts from another site`);
  }
});
