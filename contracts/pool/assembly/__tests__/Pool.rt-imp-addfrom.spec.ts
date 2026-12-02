// Red-team IMPERSONATOR: add liquidity with someone else's tokens.
// Attack: OTHER calls add_liquidity(from = USER, shares_to = OTHER): the pool would pull USER's approved tokens
// and credit the shares to OTHER, who then removes them.
// Safe behaviour: reverts on _requireAuthority(args.from) (Pool.ts:268); OTHER holds no shares.
// Place at: contracts/pool/assembly/__tests__/audit-bot/Pool.rt-imp-addfrom.spec.ts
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

describe("rt-imp add liquidity from someone else", () => {
  beforeEach(() => {
    MockVM.reset();
    MockVM.setContractId(CONTRACT_ID);
    MockVM.setHeadInfo(new chain.head_info(null, 1700000000000, 1)); // v2: the price oracle reads the block time
    MockVM.setCaller(new chain.caller_data(new Uint8Array(0), chain.privilege.user_mode));
  });

  it("rt-imp-addfrom: OTHER cannot add_liquidity from=USER with shares_to=OTHER", () => {
    const p = new Pool();
    authorize([CONTRACT_ID]);
    p.initialize(new pool.initialize_arguments(OWNER));
    authorize([OWNER]);
    p.create_pool(new pool.create_pool_arguments(VETH, VUSDT, 100));
    authorize([OWNER]);
    okCalls(2);
    p.add_liquidity(new pool.add_liquidity_arguments(OWNER, VETH, VUSDT, 100 * E8, 300000 * E8, 0));

    expect(() => {
      const p2 = new Pool();
      authorize([OTHER]);
      okCalls(2);
      p2.add_liquidity(new pool.add_liquidity_arguments(USER, VETH, VUSDT, 10 * E8, 30000 * E8, 0, OTHER));
    }).toThrow("add_liquidity with from=USER signed only by OTHER must revert");

    expect(p.get_shares(new pool.shares_arguments(VETH, VUSDT, OTHER)).value).toBe(0, "OTHER got no shares from USER's tokens");
  });
});
