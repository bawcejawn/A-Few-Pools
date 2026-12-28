// Stress test of the pool contract on a REAL local Koinos chain, left running by run.js (KEEP_NODE=1).
// A fresh pool is deployed the way mainnet has it (upload, initialize, upload again with all three permission flags
// on), then every external function is called with good, bad and hostile arguments, and a seeded random run of
// swaps, exact-out swaps, deposits, withdrawals, exits, claims, fee changes and pauses checks after EVERY step:
//   - the pool's token balances equal its books (reserves + owner fees + claimable), to the unit
//   - every swap pays exactly its quote (or exactly amount_out), and x*y never shrinks on a swap
//   - the value of one LP share never goes down (rounding always favours the pool)
//   - refusals change nothing
// STRESS_SEED and STRESS_STEPS change the random run (defaults: 1 and 160).
const fs = require('fs');
const path = require('path');
const { Provider, Signer, Contract, Transaction } = require('koilib');
const { LocalKoinos } = require('@roamin/local-koinos');

const D = JSON.parse(fs.readFileSync(path.join(__dirname, 'deploy.json'), 'utf8'));
const provider = new Provider([D.rpc]);
const POOL_WASM = fs.readFileSync(path.join(__dirname, '..', 'contracts', 'pool', 'build', 'release', 'pool.wasm'));
// AB-123 (pool v5): an announcement names the new code's sha256 (base64url, koilib's plain bytes) and all three flags
const announceFor = wasm => ({ code_sha256: require('crypto').createHash('sha256').update(wasm).digest('base64url'), authorizes_call_contract: true, authorizes_transaction_application: true, authorizes_upload_contract: true });

const POOL_ABI = require('../contracts/pool/build/pool-abi.json');
const TOKEN_ABI = require('./fixtures/kcs4-token-abi.json');
const E8 = 100000000n;
const U64_MAX = (1n << 64n) - 1n;
const SEED = Number(process.env.STRESS_SEED || 1);
const STEPS = Number(process.env.STRESS_STEPS || 160);

let failures = 0, passes = 0;
const j = v => JSON.stringify(v, (k, x) => (typeof x === 'bigint' ? x.toString() : x));
const check = (name, ok, detail) => { if (ok) passes++; else failures++; if (!ok || process.env.STRESS_VERBOSE) console.log(`${ok ? 'PASS' : 'FAIL'}  stress: ${name}${detail !== undefined ? '  ' + j(detail) : ''}`); };
const signerOf = w => { const s = Signer.fromWif(w); s.provider = provider; return s; };
const rcOf = async s => String(Math.floor(Number(await provider.getAccountRc(s.address)) * 0.9));
const send = async (s, ops, rc = '1000000000') => {
  const tx = new Transaction({ signer: s, provider, options: { rcLimit: rc } });
  for (const [fn, args] of ops) await tx.pushOperation(fn, args);
  const r = await tx.send();
  await tx.wait('byBlock', 60000);
  if (r && r.reverted) throw new Error('reverted');
  return r;
};
const why = e => String((e && e.message) || e).replace(/\s+/g, ' ').slice(0, 160);
// a refusal must be a refusal: the transaction fails (for the expected reason, when one is given) and nothing it
// touched changes
async function refused(name, fn, snap, expect) {
  const before = snap ? await snap() : null;
  let err = null;
  try { await fn(); } catch (e) { err = e; }
  const after = snap ? await snap() : null;
  const reasonOk = !err || !expect || expect.test(String((err && err.message) || err));
  check(`refused: ${name}`, !!err && reasonOk && j(before) === j(after), err ? why(err) : 'it went through');
}

// small seeded random numbers (mulberry32), so a failing run can be repeated with the same STRESS_SEED
function rng(seed) { let a = seed >>> 0; return () => { a = (a + 0x6d2b79f5) >>> 0; let t = a; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; }; }
const rand = rng(SEED);
const pick = a => a[Math.floor(rand() * a.length)];
// amounts from 1 unit to most of a balance, spread over the orders of magnitude (edges included)
function amount(max) {
  if (max <= 0n) return 0n;
  const r = rand();
  if (r < 0.08) return 1n;
  if (r < 0.12) return max;
  const digits = max.toString().length;
  const d = 1 + Math.floor(rand() * digits);
  let v = BigInt(Math.floor(rand() * 9 + 1)) * 10n ** BigInt(d - 1);
  return v > max ? max : v;
}

async function main() {
  await new LocalKoinos().startBlockProduction();
  const owner = signerOf(D.owner), lp = signerOf(D.lp), trader = signerOf(D.trader);
  const fresh = async name => { const s = Signer.fromSeed('a-few-pools-stress-' + name + '-' + Date.now()); s.provider = provider; return s; };
  const KOIN = D.koin, T = D.tokens;
  const tokenC = (id, s) => new Contract({ id, abi: TOKEN_ABI, provider, signer: s }).functions;
  const bal = async (id, who) => BigInt((await tokenC(id, owner).balance_of({ owner: who })).result?.value || 0);
  const pay = async (to, v) => send(owner, [[tokenC(KOIN, owner).transfer, { from: owner.address, to, value: v.toString() }]]);

  // the pool, set up as on mainnet (all three permission flags on)
  const pk = await fresh('pool'); await pay(pk.address, 1500n * E8);
  const poolC = new Contract({ id: pk.address, abi: POOL_ABI, provider, signer: pk, bytecode: POOL_WASM });
  const up = async on => (await poolC.deploy({ abi: JSON.stringify(POOL_ABI), authorizesCallContract: on, authorizesTransactionApplication: on, authorizesUploadContract: on, rcLimit: await rcOf(pk) })).transaction.wait('byBlock', 60000);
  await up(false);
  await send(pk, [[poolC.functions.initialize, { owner: owner.address }]], await rcOf(pk));
  await up(true);
  const POOL = pk.address;
  const koinForMana = await bal(KOIN, POOL);
  const P = s => new Contract({ id: POOL, abi: POOL_ABI, provider, signer: s }).functions;
  const R = P(owner); // reads

  // a stranger and a second owner wallet, with KOIN for mana
  const stranger = await fresh('stranger'); await pay(stranger.address, 200n * E8);
  const heir = await fresh('heir'); await pay(heir.address, 200n * E8);
  for (const t of Object.values(T)) await send(owner, [stranger, heir].map(u => [tokenC(t, owner).transfer, { from: owner.address, to: u.address, value: (5000n * E8).toString() }]));

  // KOIN on the local chain may have no approve; the test tokens do
  let koinHasApprove = true;
  try { await tokenC(KOIN, owner).allowance({ owner: owner.address, spender: owner.address }); } catch (e) { koinHasApprove = false; }
  const approve = (id, s, v) => (id === KOIN && !koinHasApprove) ? [] : [[tokenC(id, s).approve, { owner: s.address, spender: POOL, value: v.toString() }]];

  // ---------- books: what the pool owes vs what it holds ----------
  const PAIRS = [[KOIN, T.tETH, 300], [KOIN, T.tUSDT, 300], [T.tETH, T.tUSDT, 100], [T.tUSDT, T.tUSDC, 1]];
  const TOKENS = [KOIN, T.tETH, T.tUSDT, T.tUSDC];
  const USERS = [owner, lp, trader, stranger, heir];
  const getPool = async (a, b) => (await R.get_pool({ token_a: a, token_b: b })).result || {};
  const shares = async (a, b, who) => BigInt((await R.get_shares({ token_a: a, token_b: b, account: who })).result?.value || 0);
  const claimable = async (t, who) => BigInt((await R.get_claimable({ token: t, account: who })).result?.value || 0);
  async function books() {
    const owed = Object.fromEntries(TOKENS.map(t => [t, 0n]));
    const pools = [];
    for (const [a, b] of PAIRS) {
      const p = await getPool(a, b);
      if (!p.exists) continue;
      owed[p.token_a] += BigInt(p.reserve_a || 0) + BigInt(p.owner_fees_a || 0);
      owed[p.token_b] += BigInt(p.reserve_b || 0) + BigInt(p.owner_fees_b || 0);
      pools.push(p);
    }
    for (const t of TOKENS) for (const u of USERS) owed[t] += await claimable(t, u.address);
    owed[KOIN] += koinForMana; // the KOIN sent to the contract key for its mana is the pool address's own, not owed
    const held = {};
    for (const t of TOKENS) held[t] = await bal(t, POOL);
    return { owed, held, pools };
  }
  async function checkBooks(when) {
    const { owed, held } = await books();
    for (const t of TOKENS) if (held[t] !== owed[t]) { check(`books balance after ${when} (${t})`, false, { held: held[t], owed: owed[t] }); return false; }
    check(`books balance after ${when}`, true);
    return true;
  }
  const snapPool = (a, b) => async () => ({ p: await getPool(a, b), held: await Promise.all(TOKENS.map(t => bal(t, POOL))) });

  // ---------- 1. owner functions: every one refused for a stranger ----------
  const [A, B] = [KOIN, T.tETH];
  const strangerCalls = {
    create_pool: [P(stranger).create_pool, { token_a: A, token_b: B, fee_bps: 100 }],
    set_fee_settings: [P(stranger).set_fee_settings, { collector: stranger.address, fee_to: stranger.address }],
    claim_owner_fees: [P(stranger).claim_owner_fees, { token_a: A, token_b: B, to: stranger.address }],
    set_pool_fees: [P(stranger).set_pool_fees, { token_a: A, token_b: B, fee_bps: 300, owner_share_bps: 2000 }],
    set_paused: [P(stranger).set_paused, { value: true }],
    enable_upgrade_delay: [P(stranger).enable_upgrade_delay, {}],
    announce_upgrade: [P(stranger).announce_upgrade, announceFor(POOL_WASM)],
    cancel_upgrade: [P(stranger).cancel_upgrade, {}],
    propose_owner: [P(stranger).propose_owner, { owner: stranger.address }],
    accept_owner: [P(stranger).accept_owner, {}],
    initialize: [P(stranger).initialize, { owner: stranger.address }],
    set_token_paused: [P(stranger).set_token_paused, { token: A, value: true }],
    set_guardian: [P(stranger).set_guardian, { value: stranger.address }],
    set_limits: [P(stranger).set_limits, { outflow_bps: 2500, price_bps: 1500, window_s: 3600 }],
  };
  for (const [a, b, fee] of PAIRS) await send(owner, [[P(owner).create_pool, { token_a: a, token_b: b, fee_bps: fee }]]);
  const snapOwnerState = async () => ({ pool: await snapPool(A, B)(), owner: (await R.get_owner()).result, pending: (await R.get_pending_owner()).result, fees: (await R.get_fee_settings()).result, paused: (await R.get_paused()).result, upgrade: (await R.get_upgrade()).result, delay: (await R.get_upgrade_delay()).result });
  const NOT_OWNER = /not authorized|already initialized|no owner change is proposed|only the owner or the guardian can pause/;
  for (const [name, op] of Object.entries(strangerCalls)) await refused(`stranger calls ${name}`, () => send(stranger, [op]), snapOwnerState, NOT_OWNER);
  check('owner unchanged after the stranger calls', (await R.get_owner()).result?.value === owner.address);
  check('not paused, no upgrade, no delay after the stranger calls', !(await R.get_paused()).result?.value && !(await R.get_upgrade_delay()).result?.value && !Number((await R.get_upgrade()).result?.announced_at || 0));

  // ---------- 2. argument edges on create_pool and set_pool_fees ----------
  const short = POOL.slice(0, -1); // not a valid address: the encoder may refuse it before it reaches the chain
  await refused('create_pool fee 0', () => send(owner, [[P(owner).create_pool, { token_a: T.tUSDC, token_b: T.tETH, fee_bps: 0 }]]));
  await refused('create_pool fee 301', () => send(owner, [[P(owner).create_pool, { token_a: T.tUSDC, token_b: T.tETH, fee_bps: 301 }]]));
  await refused('create_pool same token twice', () => send(owner, [[P(owner).create_pool, { token_a: T.tETH, token_b: T.tETH, fee_bps: 100 }]]));
  await refused('create_pool reversed duplicate', () => send(owner, [[P(owner).create_pool, { token_a: T.tUSDT, token_b: KOIN, fee_bps: 100 }]]));
  await refused('create_pool with a bad address', () => send(owner, [[P(owner).create_pool, { token_a: short, token_b: T.tETH, fee_bps: 100 }]]));
  await refused('set_pool_fees fee 0', () => send(owner, [[P(owner).set_pool_fees, { token_a: A, token_b: B, fee_bps: 0, owner_share_bps: 0 }]]), snapPool(A, B));
  await refused('set_pool_fees fee 301', () => send(owner, [[P(owner).set_pool_fees, { token_a: A, token_b: B, fee_bps: 301, owner_share_bps: 0 }]]), snapPool(A, B));
  await refused('set_pool_fees owner share 2001', () => send(owner, [[P(owner).set_pool_fees, { token_a: A, token_b: B, fee_bps: 300, owner_share_bps: 2001 }]]), snapPool(A, B));
  await refused('set_pool_fees on a pool that does not exist', () => send(owner, [[P(owner).set_pool_fees, { token_a: T.tUSDC, token_b: T.tETH, fee_bps: 100, owner_share_bps: 0 }]]));
  await refused('set_fee_settings with only one address', () => send(owner, [[P(owner).set_fee_settings, { collector: lp.address }]]));

  // ---------- 3. empty pools: nothing works on them, quotes refuse ----------
  await refused('swap on an empty pool', () => send(trader, [...approve(A, trader, 10n * E8), [P(trader).swap, { from: trader.address, token_in: A, token_out: B, amount_in: (1n * E8).toString(), min_out: '0' }]]), snapPool(A, B));
  let q = null; try { q = await R.get_quote({ token_in: A, token_out: B, amount_in: '100' }); } catch (e) { q = 'refused'; }
  check('quote on an empty pool refuses', q === 'refused', q);

  // ---------- 4. first deposits: too small, then real ----------
  const addLiq = (s, a, b, va, vb, minShares = '1', sharesTo) => send(s, [...approve(a, s, va), ...approve(b, s, vb),
    [P(s).add_liquidity, { from: s.address, token_a: a, token_b: b, amount_a: va.toString(), amount_b: vb.toString(), min_shares: minShares, ...(sharesTo ? { shares_to: sharesTo } : {}) }]]);
  await refused('first deposit too small (sqrt <= 1000)', () => addLiq(lp, A, B, 1000n, 1000n), snapPool(A, B));
  await refused('deposit with a zero side', () => addLiq(lp, A, B, 0n, 1000n), snapPool(A, B));
  await refused('deposit for someone else (from = lp, signed by stranger)', () => send(stranger, [[P(stranger).add_liquidity, { from: lp.address, token_a: A, token_b: B, amount_a: E8.toString(), amount_b: '100000', min_shares: '1' }]]), snapPool(A, B));
  const seed = { [`${KOIN}|${T.tETH}`]: [200n * E8, 120000n], [`${KOIN}|${T.tUSDT}`]: [200n * E8, 380000000n], [`${T.tETH}|${T.tUSDT}`]: [3333333n, 100n * E8], [`${T.tUSDT}|${T.tUSDC}`]: [500n * E8, 500n * E8] };
  for (const [a, b] of PAIRS) { const [va, vb] = seed[`${a}|${b}`]; await addLiq(lp, a, b, va, vb); }
  await checkBooks('first deposits');
  await refused('deposit asking for more shares than it can mint', () => addLiq(trader, A, B, E8, 600n, (U64_MAX).toString()), snapPool(A, B));

  // ---------- 5. swap argument edges ----------
  const swapOp = (s, tin, tout, amt, minOut = '0', extra = {}) => [...approve(tin, s, amt), [P(s).swap, { from: s.address, token_in: tin, token_out: tout, amount_in: amt.toString(), min_out: minOut.toString(), ...extra }]];
  await refused('swap of 0', () => send(trader, swapOp(trader, A, B, 0n)), snapPool(A, B));
  await refused('swap with min_out above the quote', async () => { const qq = BigInt((await R.get_quote({ token_in: A, token_out: B, amount_in: E8.toString() })).result.value); return send(trader, swapOp(trader, A, B, E8, qq + 1n)); }, snapPool(A, B));
  await refused('swap paid from someone else (from = lp, signed by trader)', () => send(trader, [[P(trader).swap, { from: lp.address, token_in: A, token_out: B, amount_in: E8.toString(), min_out: '0' }]]), snapPool(A, B));
  await refused('swap between tokens with no pool', () => send(trader, swapOp(trader, T.tUSDC, T.tETH, E8)));
  await refused('swap of 1 unit (pays 0)', () => send(trader, swapOp(trader, B, A, 1n)), snapPool(A, B));
  await refused('swap of more than the trader owns', () => send(trader, swapOp(trader, A, B, U64_MAX)), snapPool(A, B));
  const qin = async (tin, tout, out) => BigInt((await R.get_quote_in({ token_in: tin, token_out: tout, amount_out: out.toString() })).result.value);
  let qAll = null; try { qAll = await qin(A, B, BigInt((await getPool(A, B)).reserve_b)); } catch (e) { qAll = 'refused'; }
  check('exact-out quote for the whole reserve refuses', qAll === 'refused', qAll);
  await refused('swap_exact_out above max_in', async () => { const need = await qin(A, B, 1000n); return send(trader, [...approve(A, trader, need), [P(trader).swap_exact_out, { from: trader.address, token_in: A, token_out: B, amount_out: '1000', max_in: (need - 1n).toString() }]]); }, snapPool(A, B));
  await refused('swap_exact_out of 0', () => send(trader, [[P(trader).swap_exact_out, { from: trader.address, token_in: A, token_out: B, amount_out: '0', max_in: E8.toString() }]]), snapPool(A, B));
  await checkBooks('swap edges');

  // ---------- 5b. v4: the pool's own address is never a receiver; shares move only when their owner signs ----------
  const snapShares = async () => ({ p: await getPool(A, B), s: await Promise.all([lp, trader, stranger].map(u => shares(A, B, u.address))) });
  await refused('swap with the pool itself as receiver', () => send(trader, [...approve(A, trader, E8), [P(trader).swap, { from: trader.address, token_in: A, token_out: B, amount_in: E8.toString(), min_out: '1', receiver: POOL }]]), snapPool(A, B), /pool contract itself/);
  await refused('swap_exact_out with the pool itself as receiver', async () => { const need = await qin(A, B, 1000n); return send(trader, [...approve(A, trader, need), [P(trader).swap_exact_out, { from: trader.address, token_in: A, token_out: B, amount_out: '1000', max_in: need.toString(), receiver: POOL }]]); }, snapPool(A, B), /pool contract itself/);
  await refused('deposit with shares_to = the pool itself', () => addLiq(trader, A, B, E8, 600n, '1', POOL), snapPool(A, B), /pool contract itself/);
  await refused('owner fees sent to the pool itself', () => send(owner, [[P(owner).claim_owner_fees, { token_a: A, token_b: B, to: POOL }]]), snapPool(A, B), /pool contract itself/);
  await refused('fee settings naming the pool itself', () => send(owner, [[P(owner).set_fee_settings, { collector: lp.address, fee_to: POOL }]]), null, /pool contract itself/);
  const lpMv = await shares(A, B, lp.address);
  await refused('move someone else\'s shares (from = lp, signed by stranger)', () => send(stranger, [[P(stranger).transfer_shares, { from: lp.address, to: stranger.address, token_a: A, token_b: B, shares: '1' }]]), snapShares);
  await refused('move shares to the pool itself', () => send(lp, [[P(lp).transfer_shares, { from: lp.address, to: POOL, token_a: A, token_b: B, shares: '1' }]]), snapShares, /pool contract itself/);
  await refused('move shares to the same wallet', () => send(lp, [[P(lp).transfer_shares, { from: lp.address, to: lp.address, token_a: A, token_b: B, shares: '1' }]]), snapShares);
  await refused('move more shares than owned', () => send(lp, [[P(lp).transfer_shares, { from: lp.address, to: stranger.address, token_a: A, token_b: B, shares: (lpMv + 1n).toString() }]]), snapShares);
  await refused('move 0 shares', () => send(lp, [[P(lp).transfer_shares, { from: lp.address, to: stranger.address, token_a: A, token_b: B, shares: '0' }]]), snapShares);
  await send(lp, [[P(lp).transfer_shares, { from: lp.address, to: stranger.address, token_a: B, token_b: A, shares: '7' }]]);
  check('move 7 shares (tokens in either order): only the two share counts change', (await shares(A, B, lp.address)) === lpMv - 7n && (await shares(A, B, stranger.address)) === 7n);
  await send(stranger, [[P(stranger).transfer_shares, { from: stranger.address, to: lp.address, token_a: A, token_b: B, shares: '7' }]]);
  check('and back', (await shares(A, B, lp.address)) === lpMv && (await shares(A, B, stranger.address)) === 0n);
  check('get_version answers 5', String((await R.get_version()).result?.value) === '5');
  await checkBooks('v4 receivers and share moves');

  // ---------- 6. pause: swaps and deposits stop, withdrawals and claims keep working ----------
  await send(owner, [[P(owner).set_paused, { value: true }]]);
  await refused('swap while paused', () => send(trader, swapOp(trader, A, B, E8)), snapPool(A, B));
  await refused('swap_exact_out while paused', () => send(trader, [...approve(A, trader, E8), [P(trader).swap_exact_out, { from: trader.address, token_in: A, token_out: B, amount_out: '100', max_in: E8.toString() }]]), snapPool(A, B));
  await refused('deposit while paused', () => addLiq(lp, A, B, E8, 600n), snapPool(A, B));
  const lpSh = await shares(A, B, lp.address);
  let wOk = true; try { await send(lp, [[P(lp).remove_liquidity, { from: lp.address, token_a: A, token_b: B, shares: (lpSh / 10n).toString(), min_a: '1', min_b: '1' }]]); } catch (e) { wOk = why(e); }
  check('withdrawal works while paused', wOk === true, wOk);
  await send(owner, [[P(owner).set_paused, { value: false }]]);
  await checkBooks('pause');

  // ---------- 7. fee collector rules ----------
  await send(trader, swapOp(trader, A, B, 5n * E8));
  await send(owner, [[P(owner).set_fee_settings, { collector: lp.address, fee_to: heir.address }]]);
  // AB-211: named settings wait 24 hours (a chain test can't pass them; mainnet-runbook.js covers a collector's claim)
  const waiting = async () => (await R.get_pending_fee_settings()).result || {};
  check('named fee settings wait', (await waiting()).collector === lp.address && !((await R.get_fee_settings()).result || {}).collector);
  await refused('switching the waiting fee settings on early', () => send(owner, [[P(owner).accept_fee_settings, {}]]));
  await refused('the waiting collector claims', () => send(lp, [[P(lp).claim_owner_fees, { token_a: A, token_b: B, to: lp.address }]]));
  await send(owner, [[P(owner).set_fee_settings, {}]]);
  check('switching off drops the waiting settings at once', !Number((await waiting()).allowed_from || 0));
  await refused('accepting dropped fee settings', () => send(owner, [[P(owner).accept_fee_settings, {}]]));
  await refused('a collector after everything is switched off', () => send(lp, [[P(lp).claim_owner_fees, { token_a: A, token_b: B, to: lp.address }]]));
  await checkBooks('fee claims');

  // ---------- 8. upgrade announcement and the one-way delay ----------
  await send(owner, [[P(owner).announce_upgrade, announceFor(POOL_WASM)]]);
  const u1 = (await R.get_upgrade()).result || {};
  check('announced upgrade: window opens at once and lasts 24 h (delay off)', BigInt(u1.allowed_from || 0) === BigInt(u1.announced_at || 1) && BigInt(u1.allowed_until || 0) - BigInt(u1.allowed_from || 0) === 86400000n, u1);
  await send(owner, [[P(owner).cancel_upgrade, {}]]);
  check('cancelled upgrade reads as none', !Number((await R.get_upgrade()).result?.announced_at || 0));
  // (the delay switch is one-way, so it is switched on last, at the end of the run)

  // ---------- 9. owner handover ----------
  await refused('propose the pool itself as owner', () => send(owner, [[P(owner).propose_owner, { owner: POOL }]]));
  await refused('propose the current owner', () => send(owner, [[P(owner).propose_owner, { owner: owner.address }]]));
  await refused('accept with nothing proposed', () => send(heir, [[P(heir).accept_owner, {}]]));
  await send(owner, [[P(owner).set_fee_settings, { collector: lp.address, fee_to: lp.address }]]);
  await send(owner, [[P(owner).announce_upgrade, announceFor(POOL_WASM)]]);
  await send(owner, [[P(owner).propose_owner, { owner: heir.address }]]);
  check('pending owner readable', (await R.get_pending_owner()).result?.value === heir.address);
  await refused('the wrong wallet accepts', () => send(stranger, [[P(stranger).accept_owner, {}]]));
  await refused('the old owner signs accept for the heir', () => send(owner, [[P(owner).accept_owner, {}]]));
  await send(heir, [[P(heir).accept_owner, {}]]);
  check('heir is owner', (await R.get_owner()).result?.value === heir.address);
  const fsAfter = (await R.get_fee_settings()).result || {};
  check('handover switched the old fee collector off', !fsAfter.collector && !fsAfter.fee_to, fsAfter);
  check('handover dropped the old owner\'s waiting fee settings (AB-211)', !Number((await waiting()).allowed_from || 0));
  await refused('the heir accepts fee settings the old owner named', () => send(heir, [[P(heir).accept_fee_settings, {}]]));
  check('handover cancelled the announced upgrade', !Number((await R.get_upgrade()).result?.announced_at || 0));
  check('no pending owner after accept', !(await R.get_pending_owner()).result?.value);
  await refused('old owner can no longer pause', () => send(owner, [[P(owner).set_paused, { value: true }]]), snapOwnerState, /not authorized|only the owner or the guardian can pause/);
  await refused('old owner can no longer claim fees', () => send(owner, [[P(owner).claim_owner_fees, { token_a: A, token_b: B, to: owner.address }]]), snapOwnerState, /not authorized/);
  await refused('accept a second time', () => send(heir, [[P(heir).accept_owner, {}]]));
  // and back again, so the random run below has the usual owner
  await send(heir, [[P(heir).propose_owner, { owner: owner.address }]]);
  await send(owner, [[P(owner).accept_owner, {}]]);
  check('owner handed back', (await R.get_owner()).result?.value === owner.address);

  // ---------- 10. reads with odd arguments do not change anything and do not crash the node ----------
  for (const [name, f] of Object.entries({
    get_pool_unknown: () => R.get_pool({ token_a: T.tUSDC, token_b: T.tETH }),
    get_shares_nobody: () => R.get_shares({ token_a: A, token_b: B, account: stranger.address }),
    get_oracle_unknown: () => R.get_oracle({ token_a: T.tUSDC, token_b: T.tETH }),
    get_quote_huge: () => R.get_quote({ token_in: A, token_out: B, amount_in: U64_MAX.toString() }),
    get_quote_in_huge: () => R.get_quote_in({ token_in: A, token_out: B, amount_out: U64_MAX.toString() }),
    get_claimable_nobody: () => R.get_claimable({ token: A, account: stranger.address }),
  })) { let out; try { out = (await f()).result; } catch (e) { out = 'refused: ' + why(e); } check(`read ${name} answers`, true, out); }
  check('node still answers after odd reads', !!(await provider.getHeadInfo()));
  await checkBooks('odd reads');

  // ---------- 11. the seeded random run ----------
  const lastShareValue = {};
  const shareValueOk = (key, p) => {
    const ra = BigInt(p.reserve_a || 0), rb = BigInt(p.reserve_b || 0), ts = BigInt(p.total_shares || 0);
    const prev = lastShareValue[key];
    lastShareValue[key] = { ra, rb, ts };
    if (!prev || ts === 0n || prev.ts === 0n) return true;
    // sqrt(ra*rb)/ts never down  <=>  ra*rb*prev.ts^2 >= prev.ra*prev.rb*ts^2
    return ra * rb * prev.ts * prev.ts >= prev.ra * prev.rb * ts * ts;
  };
  for (const [a, b] of PAIRS) shareValueOk(`${a}|${b}`, await getPool(a, b));
  const stats = {};
  const count = (k, ok) => { stats[k] = stats[k] || { ok: 0, refused: 0 }; stats[k][ok ? 'ok' : 'refused']++; };
  for (let step = 1; step <= STEPS; step++) {
    const [a, b] = pick(PAIRS);
    const key = `${a}|${b}`;
    const s = pick([lp, trader, stranger, heir]);
    const kind = pick(['swap', 'swap', 'swap', 'exact', 'exact', 'add', 'remove', 'exit', 'move', 'claimfees', 'fees', 'pause']);
    const p0 = await getPool(a, b);
    const [tin, tout] = rand() < 0.5 ? [a, b] : [b, a];
    let ok = true, sent = false, info = {};
    try {
      if (kind === 'swap') {
        const amt = amount(await bal(tin, s.address));
        const qq = BigInt((await R.get_quote({ token_in: tin, token_out: tout, amount_in: amt.toString() })).result?.value || 0);
        const o0 = await bal(tout, s.address);
        await send(s, swapOp(s, tin, tout, amt, qq));
        sent = true;
        const got = (await bal(tout, s.address)) - o0;
        info = { amt, qq, got };
        check(`step ${step}: swap pays exactly its quote`, got === qq, info);
        const p1 = await getPool(a, b);
        check(`step ${step}: x*y did not shrink on a swap`, BigInt(p1.reserve_a) * BigInt(p1.reserve_b) >= BigInt(p0.reserve_a) * BigInt(p0.reserve_b), { p0, p1 });
      } else if (kind === 'exact') {
        const rOut = BigInt(tout === p0.token_a ? p0.reserve_a : p0.reserve_b);
        const out = amount(rOut / 3n);
        const need = await qin(tin, tout, out);
        const o0 = await bal(tout, s.address);
        await send(s, [...approve(tin, s, need), [P(s).swap_exact_out, { from: s.address, token_in: tin, token_out: tout, amount_out: out.toString(), max_in: need.toString() }]]);
        sent = true;
        const got = (await bal(tout, s.address)) - o0;
        info = { out, need, got };
        check(`step ${step}: exact-out pays exactly amount_out`, got === out, info);
      } else if (kind === 'add') {
        const va = amount(await bal(a, s.address)), vb = amount(await bal(b, s.address));
        info = { va, vb };
        await addLiq(s, a, b, va, vb, '1', rand() < 0.2 ? pick(USERS).address : undefined);
        sent = true;
      } else if (kind === 'remove' || kind === 'exit') {
        const sh = await shares(a, b, s.address);
        const n = rand() < 0.3 ? sh : amount(sh);
        info = { sh, n };
        const args = { from: s.address, token_a: a, token_b: b, shares: n.toString(), min_a: '0', min_b: '0' };
        if (kind === 'exit') { await send(s, [[P(s).exit_liquidity, { ...args, hold_token: pick([a, b]) }]]); sent = true; }
        else await send(s, [[P(s).remove_liquidity, args]]);
        sent = true;
        // anyone with a claimable balance collects it now and then
        if (kind === 'exit' && rand() < 0.5) for (const t of [a, b]) if ((await claimable(t, s.address)) > 0n) {
          let c = true; try { await send(s, [[P(s).claim_balance, { token: t, account: s.address, to: pick(USERS).address }]]); } catch (e) { c = why(e); }
          check(`step ${step}: claim of an exit's held token`, c === true, c);
        }
      } else if (kind === 'move') {
        // v4: part or all of s's shares to another user; the pool's books and every other count stay the same
        const to = pick(USERS.filter(u => u.address !== s.address));
        const sh = await shares(a, b, s.address), sh2 = await shares(a, b, to.address);
        const n = rand() < 0.3 ? sh : amount(sh);
        info = { sh, n, to: to.address };
        await send(s, [[P(s).transfer_shares, { from: s.address, to: to.address, token_a: a, token_b: b, shares: n.toString() }]]);
        sent = true;
        check(`step ${step}: a move only shifts shares between the two wallets`, (await shares(a, b, s.address)) === sh - n && (await shares(a, b, to.address)) === sh2 + n && j(await getPool(a, b)) === j(p0), info);
      } else if (kind === 'claimfees') {
        await send(owner, [[P(owner).claim_owner_fees, { token_a: a, token_b: b, to: pick(USERS).address }]]);
        sent = true;
      } else if (kind === 'fees') {
        const fee = 1 + Math.floor(rand() * 300), share = Math.floor(rand() * 2001);
        info = { fee, share };
        await send(owner, [[P(owner).set_pool_fees, { token_a: a, token_b: b, fee_bps: fee, owner_share_bps: share }]]);
        sent = true;
      } else if (kind === 'pause') {
        await send(owner, [[P(owner).set_paused, { value: true }]]);
        sent = true;
        await refused(`step ${step}: swap while paused`, () => send(s, swapOp(s, tin, tout, 1000n)), null, /paused/);
        await send(owner, [[P(owner).set_paused, { value: false }]]);
      }
    } catch (e) { ok = false; info.why = why(e); }
    // an action that went through but whose follow-up reads failed is a test problem, not a refusal
    if (!ok && sent) check(`step ${step}: ${kind} went through but the checks after it failed`, false, info);
    count(kind, sent);
    if (!sent) {
      // a refusal must change nothing
      const p1 = await getPool(a, b);
      check(`step ${step}: refused ${kind} changed nothing`, j(p0) === j(p1), { info, p0, p1 });
    }
    const p1 = await getPool(a, b);
    if (kind !== 'fees') check(`step ${step}: LP share value did not go down (${kind})`, shareValueOk(key, p1), { info, p1 });
    else shareValueOk(key, p1);
    if (!(await checkBooks(`step ${step} ${kind} ${j(info)}`))) break;
  }
  console.log('random run (seed ' + SEED + '):', j(stats));
  // a run where everything was refused proves nothing: each kind of action must have gone through at least once
  for (const k of ['swap', 'exact', 'add', 'remove', 'exit', 'move', 'claimfees', 'fees', 'pause']) check(`random run did some ${k} for real`, !!stats[k] && stats[k].ok > 0, stats[k]);

  // ---------- 12. everyone leaves: the pool must be able to pay every share and every claim ----------
  for (const [a, b] of PAIRS) for (const u of USERS) {
    const sh = await shares(a, b, u.address);
    if (sh > 0n) { let ok = true; try { await send(u, [[P(u).remove_liquidity, { from: u.address, token_a: a, token_b: b, shares: sh.toString(), min_a: '0', min_b: '0' }]]); } catch (e) { ok = why(e); } check(`final withdrawal ${a.slice(0, 6)}/${b.slice(0, 6)} by ${u.address.slice(0, 6)}`, ok === true, ok); }
  }
  for (const t of TOKENS) for (const u of USERS) if ((await claimable(t, u.address)) > 0n) { let ok = true; try { await send(u, [[P(u).claim_balance, { token: t, account: u.address, to: u.address }]]); } catch (e) { ok = why(e); } check('final claim', ok === true, ok); }
  for (const [a, b] of PAIRS) { let ok = true; try { await send(owner, [[P(owner).claim_owner_fees, { token_a: a, token_b: b, to: owner.address }]]); } catch (e) { ok = why(e); } check('final owner fee claim', ok === true, ok); }
  await checkBooks('everyone left');
  const { held, pools } = await books();
  check('only the locked minimum shares remain', pools.every(p => BigInt(p.total_shares) === 1000n), pools.map(p => p.total_shares));
  check('what is left in the pool is the KOIN for mana plus the dust behind the locked shares', held[KOIN] >= koinForMana && pools.every(p => BigInt(p.reserve_a) > 0n && BigInt(p.reserve_b) > 0n), held);

  // ---------- 13. the one-way delay switch, last ----------
  await send(owner, [[P(owner).announce_upgrade, announceFor(POOL_WASM)]]);
  await send(owner, [[P(owner).enable_upgrade_delay, {}]]);
  check('delay on, and the earlier announcement was cleared', !!(await R.get_upgrade_delay()).result?.value && !Number((await R.get_upgrade()).result?.announced_at || 0));
  await refused('delay switched on twice', () => send(owner, [[P(owner).enable_upgrade_delay, {}]]));
  await send(owner, [[P(owner).announce_upgrade, announceFor(POOL_WASM)]]);
  const u2 = (await R.get_upgrade()).result || {};
  check('delay on: window opens 24 h after the announcement and lasts 7 days', BigInt(u2.allowed_from) - BigInt(u2.announced_at) === 86400000n && BigInt(u2.allowed_until) - BigInt(u2.allowed_from) === 604800000n, u2);
  await refused('upload during the 24 h wait, even with the contract key', () => up(true), null, /authori/i);

  console.log(`STRESS TEST: ${passes} passed, ${failures} failed`);
  console.log(failures ? 'STRESS TEST: FAILED' : 'STRESS TEST: PASS');
  if (!process.env.KEEP_NODE) await new LocalKoinos().stopNode();
  process.exit(failures ? 1 : 0);
}
main().catch(e => { console.error('FATAL', e); process.exit(1); });
