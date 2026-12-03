// Red-team IMPERSONATOR: remove someone else's liquidity.
// Attack: OTHER calls remove_liquidity(from = OWNER, shares = all of OWNER's shares).
// Safe behaviour: reverts on _requireAuthority(args.from) (Pool.ts:326); OWNER's shares are untouched.
// (Even if it passed, proceeds go to args.from, Pool.ts:347-348, so this is griefing at most.)
// Place at: contracts/pool/assembly/__tests__/audit-bot/Pool.rt-imp-removefrom.spec.ts
import { Base58, MockVM, authority, chain, system_calls } from "@koinos/sdk-as";
import { Pool } from "../Pool";
import { pool } from "../proto/pool";

const CONTRACT_ID = Base58.decode("1DQzuCcTKacbs9GGScRTU1Hc8BsyARTPqe");
const OWNER = Base58.decode("1DAHmrQJMAbn4FmMMrew78wPUizjVdbBrd");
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

// AB-036: unparked. mock-vm rolls a refused call back to the last commit, so each one commits its setup first;
// the v2 oracle also needs a block time (setHeadInfo).
describe("rt-imp remove liquidity of someone else", () => {
  beforeEach(() => {
    MockVM.reset();
    MockVM.setContractId(CONTRACT_ID);
    MockVM.setHeadInfo(new chain.head_info(null, 1700000000000, 1)); // v2: the price oracle reads the block time
    MockVM.setCaller(new chain.caller_data(new Uint8Array(0), chain.privilege.user_mode));
  });

  it("rt-imp-removefrom: OTHER cannot remove_liquidity with from=OWNER", () => {
    const p = new Pool();
    authorize([CONTRACT_ID]);
    p.initialize(new pool.initialize_arguments(OWNER));
    authorize([OWNER]);
    p.create_pool(new pool.create_pool_arguments(VETH, VUSDT, 100));
    authorize([OWNER]);
    okCalls(2);
    const minted = p.add_liquidity(new pool.add_liquidity_arguments(OWNER, VETH, VUSDT, 100 * E8, 300000 * E8, 0)).shares;


    MockVM.commitTransaction(); // AB-036: save setup so the refused call below rolls back only itself


    expect(() => {
      const p2 = new Pool();
      authorize([OTHER]);
      okCalls(2);
      p2.remove_liquidity(new pool.remove_liquidity_arguments(OWNER, VETH, VUSDT, 1000, 0, 0));
    }).toThrow("remove_liquidity with from=OWNER signed only by OTHER must revert");

    expect(p.get_shares(new pool.shares_arguments(VETH, VUSDT, OWNER)).value).toBe(minted, "OWNER keeps all shares");
  });
});
