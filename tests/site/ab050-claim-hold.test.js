// AB-050 (v5): the owner can claim one token of a pool alone (hold_token), so a frozen token can't block the other's
// owner fees. The buttons show only on a v5 pool contract; the held token must be one of the pair.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const pools = fs.readFileSync(path.join(__dirname, '../../js/pools.js'), 'utf8');

function doClaimWith({ V5 }) {
  const from = pools.indexOf('  async function doClaim(key, hold) {');
  const to = pools.indexOf('\n  }\n', from) + 4;
  assert.ok(from > 0, 'doClaim(key, hold) found');
  const sent = [], reviews = [];
  const T = { KOIN: { id: 'K', dec: 8 }, FRZ: { id: 'F', dec: 8 } };
  const p = { A: 'KOIN', B: 'FRZ', ofA: 7n * 100000000n, ofB: 5n * 100000000n };
  const env = {
    T, V5, W: { address: 'OWNER' }, pool: {}, findPool: () => p, fmt: (x) => String(x), fromRaw: (v, d) => Number(v) / 10 ** d, short: (x) => x,
    review: async (r) => { reviews.push(r); return true; }, op: async (c, name, args) => ({ name, args }), send: async (ops, label) => { sent.push({ ops, label }); },
  };
  const fn = new Function(...Object.keys(env), pools.slice(from, to) + '\nreturn doClaim;')(...Object.values(env));
  return { fn, sent, reviews };
}

test('AB-050: claiming one token alone sends hold_token for the other and shows it as owed', async () => {
  const { fn, sent, reviews } = doClaimWith({ V5: {} });
  await fn('KOIN/FRZ', 'FRZ');
  assert.deepStrictEqual(sent[0].ops[0].args, { token_a: 'K', token_b: 'F', to: 'OWNER', hold_token: 'F' });
  assert.match(JSON.stringify(reviews[0].rows), /stays owed/);
  await fn('KOIN/FRZ');
  assert.deepStrictEqual(sent[1].ops[0].args, { token_a: 'K', token_b: 'F', to: 'OWNER' }, 'the normal claim is unchanged');
});

test('AB-050: a token outside the pair, or an older contract, is refused before anything is signed', async () => {
  const { fn, sent } = doClaimWith({ V5: {} });
  await assert.rejects(fn('KOIN/FRZ', 'VHP'), /not in this pool/);
  const old = doClaimWith({ V5: null });
  await assert.rejects(old.fn('KOIN/FRZ', 'FRZ'), /v5/);
  assert.strictEqual(sent.length + old.sent.length, 0);
});

test('AB-050: the "only" buttons appear only on v5, only when both sides have fees, and pass the held token', () => {
  assert.match(pools, /\$\{V5 && p\.ofA && p\.ofB \? ` <button class="btn small" data-claim="\$\{esc\(p\.A\)\}\/\$\{esc\(p\.B\)\}" data-hold="\$\{esc\(p\.B\)\}"/);
  assert.match(pools, /guarded\(doClaim\)\(b\.dataset\.claim, b\.dataset\.hold \|\| null\)/);
});
