// AB-050 (AFP-C-07, audit 2026-12-11): one token that refuses transfers (for example frozen by its admin) must not stop
// the owner collecting the other token's fees. The refused side stays owed for a later claim; if nothing at all can be
// paid, the claim fails and nothing changes. The caller names the frozen token (hold_token), as with exit_liquidity.
import { Arrays, Base58, MockVM, Protobuf, authority, chain, system_calls } from "@koinos/sdk-as";
import { Pool } from "../Pool";
import { pool } from "../proto/pool";
import { feesOn } from "./fee-helpers";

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


describe("pool v5 AB-050 owner fees with one frozen token", () => {
  beforeEach(() => {
    MockVM.reset();
    MockVM.setContractId(CONTRACT_ID);
    MockVM.setHeadInfo(new chain.head_info(null, 1700000000000, 1));
    MockVM.setCaller(new chain.caller_data(new Uint8Array(0), chain.privilege.user_mode));
  });

  it("hold vETH: only the vUSDT fees are paid (vETH is never called), the vETH fees stay owed; a later claim pays them", () => {
    const p = setup();
    const before = info(p);
    authorize(OWNER); okCalls(1);
    p.claim_owner_fees(new pool.claim_arguments(VETH, VUSDT, OWNER, VETH));
    sentOut();
    expect(OUT_A).toBe(0, "the frozen token is never called");
    expect(OUT_B).toBe(before.owner_fees_b);
    expect(MockVM.getCallContractArguments().length).toBe(1);
    MockVM.commitTransaction();
    const after = info(p);
    expect(after.owner_fees_a).toBe(before.owner_fees_a, "the held side stays owed");
    expect(after.owner_fees_b).toBe(0);
    expect(after.reserve_a).toBe(before.reserve_a);
    expect(after.reserve_b).toBe(before.reserve_b);
    authorize(OWNER); okCalls(2);
    p.claim_owner_fees(new pool.claim_arguments(VETH, VUSDT, OWNER));
    sentOut();
    expect(OUT_A).toBe(before.owner_fees_a, "paid once the token moves again");
    expect(OUT_B).toBe(0, "never paid twice");
    expect(info(p).owner_fees_a).toBe(0);
  });

  it("hold vUSDT (pair named in the other order): the vETH fees are paid, the vUSDT fees stay owed", () => {
    const p = setup();
    const before = info(p);
    authorize(OWNER); okCalls(1);
    p.claim_owner_fees(new pool.claim_arguments(VUSDT, VETH, OWNER, VUSDT));
    sentOut();
    expect(OUT_A).toBe(before.owner_fees_a);
    expect(OUT_B).toBe(0);
    const after = info(p);
    expect(after.owner_fees_a).toBe(0);
    expect(after.owner_fees_b).toBe(before.owner_fees_b);
  });

  it("a hold_token that is not one of the pair is refused", () => {
    setup();
    authorize(OWNER); okCalls(2);
    expect(() => { new Pool().claim_owner_fees(new pool.claim_arguments(VETH, VUSDT, OWNER, USER)); }).toThrow();
    expect(MockVM.getErrorMessage()).toBe("hold_token must be one of the pair");
  });

  it("without hold_token both sides are paid, as before", () => {
    const p = setup();
    const before = info(p);
    authorize(OWNER); okCalls(2);
    p.claim_owner_fees(new pool.claim_arguments(VETH, VUSDT, OWNER));
    sentOut();
    expect(OUT_A).toBe(before.owner_fees_a);
    expect(OUT_B).toBe(before.owner_fees_b);
  });

  it("a hold_token of the wrong length is refused as an invalid token", () => {
    setup();
    authorize(OWNER); okCalls(2);
    expect(() => { new Pool().claim_owner_fees(new pool.claim_arguments(VETH, VUSDT, OWNER, new Uint8Array(24))); }).toThrow();
    expect(MockVM.getErrorMessage()).toBe("invalid token");
  });

  it("the fee collector can hold a side too: the other side goes to fee_to, the held side stays owed", () => {
    const p = setup();
    authorize(OWNER);
    feesOn(p, new pool.fee_settings(USER, STRANGER));
    MockVM.commitTransaction();
    const before = info(p);
    authorize(STRANGER); okCalls(1);
    p.claim_owner_fees(new pool.claim_arguments(VETH, VUSDT, STRANGER, VETH));
    sentOut();
    expect(OUT_A).toBe(0);
    expect(OUT_B).toBe(before.owner_fees_b);
    const l = MockVM.getCallContractArguments();
    expect(l.length).toBe(1);
    const t = Protobuf.decode<pool.token_transfer_arguments>(l[0].args, pool.token_transfer_arguments.decode);
    expect(Arrays.equal(t.to!, USER)).toBe(true, "paid to fee_to, not to the collector's chosen address");
    const after = info(p);
    expect(after.owner_fees_a).toBe(before.owner_fees_a);
    expect(after.owner_fees_b).toBe(0);
  });
});
