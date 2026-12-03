// Red-team IMPERSONATOR: swap as someone else.
// Attack: OTHER signs a transaction calling swap(from = USER, receiver = OTHER), hoping the pool pulls USER's
// tokens (USER approved the pool earlier) and pays the output to OTHER.
// Safe behaviour: swap reverts on _requireAuthority(args.from) (Pool.ts:392) and the pool state is unchanged.
// Place at: contracts/pool/assembly/__tests__/audit-bot/Pool.rt-imp-swapfrom.spec.ts
import { Base58, MockVM, authority, chain, system_calls } from "@koinos/sdk-as";
import { Pool } from "../Pool";
import { pool } from "../proto/pool";

const CONTRACT_ID = Base58.decode("1DQzuCcTKacbs9GGScRTU1Hc8BsyARTPqe");
const OWNER = Base58.decode("1DAHmrQJMAbn4FmMMrew78wPUizjVdbBrd");
const USER = Base58.decode("1FkSxrCK6D3ELi2taw8QLgxPMBUnnoxfgy");
const OTHER = Base58.decode("19dG7aZ6oTVCmTPrLWAd3tbKeyG4jk1bAC");
const VETH = Base58.decode("1Tf1QKv3gVYLjq34yURSHw5ErTYbFjqTG");
const VUSDT = Base58.decode("12VoHz41a4HtfiyhTWbg9RXqGMRbYk6pXh");
const E8: u64 = 100000000;

function okCalls(n: i32): void {
  const r = new system_calls.exit_arguments(0, new chain.result(new Uint8Array(0)));
  const list: system_calls.exit_arguments[] = [];
  for (let i = 0; i < n; i++) list.push(r);
  MockVM.setCallContractResults(list);
}
function authorize(accounts: Uint8Array[]): void {
  const auths: MockVM.MockAuthority[] = [];
  for (let i = 0; i < accounts.length; i++) auths.push(new MockVM.MockAuthority(authority.authorization_type.contract_call, accounts[i], true));
  MockVM.setAuthorities(auths);
}

describe("rt-imp swap from someone else", () => {
  beforeEach(() => {
    MockVM.reset();
    MockVM.setContractId(CONTRACT_ID);
    MockVM.setHeadInfo(new chain.head_info(null, 1700000000000, 1)); // v2: the price oracle reads the block time
    MockVM.setCaller(new chain.caller_data(new Uint8Array(0), chain.privilege.user_mode));
  });

  it("rt-imp-swapfrom: OTHER cannot swap with from=USER and receiver=OTHER", () => {
    const p = new Pool();
    authorize([CONTRACT_ID]);
    p.initialize(new pool.initialize_arguments(OWNER));
    authorize([OWNER]);
    p.create_pool(new pool.create_pool_arguments(VETH, VUSDT, 100));
    authorize([OWNER]);
    okCalls(2);
    p.add_liquidity(new pool.add_liquidity_arguments(OWNER, VETH, VUSDT, 100 * E8, 300000 * E8, 0));
    const before = p.get_pool(new pool.pair_arguments(VETH, VUSDT));


    MockVM.commitTransaction(); // AB-036: save setup so the refused call below rolls back only itself


    expect(() => {
      const p2 = new Pool();
      authorize([OTHER]);
      okCalls(2);
      p2.swap(new pool.swap_arguments(USER, VUSDT, VETH, 3000 * E8, 0, OTHER));
    }).toThrow("swap with from=USER signed only by OTHER must revert");

    const after = p.get_pool(new pool.pair_arguments(VETH, VUSDT));
    expect(after.reserve_a).toBe(before.reserve_a, "reserve_a unchanged after the refused impersonated swap");
    expect(after.reserve_b).toBe(before.reserve_b, "reserve_b unchanged after the refused impersonated swap");
  });
});
