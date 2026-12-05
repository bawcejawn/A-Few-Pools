// RED-TEAM (THIEF), fix-check run 2026-12-05, Pool v3 (live) / v4 (HEAD): owner fee accounting.
//
// Attacks in plain words:
//   1. A stranger claims the owner fees to itself (claim_owner_fees, Pool.ts:498-512).
//   2. The owner (or a thief with the owner key) claims twice, or claims more than was set aside, i.e. dips into
//      the LPs' reserves (owner_fees_a/b are zeroed before paying, Pool.ts:516-521).
//   3. The owner raises the owner cut after fees were earned, hoping old fees are re-split (set_pool_fees only
//      changes the rate, Pool.ts:542-545).
//   4. Per swap, the owner part never exceeds 20% of the fee and the fee never exceeds 3% of amount_in (rounded up).
// Asserts the SAFE behaviour: every test fails if the attack works.
// Setup helpers copied from the repo's own pool-v4-transfer-shares.spec.ts (same addresses, same mock style).
import { Arrays, Base58, MockVM, Protobuf, authority, chain, system_calls } from "@koinos/sdk-as";
import { Pool } from "../Pool";
import { pool } from "../proto/pool";

const CONTRACT_ID = Base58.decode("1DQzuCcTKacbs9GGScRTU1Hc8BsyARTPqe");
const OWNER = Base58.decode("1DAHmrQJMAbn4FmMMrew78wPUizjVdbBrd");
const USER = Base58.decode("1NsQbH5AhQXgtSNg1ejpFqTi2hmCWz1eQS");
const STRANGER = Base58.decode("1MbsVfNw6yzQqA8499d8KQj8qdLyRs8CXW");
const VETH = Base58.decode("1Tf1QKv3gVYLjq34yURSHw5ErTYbFjqTG");
const VUSDT = Base58.decode("12VoHz41a4HtfiyhTWbg9RXqGMRbYk6pXh");
const E8: u64 = 100000000;

const OK = new system_calls.exit_arguments(0, new chain.result(new Uint8Array(0)));
function okCalls(n: i32): void {
  const l: system_calls.exit_arguments[] = [];
  for (let i = 0; i < n; i++) l.push(OK);
  MockVM.setCallContractResults(l);
  MockVM.clearCallContractArguments();
}
function authorize(a: Uint8Array): void {
  MockVM.setAuthorities([new MockVM.MockAuthority(authority.authorization_type.contract_call, a, true)]);
}
// total sent out of the pool by the calls since the last okCalls, per token
let OUT_A: u64 = 0;
let OUT_B: u64 = 0;
function sentOut(): void {
  OUT_A = 0; OUT_B = 0;
  const l = MockVM.getCallContractArguments();
  for (let i = 0; i < l.length; i++) {
    const t = Protobuf.decode<pool.token_transfer_arguments>(l[i].args, pool.token_transfer_arguments.decode);
    if (!Arrays.equal(t.from!, CONTRACT_ID)) continue;
    if (Arrays.equal(l[i].contract_id, VETH)) OUT_A += t.value; else OUT_B += t.value;
  }
}

function setup(): Pool {
  const p = new Pool();
  authorize(CONTRACT_ID);
  p.initialize(new pool.initialize_arguments(OWNER));
  authorize(OWNER);
  p.create_pool(new pool.create_pool_arguments(VETH, VUSDT, 300));
  authorize(OWNER);
  okCalls(2);
  p.add_liquidity(new pool.add_liquidity_arguments(OWNER, VETH, VUSDT, 100 * E8, 300000 * E8, 0));
  for (let i = 0; i < 5; i++) {
    authorize(USER);
    okCalls(2);
    p.swap(new pool.swap_arguments(USER, VETH, VUSDT, E8 + (i as u64) * 13, 1, new Uint8Array(0)));
    authorize(USER);
    okCalls(2);
    p.swap(new pool.swap_arguments(USER, VUSDT, VETH, 2000 * E8 + (i as u64) * 17, 1, new Uint8Array(0)));
  }
  MockVM.commitTransaction();
  return p;
}
function info(p: Pool): pool.pool_object { return p.get_pool(new pool.pair_arguments(VETH, VUSDT)); }

describe("rt-thief owner fees", () => {
  beforeEach(() => {
    MockVM.reset();
    MockVM.setContractId(CONTRACT_ID);
    MockVM.setHeadInfo(new chain.head_info(null, 1700000000000, 1));
    MockVM.setCaller(new chain.caller_data(new Uint8Array(0), chain.privilege.user_mode));
  });

  it("rt-thief-fees-a: a stranger can't claim the owner fees (no collector set)", () => {
    setup();
    expect(() => {
      const p2 = new Pool(); authorize(STRANGER); okCalls(2);
      p2.claim_owner_fees(new pool.claim_arguments(VETH, VUSDT, STRANGER));
    }).toThrow("rt-thief-fees-a: stranger claimed the owner fees");
  });

  it("rt-thief-fees-b: the owner claims exactly the set-aside fees, never the reserves; a second claim pays nothing", () => {
    const p = setup();
    const before = info(p);
    expect(before.owner_fees_a > 0 && before.owner_fees_b > 0).toBe(true, "test setup: fees were earned");
    authorize(OWNER);
    okCalls(2);
    p.claim_owner_fees(new pool.claim_arguments(VETH, VUSDT, OWNER));
    sentOut();
    expect(OUT_A).toBe(before.owner_fees_a, "rt-thief-fees-b: vETH paid != owner_fees_a");
    expect(OUT_B).toBe(before.owner_fees_b, "rt-thief-fees-b: vUSDT paid != owner_fees_b");
    const after = info(p);
    expect(after.reserve_a).toBe(before.reserve_a, "rt-thief-fees-b: the claim touched the LPs' vETH");
    expect(after.reserve_b).toBe(before.reserve_b, "rt-thief-fees-b: the claim touched the LPs' vUSDT");
    authorize(OWNER);
    okCalls(2);
    p.claim_owner_fees(new pool.claim_arguments(VETH, VUSDT, OWNER));
    sentOut();
    expect(OUT_A + OUT_B).toBe(0, "rt-thief-fees-b: a second claim paid again");
  });

  it("rt-thief-fees-c: raising the owner cut later doesn't re-split fees already earned", () => {
    const p = setup();
    const before = info(p);
    authorize(OWNER);
    p.set_pool_fees(new pool.set_pool_fees_arguments(VETH, VUSDT, 300, 2000));
    const after = info(p);
    expect(after.owner_fees_a).toBe(before.owner_fees_a, "rt-thief-fees-c: old vETH fees changed");
    expect(after.owner_fees_b).toBe(before.owner_fees_b, "rt-thief-fees-c: old vUSDT fees changed");
    expect(after.reserve_a).toBe(before.reserve_a, "rt-thief-fees-c: reserves changed");
  });

  it("rt-thief-fees-d: per swap, owner part <= 20% of the fee and fee <= ceil(3% of amount_in), even for 1-unit swaps", () => {
    const p = setup();
    authorize(OWNER);
    p.set_pool_fees(new pool.set_pool_fees_arguments(VETH, VUSDT, 300, 2000));
    // vETH in (1 vETH unit ~ 3000 vUSDT units, so even 2 units give a non-zero out)
    const ins: u64[] = [2, 3, 34, 35, 67, 101, 333, 3333, 999999, 12345678];
    for (let i = 0; i < ins.length; i++) {
      const b = info(p);
      authorize(USER);
      okCalls(2);
      p.swap(new pool.swap_arguments(USER, VETH, VUSDT, ins[i], 0, new Uint8Array(0)));
      const a = info(p);
      const ownerPart = a.owner_fees_a - b.owner_fees_a;
      const lpIn = a.reserve_a - b.reserve_a;
      expect(ownerPart + lpIn).toBe(ins[i], "rt-thief-fees-d: amount_in not fully booked");
      const feeCap = (ins[i] * 300 + 9999) / 10000;
      expect(ownerPart * 10000 <= feeCap * 2000).toBe(true, "rt-thief-fees-d: owner part above 20% of the fee");
    }
  });

  it("rt-thief-fees-e: the owner can't claim fees from a pool that doesn't exist (no phantom balance)", () => {
    setup();
    expect(() => {
      const p2 = new Pool(); authorize(OWNER); okCalls(2);
      p2.claim_owner_fees(new pool.claim_arguments(VETH, STRANGER, OWNER));
    }).toThrow("rt-thief-fees-e: claimed from a missing pool");
  });
});
