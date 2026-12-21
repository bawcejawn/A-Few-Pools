// AB-108 / AB-074 (15 Dec audit, RUN 1): ONE fee rule in the docs, the code and this test (Carl, 2026-12-15; the same
// rule as the upgradeable escrow afp-escrow/1): 0.15% of each side, only when the trade happens, in the token itself;
// capped at 30 tokens a side only for the stablecoins (vUSDT, vUSDC on Koinos; USDC, USDT on EVM chains); every other
// token 0.15% uncapped.
//
// Retired audit test (with this fix): afp-rt-thief/site-fee-unpriced-side ("an unpriced fee token on the other side
// halves the fee"). It asserted the OLD rule's safe behaviour (the priced side carries both halves, 0.3%). Under the
// new rule no side carries another side's half and no price is read at all, so a side can't be "unpriced": each side
// pays its own 0.15%. The case it guarded (a hard-to-price side lowering the fee) is covered below.
// Run: node --test tests/site/ab108-fee-rule.test.js
'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const { pathToFileURL } = require('node:url');

const ROOT = path.join(__dirname, '..', '..');
const read = (p) => fs.readFileSync(path.join(ROOT, p), 'utf8');
const imp = (p) => import(pathToFileURL(path.join(ROOT, p)).href);

const KOIN = '19GYjDBVXU7keLbYvMLazsGQn3GTWHjHkK';
const VUSDT = '12VoHz41a4HtfiyhTWbg9RXqGMRbYk6pXh';
const VUSDC = '1N8iYrYEJdCVK1rhbqv3qZUzHcpoeKmFnj';
const UP = '17t977jJZ7DYKPQsjqtStbpvmde1DditXW';
const VETH = '1Tf1QKv3gVYLjq34yURSHw5ErTYbFjqTG';
const JUNK = '1NsQbH5AhQXgtSNg1ejpFqTi2hmCWz1eQS';
const TAKER = '1FkSxrCK6D3ELi2taw8QLgxPMBUnnoxfgy';
const FEE_TO = '17sSArs9dkLDbDjt9Vj3vjKz3Uw3o7pvQJ';
const U = 100000000n;
const total = (fees, token) => fees.filter((f) => f.token === token).reduce((s, f) => s + f.amount, 0n);

test('design fact: a KOIN side pays 0.15% uncapped; only the stablecoin side is capped at 30', async () => {
  const F = await imp('js/p2p-fee.js');
  const fees = F.escrowTakeFees({ giveToken: KOIN, giveAmount: 1_000_000n * U, getToken: VUSDT, getAmount: 50_000n * U }, TAKER, FEE_TO);
  assert.strictEqual(total(fees, KOIN), 1_500n * U);
  assert.strictEqual(total(fees, VUSDT), 30n * U);
});

test('design fact: with no price anywhere every side still pays its 0.15%', async () => {
  const F = await imp('js/p2p-fee.js');
  const fees = F.escrowTakeFees({ giveToken: KOIN, giveAmount: 10_000n * U, getToken: JUNK, getAmount: 5n * U }, TAKER, FEE_TO);
  assert.strictEqual(total(fees, KOIN), 15n * U);
  assert.strictEqual(total(fees, JUNK), 750_000n);
});

test('the old thief case: a hard-to-price side never lowers the fee on the other side', async () => {
  const F = await imp('js/p2p-fee.js');
  const junk = F.escrowTakeFees({ giveToken: JUNK, giveAmount: 5000n * U, getToken: VUSDT, getAmount: 1000n * U }, TAKER, FEE_TO);
  const up = F.escrowTakeFees({ giveToken: UP, giveAmount: 5000n * U, getToken: VUSDT, getAmount: 1000n * U }, TAKER, FEE_TO);
  const eth = F.escrowTakeFees({ giveToken: VETH, giveAmount: U, getToken: VUSDT, getAmount: 1000n * U }, TAKER, FEE_TO);
  for (const fees of [junk, up, eth]) {
    assert.strictEqual(total(fees, VUSDT), 15n * 100000000n / 10n, '0.15% of 1000 vUSDT, whatever the other side is');
    assert.strictEqual(fees.length, 2, 'the other side pays its own 0.15% too');
  }
});

test('never more than 0.15% of a side, and the cap is 30 tokens on the stablecoins only', async () => {
  const F = await imp('js/p2p-fee.js');
  for (const [a, b] of [[KOIN, VUSDT], [VUSDC, UP], [JUNK, VETH], [VUSDT, VUSDC]]) {
    for (const n of [1n, 999n, 10n ** 6n * U, 123_456_789n * U]) {
      const fees = F.escrowTakeFees({ giveToken: a, giveAmount: n, getToken: b, getAmount: n * 3n }, TAKER, FEE_TO);
      for (const f of fees) {
        const side = f.token === a && f.side === 'receive' ? n : n * 3n;
        assert.ok(f.amount <= side * 15n / 10000n, `${f.amount} > 0.15% of ${side}`);
        if (f.token === VUSDT || f.token === VUSDC) assert.ok(f.amount <= 30n * U);
        else assert.strictEqual(f.amount, side * 15n / 10000n, 'no cap on other tokens');
      }
    }
  }
});

test('one rule in the docs: Terms, escrow page, p2p doc and the code header say the same', () => {
  const terms = read('terms.html');
  assert.match(terms, /<b>Escrow swap:<\/b> every token pays, in the token itself \(no price is read\)/);
  // AB-216: on Koinos the escrow contract sets its own caps, so the Terms promise a number only where the page sets it
  assert.match(terms, /at most <b>30 tokens<\/b> a side in USDC or USDT and <b>not capped<\/b> in every other token/);
  assert.match(terms, /a token with no cap pays the full 0\.15%, whatever the amount/);
  assert.doesNotMatch(terms, /\$30 in total per swap/);
  const page = read('escrow.html');
  assert.match(page, /a token with no limit there pays the full 0\.15%/);
  assert.match(page, /USDC and USDT at most 30 a side and other tokens with no cap/);
  assert.doesNotMatch(page, /\$30/);
  assert.match(read('docs/p2p-swaps.md'), /Only stablecoins are capped: at most 30 tokens a side on vUSDT and vUSDC \(Koinos\) and USDC and USDT \(EVM escrow\)/);
  assert.match(read('js/p2p-fee.js'), /THE FEE RULE \(Carl, 2026-12-15; audit AB-108 \/ AB-074/);
  // the Terms version moved with the fee text
  // (1.12 carried the fee text; later versions keep it, and the checks above make sure the text is still there)
  const ver = (read('js/terms-gate.js').match(/const VERSION = '1\.(\d+)';/) || [])[1];
  assert.ok(Number(ver) >= 12, 'Terms version is 1.12 or later');
});

test('look-ups use own keys only; an unknown token is named with its address and odd decimals are never trusted', async () => {
  const F = await imp('js/p2p-fee.js');
  assert.deepStrictEqual(F.escrowEvmFees({ network: 'mainnet', want: { amount: 10n ** 12n, sym: 'constructor', decimals: 6 }, sell: { amount: 0n, sym: 'toString', decimals: 6 } }), { payFee: 1_500_000_000n, getFee: 0n, usdMicro: 0n });
  const fees = F.escrowTakeFees({ giveToken: JUNK, giveAmount: 10n ** 20n, getToken: KOIN, getAmount: U }, TAKER, FEE_TO, { [JUNK]: { symbol: 'KOIN', decimals: 40 } });
  const j = fees.find((f) => f.token === JUNK);
  assert.strictEqual(j.symbol, 'KOIN (1NsQbH…)');
  assert.strictEqual(j.decimals, undefined);
  assert.match(F.feeWords(fees), /smallest units of KOIN \(1NsQbH…\)/);
});
