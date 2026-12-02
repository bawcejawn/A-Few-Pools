// Audit Bot test (A-Few-Pools, commit c8f4ead): kills surviving mutant M0022 (Pool.ts:338 `||` -> `&&`).
// remove_liquidity must revert when EITHER side is below its minimum, not only when both are.
// Passes on the real code; fails on the mutant.
import { Base58, MockVM, authority, chain, system_calls } from "@koinos/sdk-as";
import { Pool } from "../Pool";
import { pool } from "../proto/pool";

memory.grow(512); // mock-vm reads stale memory otherwise (the repo's as-pect config grows it too)

const CONTRACT_ID = Base58.decode("1DQzuCcTKacbs9GGScRTU1Hc8BsyARTPqe");
const OWNER = Base58.decode("1DAHmrQJMAbn4FmMMrew78wPUizjVdbBrd");
const VETH = Base58.decode("1Tf1QKv3gVYLjq34yURSHw5ErTYbFjqTG");
const VUSDT = Base58.decode("12VoHz41a4HtfiyhTWbg9RXqGMRbYk6pXh");
const E8: u64 = 100000000;

let aShares: u64 = 0;
let aMinVeth: u64 = 0;
let aMinUsdt: u64 = 0;

function okCalls(n: i32): void {
  const r = new system_calls.exit_arguments(0, new chain.result(new Uint8Array(0)));
  const list: system_calls.exit_arguments[] = [];
  for (let i = 0; i < n; i++) list.push(r);
  MockVM.setCallContractResults(list);
}
function sign(acct: Uint8Array): void {
  MockVM.setAuthorities([new MockVM.MockAuthority(authority.authorization_type.contract_call, acct, true)]);
}

describe("AUDIT remove_liquidity minimums apply to each side", () => {
  it("a withdrawal below the vUSDT minimum reverts even when the vETH minimum is met", () => {
    MockVM.reset();
    MockVM.setContractId(CONTRACT_ID);
    MockVM.setHeadInfo(new chain.head_info(null, 1700000000000, 1)); // v2: the price oracle reads the block time
    MockVM.setCaller(new chain.caller_data(new Uint8Array(0), chain.privilege.user_mode));
    const p = new Pool();
    sign(CONTRACT_ID);
    p.initialize(new pool.initialize_arguments(OWNER));
    sign(OWNER);
    p.create_pool(new pool.create_pool_arguments(VETH, VUSDT, 100));
    sign(OWNER);
    okCalls(2);
    const minted = p.add_liquidity(new pool.add_liquidity_arguments(OWNER, VETH, VUSDT, 100 * E8, 300000 * E8, 0)).shares;
    MockVM.commitTransaction();
    aShares = minted / 2;
    // half the shares pay about 50 vETH and 150000 vUSDT: ask for 1 vETH (met) and far more vUSDT than exists
    aMinVeth = 1 * E8;
    aMinUsdt = 1000000 * E8;
    sign(OWNER);
    okCalls(2);
    expect(() => {
      new Pool().remove_liquidity(new pool.remove_liquidity_arguments(OWNER, VETH, VUSDT, aShares, aMinVeth, aMinUsdt));
    }).toThrow("one side below its minimum must still revert the withdrawal");
  });
});
