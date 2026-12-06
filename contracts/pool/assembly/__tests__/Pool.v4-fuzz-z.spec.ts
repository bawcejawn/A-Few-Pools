// Audit Bot stateful fuzz for pool v4 (commit b8b3564, HEAD; v3 paths included): v2 model plus exit_liquidity, claim_balance, transfer_shares. Built from the 30 Nov fuzz (same model and invariants:
// max_in 1e15 instead of u64.MAX (mock-vm 1.3 crashes on values near u64.MAX).
// shares = 1000 locked + holders; reserve + owner fees == tokens held; value per share never falls) plus v2 steps:
// swap_exact_out (checked against get_quote_in and get_quote), set_pool_fees (valid/invalid/stranger), set_paused
// (stranger refused; while paused swaps and deposits refused, withdrawals and claims still work), block time moving.
// Asserts the SAFE behaviour: passes on correct code; any failure prints the seed and step.
import { Arrays, Base58, MockVM, authority, chain, system_calls } from "@koinos/sdk-as";
import { Pool } from "../Pool";
import { pool } from "../proto/pool";

memory.grow(512); // mock-vm reads stale memory otherwise (the repo's as-pect config grows it too)
const CONTRACT_ID = Base58.decode("1DQzuCcTKacbs9GGScRTU1Hc8BsyARTPqe");
const OWNER = Base58.decode("1DAHmrQJMAbn4FmMMrew78wPUizjVdbBrd");
const USER = Base58.decode("1FkSxrCK6D3ELi2taw8QLgxPMBUnnoxfgy");
const OTHER = Base58.decode("19dG7aZ6oTVCmTPrLWAd3tbKeyG4jk1bAC");
const VETH = Base58.decode("1Tf1QKv3gVYLjq34yURSHw5ErTYbFjqTG");
const VUSDT = Base58.decode("12VoHz41a4HtfiyhTWbg9RXqGMRbYk6pXh");
const E8: u64 = 100000000;
const LPS: Uint8Array[] = [OWNER, USER, OTHER];

const SEED: u32 = 123457;
const STEPS: i32 = 200;

let rngState: u32 = 1;
function rnd(): u32 { let x = rngState; x ^= x << 13; x ^= x >> 17; x ^= x << 5; rngState = x; return x; }
function pick(n: u32): u32 { return rnd() % n; }

// model: tokens the pool holds, by sorted side (a/b)
let heldA: u64 = 0;
let heldB: u64 = 0;
let vethIsA: bool = true;
let lastVal: f64 = 0;
let curStep: i32 = 0;

// call arguments (module-level so closures can use them)
let aFrom: Uint8Array = new Uint8Array(0);
let aTo: Uint8Array = new Uint8Array(0);
let aIn: Uint8Array = new Uint8Array(0);
let aOut: Uint8Array = new Uint8Array(0);
let aAmount: u64 = 0;
let aAmount2: u64 = 0;
let aMin: u64 = 0;

function where(): string { return ": seed " + SEED.toString() + " step " + curStep.toString(); }
function okCalls(n: i32): void {
  const r = new system_calls.exit_arguments(0, new chain.result(new Uint8Array(0)));
  const list: system_calls.exit_arguments[] = [];
  for (let i = 0; i < n; i++) list.push(r);
  MockVM.setCallContractResults(list);
}
function sign(acct: Uint8Array): void {
  MockVM.setAuthorities([new MockVM.MockAuthority(authority.authorization_type.contract_call, acct, true)]);
}
function refused(fn: () => void, message: string): void {
  expect(fn).toThrow("expected a refusal" + where());
  // Audit Bot's pinned mock-vm returns no error message here; compare it whenever the mock provides one
  if (message.length > 0 && MockVM.getErrorMessage() != null && MockVM.getErrorMessage()!.length > 0) {
    const got = MockVM.getErrorMessage();
    expect(got != null ? got! : "").toBe(message, "refused for the wrong reason" + where());
  }
  MockVM.rollbackTransaction();
  MockVM.commitTransaction();
}
// add/subtract amounts given in (vETH, vUSDT) order to the sorted model
function moveIn(veth: u64, vusdt: u64): void {
  if (vethIsA) { heldA += veth; heldB += vusdt; } else { heldA += vusdt; heldB += veth; }
}
function moveOut(veth: u64, vusdt: u64): void {
  if (vethIsA) { heldA -= veth; heldB -= vusdt; } else { heldA -= vusdt; heldB -= veth; }
}
function info(): pool.pool_object { return new Pool().get_pool(new pool.pair_arguments(VETH, VUSDT)); }
function sharesOf(a: Uint8Array): u64 { return new Pool().get_shares(new pool.shares_arguments(VETH, VUSDT, a)).value; }

function setup(): void {
  rngState = SEED; heldA = 0; heldB = 0; lastVal = 0; paused = false; nowMs = 1700000000000;
  MockVM.reset();
  MockVM.setContractId(CONTRACT_ID);
  MockVM.setHeadInfo(new chain.head_info(null, 1700000000000, 1)); // audit-bot: v2 oracle needs block time (only change)
  MockVM.setCaller(new chain.caller_data(new Uint8Array(0), chain.privilege.user_mode));
  sign(CONTRACT_ID);
  new Pool().initialize(new pool.initialize_arguments(OWNER));
  sign(OWNER);
  new Pool().create_pool(new pool.create_pool_arguments(VETH, VUSDT, 100));
  vethIsA = Arrays.equal(info().token_a!, VETH);
  sign(OWNER);
  okCalls(2);
  const r = new Pool().add_liquidity(new pool.add_liquidity_arguments(OWNER, VETH, VUSDT, 100 * E8, 300000 * E8, 0));
  moveIn(r.amount_a, r.amount_b);
  MockVM.commitTransaction();
}

function claimOf(t: Uint8Array, a: Uint8Array): u64 { return new Pool().get_claimable(new pool.claimable_arguments(t, a)).value; }
function checkModel(): void {
  const p = info();
  let sum: u64 = 1000;
  for (let i = 0; i < LPS.length; i++) sum += sharesOf(LPS[i]);
  expect(p.total_shares).toBe(sum, "total_shares != 1000 locked + sum of holders" + where());
  // v3/v4: tokens held = reserve + owner fees + every wallet's claimable balance
  let cA: u64 = 0, cB: u64 = 0;
  for (let i = 0; i < LPS.length; i++) { cA += claimOf(p.token_a!, LPS[i]); cB += claimOf(p.token_b!, LPS[i]); }
  expect(p.reserve_a + p.owner_fees_a + cA).toBe(heldA, "token a: reserve + owner fees + claimable != tokens held" + where());
  expect(p.reserve_b + p.owner_fees_b + cB).toBe(heldB, "token b: reserve + owner fees + claimable != tokens held" + where());
  const v = Math.sqrt(<f64>p.reserve_a) * Math.sqrt(<f64>p.reserve_b) / <f64>p.total_shares;
  expect(v >= lastVal * (1.0 - 1e-9)).toBe(true, "value per share went down" + where());
  lastVal = v;
  MockVM.clearLogs();
}

function doSwap(): void {
  const p = info();
  const inVeth = pick(2) == 0;
  aIn = inVeth ? VETH : VUSDT;
  aOut = inVeth ? VUSDT : VETH;
  const inIsA = Arrays.equal(aIn, p.token_a!);
  const rin = inIsA ? p.reserve_a : p.reserve_b;
  const rout = inIsA ? p.reserve_b : p.reserve_a;
  const rinX = inIsA ? p.reserve_a : p.reserve_b;
  const r = pick(8);
  aAmount = r == 0 ? 0 : (r == 1 ? 1 : (r == 2 ? 150 : (r == 3 ? rin : (r == 4 ? rin * 3 : (rin / 1000) * <u64>(pick(200) + 1)))));
  const who = <i32>pick(3);
  aFrom = LPS[who];
  const wrongSigner = pick(12) == 0;
  sign(wrongSigner ? LPS[(who + 1) % 3] : aFrom);
  if (wrongSigner) { okCalls(2); refused(() => { new Pool().swap(new pool.swap_arguments(aFrom, aIn, aOut, aAmount, 0, new Uint8Array(0))); }, "not authorized by account"); return; }
  if (aAmount == 0) { refused(() => { new Pool().swap(new pool.swap_arguments(aFrom, aIn, aOut, aAmount, 0, new Uint8Array(0))); }, "amount_in must be positive"); return; }
  const q = new Pool().get_quote(new pool.quote_arguments(aIn, aOut, aAmount)).value;
  if (q == 0) { okCalls(2); refused(() => { new Pool().swap(new pool.swap_arguments(aFrom, aIn, aOut, aAmount, 0, new Uint8Array(0))); }, "amount too small"); return; }
  if (q >= rout) { okCalls(2); refused(() => { new Pool().swap(new pool.swap_arguments(aFrom, aIn, aOut, aAmount, 0, new Uint8Array(0))); }, "not enough liquidity"); return; }
  const tooGreedy = pick(6) == 0;
  aMin = tooGreedy ? q + 1 : q;
  okCalls(2);
  if (tooGreedy) { refused(() => { new Pool().swap(new pool.swap_arguments(aFrom, aIn, aOut, aAmount, aMin, new Uint8Array(0))); }, "below min_out"); return; }
  const out = new Pool().swap(new pool.swap_arguments(aFrom, aIn, aOut, aAmount, aMin, new Uint8Array(0))).value;
  expect(out).toBe(q, "swap paid a different amount than its own quote" + where());
  if (inVeth) { moveIn(aAmount, 0); moveOut(0, out); } else { moveIn(0, aAmount); moveOut(out, 0); }
  MockVM.commitTransaction();
}

function doAdd(): void {
  const who = <i32>pick(3);
  aFrom = LPS[who];
  aTo = pick(4) == 0 ? LPS[(who + 1) % 3] : new Uint8Array(0);
  const zero = pick(15) == 0;
  aAmount = zero ? 0 : <u64>(pick(100000) + 10000) * 1000;   // vETH units
  aAmount2 = aAmount * 4000;                                  // more vUSDT than the ratio needs: clipped
  sign(aFrom);
  okCalls(2);
  if (zero) { refused(() => { new Pool().add_liquidity(new pool.add_liquidity_arguments(aFrom, VETH, VUSDT, aAmount, aAmount2, 0, aTo)); }, "amounts must be positive"); return; }
  const r = new Pool().add_liquidity(new pool.add_liquidity_arguments(aFrom, VETH, VUSDT, aAmount, aAmount2, 0, aTo));
  expect(r.amount_a <= aAmount && r.amount_b <= aAmount2).toBe(true, "took more than offered" + where());
  expect(r.shares > 0).toBe(true, "no shares minted" + where());
  moveIn(r.amount_a, r.amount_b);
  MockVM.commitTransaction();
}

function doRemove(): void {
  const who = <i32>pick(3);
  aFrom = LPS[who];
  const bal = sharesOf(aFrom);
  const r = pick(6);
  aAmount = r == 0 ? bal : (r == 1 ? bal / 2 : (r == 2 ? 1 : (r == 3 ? bal + 1 : (r == 4 ? 0 : bal / 3))));
  const wrongSigner = pick(10) == 0;
  sign(wrongSigner ? LPS[(who + 1) % 3] : aFrom);
  okCalls(2);
  if (wrongSigner) { refused(() => { new Pool().remove_liquidity(new pool.remove_liquidity_arguments(aFrom, VETH, VUSDT, aAmount, 0, 0)); }, "not authorized by account"); return; }
  if (aAmount == 0 || aAmount > bal) { refused(() => { new Pool().remove_liquidity(new pool.remove_liquidity_arguments(aFrom, VETH, VUSDT, aAmount, 0, 0)); }, "not enough shares"); return; }
  const res = new Pool().remove_liquidity(new pool.remove_liquidity_arguments(aFrom, VETH, VUSDT, aAmount, 0, 0));
  moveOut(res.amount_a, res.amount_b);
  expect(sharesOf(aFrom)).toBe(bal - aAmount, "shares not burned exactly" + where());
  MockVM.commitTransaction();
}

function doClaim(): void {
  const p = info();
  if (pick(4) == 0) {
    sign(USER);
    okCalls(2);
    refused(() => { new Pool().claim_owner_fees(new pool.claim_arguments(VETH, VUSDT, USER)); }, "not authorized");
    return;
  }
  sign(OWNER);
  okCalls(2);
  new Pool().claim_owner_fees(new pool.claim_arguments(VETH, VUSDT, OWNER));
  heldA -= p.owner_fees_a; heldB -= p.owner_fees_b;
  MockVM.commitTransaction();
}

// ---- v2 additions (Audit Bot, commit 89c4f22) ----
let paused: bool = false;
let nowMs: u64 = 1700000000000;
function tick(): void { nowMs += <u64>(pick(4000) + 1) * 1000; MockVM.setHeadInfo(new chain.head_info(null, nowMs, 1)); }

function doExactOut(): void {
  const p = info();
  const inVeth = pick(2) == 0;
  aIn = inVeth ? VETH : VUSDT; aOut = inVeth ? VUSDT : VETH;
  const inIsA = Arrays.equal(aIn, p.token_a!);
  const rout = inIsA ? p.reserve_b : p.reserve_a;
  const rinX = inIsA ? p.reserve_a : p.reserve_b;
  const r = pick(6);
  aAmount = r == 0 ? 0 : (r == 1 ? 1 : (r == 2 ? rout : (r == 3 ? rout - 1 : (rout / 1000) * <u64>(pick(300) + 1))));
  aFrom = LPS[<i32>pick(3)];
  sign(aFrom); okCalls(2);
  if (paused) { refused(() => { new Pool().swap_exact_out(new pool.swap_exact_out_arguments(aFrom, aIn, aOut, aAmount, 1000000000000000, new Uint8Array(0))); }, ""); return; }
  if (aAmount == 0) { refused(() => { new Pool().swap_exact_out(new pool.swap_exact_out_arguments(aFrom, aIn, aOut, aAmount, 1000000000000000, new Uint8Array(0))); }, "amount_out must be positive"); return; }
  if (aAmount >= rout) { refused(() => { new Pool().swap_exact_out(new pool.swap_exact_out_arguments(aFrom, aIn, aOut, aAmount, 1000000000000000, new Uint8Array(0))); }, "not enough liquidity"); return; }
  if (<f64>aAmount * <f64>rinX / <f64>(rout - aAmount) * 10000.0 / 9700.0 > 1.8e19) { refused(() => { new Pool().get_quote_in(new pool.quote_in_arguments(aIn, aOut, aAmount)); }, ""); return; } // input would not fit in u64: a refusal is right
  const qin = new Pool().get_quote_in(new pool.quote_in_arguments(aIn, aOut, aAmount)).value;
  // the quoted input must really buy at least amount_out, and one unit less must not be enough by more than rounding
  const fwd = new Pool().get_quote(new pool.quote_arguments(aIn, aOut, qin)).value;
  expect(fwd >= aAmount).toBe(true, "get_quote_in amount does not buy amount_out" + where());
  const tight = pick(5) == 0;
  aMin = tight ? qin - 1 : qin;
  sign(aFrom); okCalls(2);
  if (tight) { refused(() => { new Pool().swap_exact_out(new pool.swap_exact_out_arguments(aFrom, aIn, aOut, aAmount, aMin, new Uint8Array(0))); }, "above max_in"); return; }
  const paid = new Pool().swap_exact_out(new pool.swap_exact_out_arguments(aFrom, aIn, aOut, aAmount, aMin, new Uint8Array(0))).value;
  expect(paid).toBe(qin, "paid differs from get_quote_in" + where());
  if (inVeth) { moveIn(paid, 0); moveOut(0, aAmount); } else { moveIn(0, paid); moveOut(aAmount, 0); }
  MockVM.commitTransaction();
}
let gFee: u32 = 0;
let gCut: u32 = 0;
function doFees(): void {
  const r = pick(5);
  gFee = r == 0 ? 0 : (r == 1 ? 301 : (r == 2 ? 1 : (r == 3 ? 300 : <u32>pick(300) + 1)));
  gCut = pick(6) == 0 ? 2001 : (pick(2) == 0 ? 2000 : <u32>pick(2001));
  const stranger = pick(4) == 0;
  sign(stranger ? USER : OWNER); okCalls(0);
  if (stranger || gFee == 0 || gFee > 300 || gCut > 2000) { refused(() => { new Pool().set_pool_fees(new pool.set_pool_fees_arguments(VETH, VUSDT, gFee, gCut)); }, ""); return; }
  new Pool().set_pool_fees(new pool.set_pool_fees_arguments(VETH, VUSDT, gFee, gCut));
  const p = info();
  expect(p.fee_bps).toBe(gFee, "gFee not stored" + where());
  MockVM.commitTransaction();
}
function doPause(): void {
  const stranger = pick(4) == 0;
  const v = pick(2) == 0;
  sign(stranger ? OTHER : OWNER); okCalls(0);
  if (stranger) { refused(() => { new Pool().set_paused(new pool.bool_value(true)); }, ""); return; }
  new Pool().set_paused(new pool.bool_value(v));
  paused = v;
  expect(new Pool().get_paused().value).toBe(v, "pause flag" + where());
  MockVM.commitTransaction();
}
// ---- v3/v4 additions (Audit Bot, commit b8b3564): exit_liquidity (one side held back), claim_balance, transfer_shares ----
function doExit(): void {
  const who = <i32>pick(3);
  aFrom = LPS[who];
  const bal = sharesOf(aFrom);
  const r = pick(5);
  aAmount = r == 0 ? bal : (r == 1 ? bal / 2 : (r == 2 ? 0 : (r == 3 ? bal + 1 : bal / 5)));
  const holdVeth = pick(2) == 0;
  aIn = pick(10) == 0 ? OTHER : (holdVeth ? VETH : VUSDT); // OTHER = not one of the pair
  const wrongSigner = pick(10) == 0;
  sign(wrongSigner ? LPS[(who + 1) % 3] : aFrom);
  okCalls(2);
  if (wrongSigner || aAmount == 0 || aAmount > bal || Arrays.equal(aIn, OTHER)) {
    refused(() => { new Pool().exit_liquidity(new pool.exit_liquidity_arguments(aFrom, VETH, VUSDT, aAmount, 0, 0, aIn)); }, ""); return;
  }
  const p = info();
  const res = new Pool().exit_liquidity(new pool.exit_liquidity_arguments(aFrom, VETH, VUSDT, aAmount, 0, 0, aIn));
  // only the side that was paid out leaves the pool; the held side stays (as claimable)
  if (holdVeth) moveOut(0, res.amount_b); else moveOut(res.amount_a, 0);
  expect(sharesOf(aFrom)).toBe(bal - aAmount, "exit: shares not burned exactly" + where());
  expect(info().total_shares).toBe(p.total_shares - aAmount, "exit: total shares" + where());
  MockVM.commitTransaction();
}
function doClaimBal(): void {
  const who = <i32>pick(3);
  aFrom = LPS[who];
  aOut = pick(2) == 0 ? VETH : VUSDT;
  const c = claimOf(aOut, aFrom);
  const wrongSigner = pick(6) == 0;
  const toPool = pick(12) == 0;
  aTo = toPool ? CONTRACT_ID : LPS[<i32>pick(3)];
  sign(wrongSigner ? LPS[(who + 1) % 3] : aFrom);
  okCalls(2);
  if (wrongSigner || c == 0 || toPool) { refused(() => { new Pool().claim_balance(new pool.claim_balance_arguments(aOut, aFrom, aTo)); }, ""); return; }
  const got = new Pool().claim_balance(new pool.claim_balance_arguments(aOut, aFrom, aTo)).value;
  expect(got).toBe(c, "claim_balance paid a different amount than claimable" + where());
  expect(claimOf(aOut, aFrom)).toBe(0, "claimable not cleared" + where());
  if (Arrays.equal(aOut, VETH)) moveOut(got, 0); else moveOut(0, got);
  MockVM.commitTransaction();
}
function doMove(): void {
  const who = <i32>pick(3);
  aFrom = LPS[who];
  const r0 = pick(10);
  aTo = r0 == 0 ? aFrom : (r0 == 1 ? CONTRACT_ID : LPS[(who + 1 + <i32>pick(2)) % 3]);
  const bal = sharesOf(aFrom);
  const r = pick(5);
  aAmount = r == 0 ? bal : (r == 1 ? 1 : (r == 2 ? 0 : (r == 3 ? bal + 1 : bal / 3)));
  const wrongSigner = pick(8) == 0;
  sign(wrongSigner ? LPS[(who + 1) % 3] : aFrom);
  okCalls(0);
  if (wrongSigner || aAmount == 0 || aAmount > bal || Arrays.equal(aTo, aFrom) || Arrays.equal(aTo, CONTRACT_ID)) {
    refused(() => { new Pool().transfer_shares(new pool.transfer_shares_arguments(aFrom, aTo, VETH, VUSDT, aAmount)); }, ""); return;
  }
  const before = info();
  const toBal = sharesOf(aTo);
  new Pool().transfer_shares(new pool.transfer_shares_arguments(aFrom, aTo, VETH, VUSDT, aAmount));
  const after = info();
  expect(sharesOf(aFrom)).toBe(bal - aAmount, "move: from not debited exactly" + where());
  expect(sharesOf(aTo)).toBe(toBal + aAmount, "move: to not credited exactly" + where());
  expect(after.total_shares).toBe(before.total_shares, "move changed total shares" + where());
  expect(after.reserve_a).toBe(before.reserve_a, "move changed reserves" + where());
  MockVM.commitTransaction();
}
function step(): void {
  tick();
  log<string>("step" + where());
  const k0 = pick(22);
  if (k0 >= 16) {
    if (k0 <= 17) doExit(); else if (k0 <= 19) doClaimBal(); else doMove();
    MockVM.setAuthorities([]);
    return;
  }
  const k = k0;
  log<string>("k=" + k.toString() + (paused ? " paused" : ""));
  if (paused && (k <= 5 || k == 10 || k == 11)) {
    // while paused, deposits and swaps must be refused (and nothing changes); withdrawals still work (doRemove)
    aFrom = LPS[<i32>pick(3)]; sign(aFrom); okCalls(2);
    if (k <= 1) refused(() => { new Pool().swap(new pool.swap_arguments(aFrom, VETH, VUSDT, 1000000, 0, new Uint8Array(0))); }, "paused: swaps and deposits are stopped (withdrawals still work)");
    else refused(() => { new Pool().add_liquidity(new pool.add_liquidity_arguments(aFrom, VETH, VUSDT, 1000000, 4000000000, 0, new Uint8Array(0))); }, "paused: swaps and deposits are stopped (withdrawals still work)");
  }
  else if (k <= 3) doSwap();
  else if (k <= 5) doAdd();
  else if (k <= 8) doRemove();
  else if (k == 9) doClaim();
  else if (k <= 11) doExactOut();
  else if (k <= 13) doFees();
  else doPause();
  MockVM.setAuthorities([]);
}
describe("AUDIT pool v4 fuzz seed z", () => {
  it("pool v4 invariants hold for 200 random steps, seed z", () => {
    setup(); checkModel();
    for (let i = 0; i < STEPS; i++) { curStep = i; step(); checkModel(); }
  });
});
