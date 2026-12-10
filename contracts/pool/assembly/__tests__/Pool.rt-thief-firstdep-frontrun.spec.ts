// RED-TEAM (THIEF): front-run / pre-seed the first deposit of a new pool at an absurd price.
//
// Attack in plain words:
//   The owner creates a new pool (create_pool), which is empty. Before the first real deposit lands, the
//   attacker makes a dust first deposit at a silly ratio (1,000,000 units of token A for 2 units of token B,
//   just above the 1000-share lock). The victim's add_liquidity was built by the website as a FIRST deposit,
//   and the website sends min_shares = 1 for a first deposit (js/pools.js:289). The contract then takes the
//   victim's deposit at the attacker's ratio (Pool.ts:285-293): all of the victim's token A, and only 200 units
//   of token B. The victim's A is now priced as almost worthless; the attacker swaps a few units of B into the
//   pool and takes most of the victim's A. min_shares = 1 does not protect anything.
//
// SAFE behaviour asserted here:
//   it 1: the site-style call (min_shares = 1) must NOT go through at a ratio wildly different from what the
//         victim offered (fails today = attack works; would pass with e.g. amount_a_min/amount_b_min checks).
//   it 2: control: with min_shares = (sqrt(a*b) - 1000) - 1% (what the site should send) the same front-run
//         is refused (expected to pass today; shows the site-side fix works).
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

describe("rt-thief first deposit front-run", () => {
  beforeEach(() => {
    MockVM.reset();
    MockVM.setContractId(CONTRACT_ID);
    MockVM.setCaller(new chain.caller_data(new Uint8Array(0), chain.privilege.user_mode));
    MockVM.setHeadInfo(new chain.head_info(null, 1700000000000, 1)); // repo setup: pool v2+ price oracle reads the block time
  });

  it("site-style first deposit is not filled at the front-runner's ratio", () => {
    setupAndFrontRun();
    authorizeOne(USER);
    okCalls(2);
    // victim meant: 1 token A + 3000 token B (market price), as a first deposit.
    // Setup changed on purpose (repo adoption): the site no longer sends min_shares = 1 for a first deposit; it sends
    // the exact first-deposit shares, isqrt(a * b) - 1000 (js/pools.js planAdd: `first ? minted`), so this is the call
    // the site builds today: floor(sqrt(1e8 * 3000e8)) - 1000 = 5477224575.
    expect(() => {
      P!.add_liquidity(new pool.add_liquidity_arguments(USER, TA, TB, 1 * E8, 3000 * E8, 5477224575));
    }).toThrow("ATTACK WORKS: first-deposit front-run; victim's whole token A was taken at the attacker's 1e6:2 ratio despite the site's first-deposit min_shares");
  });

  it("control: a proper first-deposit min_shares refuses the front-run deposit", () => {
    setupAndFrontRun();
    authorizeOne(USER);
    okCalls(2);
    // (floor(sqrt(1e8 * 3000e8)) - 1000) * 99 / 100 = 5422452329
    expect(() => {
      P!.add_liquidity(new pool.add_liquidity_arguments(USER, TA, TB, 1 * E8, 3000 * E8, 5422452329));
    }).toThrow("first-deposit front-run must be refused when min_shares reflects a first deposit");
  });
});
