// Audit regression test for AB-006 (adapted from the audit's rt-thief first-deposit front-run spec).
import { Pool } from "../Pool";
import { pool } from "../proto/pool";
import { Base58, MockVM, authority, chain, system_calls } from "@koinos/sdk-as";

const CONTRACT_ID = Base58.decode("1DQzuCcTKacbs9GGScRTU1Hc8BsyARTPqe");
const OWNER = Base58.decode("1DAHmrQJMAbn4FmMMrew78wPUizjVdbBrd");
const USER = Base58.decode("1FkSxrCK6D3ELi2taw8QLgxPMBUnnoxfgy");
const ATTACKER = Base58.decode("19dG7aZ6oTVCmTPrLWAd3tbKeyG4jk1bAC");
const VETH = Base58.decode("1Tf1QKv3gVYLjq34yURSHw5ErTYbFjqTG");
const VUSDT = Base58.decode("12VoHz41a4HtfiyhTWbg9RXqGMRbYk6pXh");

const E8: u64 = 100000000;

let P: Pool | null = null;
let TA: Uint8Array = new Uint8Array(0);
let TB: Uint8Array = new Uint8Array(0);

function okCalls(n: i32): void {
  const r = new system_calls.exit_arguments(0, new chain.result(new Uint8Array(0)));
  const list: system_calls.exit_arguments[] = [];
  for (let i = 0; i < n; i++) list.push(r);
  MockVM.setCallContractResults(list);
}
function authorizeOne(account: Uint8Array): void {
  const auths: MockVM.MockAuthority[] = [];
  auths.push(new MockVM.MockAuthority(authority.authorization_type.contract_call, account, true));
  MockVM.setAuthorities(auths);
}
function setupAndFrontRun(): void {
  P = new Pool();
  authorizeOne(CONTRACT_ID);
  P!.initialize(new pool.initialize_arguments(OWNER));
  authorizeOne(OWNER);
  P!.create_pool(new pool.create_pool_arguments(VETH, VUSDT, 100));
  const info = P!.get_pool(new pool.pair_arguments(VETH, VUSDT));
  TA = info.token_a!;
  TB = info.token_b!;
  // attacker's dust first deposit at an absurd ratio: sqrt(1e6 * 2) = 1414 -> 414 shares, 1000 locked
  authorizeOne(ATTACKER);
  okCalls(2);
  P!.add_liquidity(new pool.add_liquidity_arguments(ATTACKER, TA, TB, 1000000, 2, 0));
}

describe("AB-006 first deposit", () => {
  beforeEach(() => {
    MockVM.reset();
    MockVM.setContractId(CONTRACT_ID);
    MockVM.setHeadInfo(new chain.head_info(null, 1700000000000, 1)); // v2: the price oracle reads the block time
    MockVM.setCaller(new chain.caller_data(new Uint8Array(0), chain.privilege.user_mode));
  });

  it("the exact first-deposit minimum the site sends (sqrt(a*b) - 1000) refuses a front-run deposit", () => {
    setupAndFrontRun();
    authorizeOne(USER);
    okCalls(2);
    // floor(sqrt(1e8 * 3000e8)) - 1000 = 5477224575
    expect(() => {
      P!.add_liquidity(new pool.add_liquidity_arguments(USER, TA, TB, 1 * E8, 3000 * E8, 5477224575));
    }).toThrow("a front-run first deposit must be refused");
  });

  it("the same exact minimum works on a genuinely empty pool", () => {
    P = new Pool();
    authorizeOne(CONTRACT_ID);
    P!.initialize(new pool.initialize_arguments(OWNER));
    authorizeOne(OWNER);
    P!.create_pool(new pool.create_pool_arguments(VETH, VUSDT, 100));
    const info = P!.get_pool(new pool.pair_arguments(VETH, VUSDT));
    authorizeOne(USER);
    okCalls(2);
    const r = P!.add_liquidity(new pool.add_liquidity_arguments(USER, info.token_a!, info.token_b!, 1 * E8, 3000 * E8, 5477224575));
    expect(r.shares).toBe(5477224575);
  });
});
