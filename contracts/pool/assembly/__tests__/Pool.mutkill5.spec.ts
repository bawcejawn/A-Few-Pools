// Audit Bot RUN 1 mutation follow-up (attempt 4 survivors). Project: contracts/pool. Expected today: PASS.
// M0021 (Pool.ts `bOptimal <= amountB` in add_liquidity -> `<`; was line 1021 at 1f8ec10): a deposit exactly at the pool ratio must keep amount A. In a 3:10
// pool, depositing 1 of token a and 3 of token b is accepted today; under the mutant token a rounds to 0 and the
// deposit is refused ("not enough shares minted").
import { Arrays, Base58, MockVM, Protobuf, authority, chain, system_calls } from "@koinos/sdk-as";
import { Pool } from "../Pool";
import { pool } from "../proto/pool";

memory.grow(512);
const CONTRACT_ID = Base58.decode("1DQzuCcTKacbs9GGScRTU1Hc8BsyARTPqe");
const OWNER = Base58.decode("1DAHmrQJMAbn4FmMMrew78wPUizjVdbBrd");
const NEW_OWNER = Base58.decode("1FkSxrCK6D3ELi2taw8QLgxPMBUnnoxfgy");
const LP = Base58.decode("19dG7aZ6oTVCmTPrLWAd3tbKeyG4jk1bAC");
const BOT = Base58.decode("1N8iYrYEJdCVK1rhbqv3qZUzHcpoeKmFnj");
const STRANGER = Base58.decode("1MbsVfNw6yzQqA8499d8KQj8qdLyRs8CXW");
const VETH = Base58.decode("1Tf1QKv3gVYLjq34yURSHw5ErTYbFjqTG");
const VUSDT = Base58.decode("12VoHz41a4HtfiyhTWbg9RXqGMRbYk6pXh");
const NOPOOL = Base58.decode("1NsQbH5AhQXgtSNg1ejpFqTi2hmCWz1eQS");
const EMPTY = new Uint8Array(0);
const E8: u64 = 100000000;
const T0: u64 = 1700000000000;
let G_AMT: u64 = 0; // closures in AssemblyScript can't capture locals

function sign(a: Uint8Array): void { MockVM.setAuthorities([new MockVM.MockAuthority(authority.authorization_type.contract_call, a, true)]); }
function okCalls(n: i32): void {
  const list: system_calls.exit_arguments[] = [];
  for (let i = 0; i < n; i++) list.push(new system_calls.exit_arguments(0, new chain.result(new Uint8Array(0))));
  MockVM.setCallContractResults(list);
  MockVM.clearCallContractArguments();
}
function setup(): void {
  MockVM.reset();
  MockVM.setContractId(CONTRACT_ID);
  MockVM.setHeadInfo(new chain.head_info(null, T0, 1));
  MockVM.setCaller(new chain.caller_data(EMPTY, chain.privilege.user_mode));
  sign(CONTRACT_ID);
  new Pool().initialize(new pool.initialize_arguments(OWNER));
  sign(OWNER);
  new Pool().create_pool(new pool.create_pool_arguments(VETH, VUSDT, 100));
  sign(LP); okCalls(2);
  new Pool().add_liquidity(new pool.add_liquidity_arguments(LP, VETH, VUSDT, 10 * E8, 30000 * E8, 0));
  MockVM.commitTransaction();
}
function info(): pool.pool_object { return new Pool().get_pool(new pool.pair_arguments(VETH, VUSDT)); }
function lockNow(): u64 { return new Pool().lock.get()!.value; }
function handOver(): void {
  sign(OWNER);
  new Pool().propose_owner(new pool.propose_owner_arguments(NEW_OWNER));
  sign(NEW_OWNER);
  MockVM.clearEvents();
  new Pool().accept_owner();
}
function countEvents(name: string): i32 {
  const ev = MockVM.getEvents();
  let n = 0;
  for (let i = 0; i < ev.length; i++) if (ev[i].name == name) n++;
  return n;
}

describe("afp-pool mutation follow-up", () => {
  it("a deposit exactly at an uneven pool ratio keeps amount a (M0021)", () => {
    setup();
    sign(OWNER);
    new Pool().create_pool(new pool.create_pool_arguments(VUSDT, NOPOOL, 100));
    const ta = new Pool().get_pool(new pool.pair_arguments(VUSDT, NOPOOL)).token_a!;
    const tb = Arrays.equal(ta, VUSDT) ? NOPOOL : VUSDT;
    sign(LP); okCalls(2);
    new Pool().add_liquidity(new pool.add_liquidity_arguments(LP, ta, tb, 3 * E8, 10 * E8, 0));
    MockVM.commitTransaction();
    sign(LP); okCalls(2);
    const r = new Pool().add_liquidity(new pool.add_liquidity_arguments(LP, ta, tb, 1, 3, 0));
    MockVM.commitTransaction();
    const p = new Pool().get_pool(new pool.pair_arguments(ta, tb));
    expect(p.reserve_a).toBe(3 * E8 + 1, "token a deposit changed");
    expect(p.reserve_b).toBe(10 * E8 + 3, "token b deposit changed");
    expect(r.shares > 0).toBe(true, "no shares minted");
  });
});
