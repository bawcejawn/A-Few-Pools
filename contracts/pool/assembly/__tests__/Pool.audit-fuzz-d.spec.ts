// Audit Bot stateful fuzz (A-Few-Pools, commit c8f4ead), adapted from references/templates/koinos-model-fuzz.spec.ts.
// One seed x 150 random steps: swaps (both directions, edge amounts 0/1/150/=reserve/3x reserve, exact and +1 min_out,
// wrong signer), add liquidity (random LP, sometimes shares_to another LP, sometimes 0 amounts), remove liquidity
// (all / half / 1 / balance+1 / 0, wrong signer), owner fee claims (owner and a stranger).
// After EVERY step: total_shares == 1000 locked + sum of holders' shares; for each token
// reserve + owner_fees == what the pool received minus what it paid (tokens are mocked, so the model counts them);
// value per share sqrt(ra*rb)/shares never decreases. Refusals are checked for the exact message where it is fixed.
// Asserts the SAFE behaviour: passes on correct code; any failure prints the seed dnd step.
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

const SEED: u32 = 101;
const STEPS: i32 = 150;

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
  rngState = SEED; heldA = 0; heldB = 0; lastVal = 0;
  MockVM.reset();
  MockVM.setContractId(CONTRACT_ID);
  MockVM.setHeadInfo(new chain.head_info(null, 1700000000000, 1)); // v2: the price oracle reads the block time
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

function checkModel(): void {
  const p = info();
  let sum: u64 = 1000;
  for (let i = 0; i < LPS.length; i++) sum += sharesOf(LPS[i]);
  expect(p.total_shares).toBe(sum, "total_shares != 1000 locked + sum of holders" + where());
  expect(p.reserve_a + p.owner_fees_a).toBe(heldA, "token a: reserve + owner fees != tokens held" + where());
  expect(p.reserve_b + p.owner_fees_b).toBe(heldB, "token b: reserve + owner fees != tokens held" + where());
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

function step(): void {
  const k = pick(10);
  if (k <= 3) doSwap();
  else if (k <= 5) doAdd();
  else if (k <= 8) doRemove();
  else doClaim();
  MockVM.setAuthorities([]);
}

describe("AUDIT pool fuzz seed d", () => {
  it("pool invariants hold for 150 random steps, seed d", () => {
    setup();
    checkModel();
    for (let i = 0; i < STEPS; i++) {
      curStep = i;
      step();
      checkModel();
    }
  });
});
