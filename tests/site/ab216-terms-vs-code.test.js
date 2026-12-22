// AB-216 (with AB-054, AB-140, AB-037): the Terms and the pages promise only what the code does.
//  - Koinos escrow fees are taken by the escrow contract inside the take; the page adds no transfer.
//  - Its caps are contract settings: the page checks "at most 0.15%" and shows the exact fee, so no fixed cap is promised.
//  - The cross-chain cap on Koinos is a fixed amount of KOIN in the contract, not dollars.
//  - The upgrade delay is 48 hours in pool v4 and 24 hours from v5, everywhere it is named.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const read = (p) => fs.readFileSync(path.join(__dirname, '..', '..', p), 'utf8');
const terms = read('terms.html');
const fee = terms.split('\n').find((l) => l.includes('Escrow swap and Cross-chain swap fee')) || '';

test('AB-216: the Terms say the Koinos escrow contract takes the fee, and the page really adds no transfer', () => {
  assert.ok(fee.length > 100, 'the fee paragraph is there');
  assert.doesNotMatch(fee, /plain token transfers/);
  assert.match(fee, /On Koinos the escrow contract itself takes both fees when the deal is taken/);
  assert.doesNotMatch(read('js/escrow-page.js'), /feeOperation|escrowTakeFees/);
  assert.match(read('js/escrow-page.js'), /readTakeFees\(/, 'the exact fee is read from the contract to show it');
});

test('AB-216: the Koinos stablecoin cap is named as a contract setting that can change, never as a promise (the page only checks 0.15%)', () => {
  assert.doesNotMatch(fee, /capped at <b>30 tokens<\/b>/);
  assert.match(fee, /cap of 30 tokens a side in vUSDT and in vUSDC and no cap in any other token; the operator can change the contract's caps with 24 hours' public notice[^.]*what applies to your trade is the exact fee the contract quotes, which is shown before you sign/);
  const page = read('escrow.html');
  assert.doesNotMatch(page, /stablecoins at most 30|vUSDC at most/);
  assert.match(page, /The deal card shows the exact amounts before you take/);
});

test('AB-216: the Koinos cross-chain cap is an amount of KOIN, and the dollar cap is only on the other chain', () => {
  assert.match(fee, /0\.15% of the KOIN claimed, at most <b>1,000 KOIN<\/b>/);
  assert.doesNotMatch(fee, /KOIN claimed, at most \$/);
  assert.match(fee, /on the other chain [^.]*0\.15% of the coins claimed there, at most \$15/);
});

test('AB-140 / AB-054 / AB-037: no page or guide says a flat 48 hours for the upgrade delay', () => {
  for (const f of ['terms.html', 'README.md', 'bot/README.md']) {
    for (const line of read(f).split('\n').filter((l) => /48[- ]hour/i.test(l))) assert.match(line, /48 hours (in|on) (contract version 4|v4|pool v4), 24 hours from (version 5|v5)/, f + ': ' + line.slice(0, 160));
  }
  assert.match(terms, /waiting period between the announcement and the upload is built into the contract \(48 hours in contract version 4, 24 hours from version 5\) but <b>is currently switched off<\/b>/);
});

test('AB-037: the agree dialog states the aggregator fee as section 7A does', () => {
  const gate = read('js/terms-gate.js');
  assert.doesNotMatch(gate, /0\.1% aggregator fee \(0\.1% of what you pay\)/);
  assert.match(gate, /0\.1% aggregator fee \(of what you pay, or of what you receive; Terms section 7A says which\); all Ethereum swaps pay it/);
});

test('AB-220: the Terms state the launch lock rule (80% of the first deposit, 12 months, 5,000 KOIN) and its limits', () => {
  const li = (name) => terms.split('\n').find((l) => l.includes('<b>' + name + '</b>')) || '';
  const lock = li('Liquidity locks.'), min = li('First liquidity and minimums.');
  assert.match(min, /at least <b>5,000 KOIN<\/b>/);
  assert.match(lock, /80% of the pool shares from that first deposit must be locked for at least 12 months/);
  assert.match(lock, /everything the launcher or anyone else adds later, is not locked and can be withdrawn at any time/);
  assert.match(lock, /a pool can look large while only a small part of it is locked/);
  assert.match(lock, /A pool the operator opened for itself, and names as its own in the Site.s public code, may have no lock at all/);
  assert.match(lock, /launchers cannot make a first deposit on the Site/);
  assert.match(lock, /neither the pool contract nor the lock contract enforces it/);
  assert.match(lock, /if you choose a lifetime lock, you can never withdraw that liquidity/);
  assert.match(min, /The operator can change that minimum/);
  assert.match(lock, /falls below half the minimum; that does not stop anyone from withdrawing/);
  assert.match(terms, /must lock 80% of the pool shares from it for at least 12 months in a separate lock contract/);
  assert.doesNotMatch(terms, /no-lock amount/);
});

test('AB-113: the Terms say that the pool fee is rounded up, as the contract does', () => {
  assert.match(terms, /rounds the fee up to the token's smallest unit, so on an extremely small swap it can be a larger part of the amount/);
  assert.match(read('contracts/pool/assembly/Pool.ts'), /fee rounded up so the pool never loses to rounding/);
});
