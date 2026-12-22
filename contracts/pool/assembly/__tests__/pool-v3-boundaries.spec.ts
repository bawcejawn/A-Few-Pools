// AB-040: one exact-boundary test per line that mutation testing showed no test would notice (M0025, M0035,
// M0040, M0037). Each `it` stands alone (mock-vm keeps a refused call's writes).
import { Base58, MockVM, authority, chain, system_calls, u128 } from "@koinos/sdk-as";
import { Pool } from "../Pool";
import { pool } from "../proto/pool";
import { feesOn } from "./fee-helpers";

const CONTRACT_ID = Base58.decode("1DQzuCcTKacbs9GGScRTU1Hc8BsyARTPqe");
const OWNER = Base58.decode("1DAHmrQJMAbn4FmMMrew78wPUizjVdbBrd");
const USER = Base58.decode("1FkSxrCK6D3ELi2taw8QLgxPMBUnnoxfgy");
const OTHER = Base58.decode("19dG7aZ6oTVCmTPrLWAd3tbKeyG4jk1bAC");
const COLLECTOR = Base58.decode("1NsQbH5AhQXgtSNg1ejpFqTi2hmCWz1eQS");
const VETH = Base58.decode("1Tf1QKv3gVYLjq34yURSHw5ErTYbFjqTG");
const VUSDT = Base58.decode("12VoHz41a4HtfiyhTWbg9RXqGMRbYk6pXh");
const E8: u64 = 100000000;

function okCalls(n: i32): void {
  const list: system_calls.exit_arguments[] = [];
  for (let i = 0; i < n; i++) list.push(new system_calls.exit_arguments(0, new chain.result(new Uint8Array(0))));
  MockVM.setCallContractResults(list);
}
function auth(a: Uint8Array): void {
  MockVM.setAuthorities([new MockVM.MockAuthority(authority.authorization_type.contract_call, a, true)]);
}
function setup(): Pool {
  const p = new Pool();
  auth(CONTRACT_ID);
  p.initialize(new pool.initialize_arguments(OWNER));
  auth(OWNER);
  p.create_pool(new pool.create_pool_arguments(VETH, VUSDT, 100));
  return p;
}
let P: Pool | null = null;

describe("AB-040 exact boundaries", () => {
  beforeEach(() => {
    MockVM.reset();
    MockVM.setContractId(CONTRACT_ID);
    MockVM.setHeadInfo(new chain.head_info(null, 1700000000000, 1));
    MockVM.setCaller(new chain.caller_data(new Uint8Array(0), chain.privilege.user_mode));
  });

  it("M0025: a withdrawal whose minimums are met exactly goes through", () => {
    const p = setup();
    auth(USER); okCalls(2);
    const r = p.add_liquidity(new pool.add_liquidity_arguments(USER, VETH, VUSDT, 10 * E8, 30000 * E8, 0));
    const info = p.get_pool(new pool.pair_arguments(VETH, VUSDT));
    const half = r.shares / 2;
    // exactly what the pool pays for `half` shares, in the caller's (vETH, vUSDT) order
    const vethIsA = info.token_a!.length == 25 && Base58.encode(info.token_a!) == Base58.encode(VETH);
    const outA = u64(u128.div(u128.mul(u128.fromU64(half), u128.fromU64(info.reserve_a)), u128.fromU64(info.total_shares)).toU64());
    const outB = u64(u128.div(u128.mul(u128.fromU64(half), u128.fromU64(info.reserve_b)), u128.fromU64(info.total_shares)).toU64());
    const minVeth = vethIsA ? outA : outB, minVusdt = vethIsA ? outB : outA;
    auth(USER); okCalls(2);
    const out = p.remove_liquidity(new pool.remove_liquidity_arguments(USER, VETH, VUSDT, half, minVeth, minVusdt));
    expect(out != null).toBe(true, "minimums met exactly must be accepted");
  });

  it("M0035: a deposit with one zero amount is refused (vETH side)", () => {
    P = setup();
    auth(USER); okCalls(2);
    expect(() => { P!.add_liquidity(new pool.add_liquidity_arguments(USER, VETH, VUSDT, 0, 30000 * E8, 0)); }).toThrow("one zero amount");
  });

  it("M0035: a deposit with one zero amount is refused (vUSDT side)", () => {
    P = setup();
    auth(USER); okCalls(2);
    expect(() => { P!.add_liquidity(new pool.add_liquidity_arguments(USER, VETH, VUSDT, 10 * E8, 0, 0)); }).toThrow("one zero amount");
  });

  it("M0040: a first deposit worth exactly 1000 shares is refused (nothing would be left for the depositor)", () => {
    P = setup();
    auth(USER); okCalls(2);
    expect(() => { P!.add_liquidity(new pool.add_liquidity_arguments(USER, VETH, VUSDT, 1000, 1000, 0)); }).toThrow("root == MINIMUM_SHARES");
  });

  it("M0040: a first deposit worth 1001 shares goes through and mints exactly 1", () => {
    const p = setup();
    auth(USER); okCalls(2);
    const r = p.add_liquidity(new pool.add_liquidity_arguments(USER, VETH, VUSDT, 1001, 1001, 0));
    expect(r.shares).toBe(1);
  });

  it("M0037: with a collector set, someone else can't claim owner fees", () => {
    P = setup();
    auth(OWNER);
    feesOn(P!, new pool.fee_settings(COLLECTOR, COLLECTOR));
    auth(OTHER); okCalls(2);
    expect(() => { P!.claim_owner_fees(new pool.claim_arguments(VETH, VUSDT, OTHER)); }).toThrow("not the collector");
  });

  it("M0037: with no collector set, only the owner can claim", () => {
    P = setup();
    auth(COLLECTOR); okCalls(2);
    expect(() => { P!.claim_owner_fees(new pool.claim_arguments(VETH, VUSDT, COLLECTOR)); }).toThrow("no collector");
  });
});
