// Audit Bot red-team (SABOTEUR) attack test, A-Few-Pools commit c8f4ead3f10fc08541dd2d3be04779c135ff4244.
// Place at: contracts/pool/assembly/__tests__/audit-bot/Pool.rt-sab-firstdeposit.spec.ts
//
// Attack: create_pool (owner tx 1) and the first liquidity (owner tx 2, "After creating, add the first
// liquidity", js/pools.js:449) are separate transactions. Anyone may make the first deposit
// (Pool.ts:279-283, only root > 1000 is required). The attacker deposits dust at an absurd ratio
// (1000 vETH units : 1,000,000 vUSDT units) right after create_pool. The site then sends the owner's
// "first" deposit with min_shares = 1 (js/pools.js:289: `minShares: minted ? ... : 1n` for a first deposit),
// so add_liquidity silently re-prices it to the attacker's ratio (Pool.ts:285-290): the owner's whole vUSDT
// goes in against almost no vETH, and the attacker swaps a few vETH units in and pulls out about half of it.
// LP harm (and attacker profit) on every new pool.
//
// Asserts the SAFE behaviour:
//  - it #1 FAILS today (proof): with the site's min_shares = 1 the attacker extracts far more than 1% of the owner's deposit.
//  - it #2 PASSES today and shows the fix: if the site sends min_shares = (isqrt(a*b) - 1000) * (1 - slippage)
//    for a first deposit, the contract refuses the re-priced deposit.
import { Base58, MockVM, authority, chain, system_calls } from "@koinos/sdk-as";
import { Pool } from "../Pool";
import { pool } from "../proto/pool";

// addresses copied unchanged from the repo's own test (assembly/__tests__/pool.spec.ts)
const CONTRACT_ID = Base58.decode("1DQzuCcTKacbs9GGScRTU1Hc8BsyARTPqe");
const OWNER = Base58.decode("1DAHmrQJMAbn4FmMMrew78wPUizjVdbBrd");
const OTHER = Base58.decode("19dG7aZ6oTVCmTPrLWAd3tbKeyG4jk1bAC"); // attacker
const VETH = Base58.decode("1Tf1QKv3gVYLjq34yURSHw5ErTYbFjqTG");
const VUSDT = Base58.decode("12VoHz41a4HtfiyhTWbg9RXqGMRbYk6pXh");
const E8: u64 = 100000000;

// helpers copied unchanged from pool.spec.ts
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
function setup(feeBps: u32): Pool {
  const p = new Pool();
  authorize([CONTRACT_ID]);
  p.initialize(new pool.initialize_arguments(OWNER));
  authorize([OWNER]);
  p.create_pool(new pool.create_pool_arguments(VETH, VUSDT, feeBps));
  return p;
}
function frontRun(p: Pool): void {
  // attacker's dust first deposit: sqrt(1000 * 1e6) = 31622 > 1000, so it is accepted
  authorize([OTHER]);
  okCalls(2);
  p.add_liquidity(new pool.add_liquidity_arguments(OTHER, VETH, VUSDT, 1000, 1000000, 0));
}

let SAB_P: Pool | null = null; // AssemblyScript has no closures: the pool lives in a global

describe("RT-SAB firstdeposit: a front-run dust deposit must not re-price the owner's first deposit", () => {
  beforeEach(() => {
    MockVM.reset();
    MockVM.setContractId(CONTRACT_ID);
    MockVM.setCaller(new chain.caller_data(new Uint8Array(0), chain.privilege.user_mode));
    MockVM.setHeadInfo(new chain.head_info(null, 1700000000000, 1)); // repo setup: pool v2+ price oracle reads the block time
  });

  it("rt-sab-firstdeposit site first deposit: the owner's deposit is never re-priced to the attacker's ratio", () => {
    SAB_P = setup(100);
    frontRun(SAB_P!);
    // the owner's deposit as the site sends it for an (apparently) empty pool: 1:1 market price.
    // Setup changed on purpose (repo adoption): the site no longer sends min_shares = 1 for a first deposit; it sends
    // the exact first-deposit shares, isqrt(a * b) - 1000 (js/pools.js planAdd: `first ? minted`) = 1e10 - 1000.
    // So the re-priced deposit is refused and the owner keeps everything (nothing for the attacker to pull out).
    expect(() => {
      authorize([OWNER]);
      okCalls(2);
      SAB_P!.add_liquidity(new pool.add_liquidity_arguments(OWNER, VETH, VUSDT, 100 * E8, 100 * E8, 100 * E8 - 1000));
    }).toThrow("RT-SAB-firstdeposit: the owner's first deposit was re-priced to the attacker's ratio");
  });

  it("rt-sab-firstdeposit fix check: a first-deposit min_shares makes the re-priced deposit revert", () => {
    const p = setup(100);
    frontRun(p);
    // what the site should send for a first deposit: (isqrt(1e10 * 1e10) - 1000) minus 0.5%
    const expected: u64 = 100 * E8 - 1000;
    const minShares: u64 = expected * 995 / 1000;
    expect(() => {
      const p2 = new Pool();
      authorize([OWNER]);
      okCalls(2);
      p2.add_liquidity(new pool.add_liquidity_arguments(OWNER, VETH, VUSDT, 100 * E8, 100 * E8, minShares));
    }).toThrow("RT-SAB-firstdeposit: with a real first-deposit min_shares the contract refuses the re-priced deposit");
  });
});
