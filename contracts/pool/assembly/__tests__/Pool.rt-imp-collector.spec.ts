// Red-team IMPERSONATOR: the fee collector (the bot's hot key) acting as the owner.
// Attack A: COLLECTOR calls set_fee_settings(collector = OTHER, fee_to = OTHER) to redirect future fees.
// Attack B: owner set a collector but left fee_to empty; COLLECTOR claims with to = COLLECTOR.
// Safe behaviour: A reverts (_requireOwner, Pool.ts:218); B reverts ("not authorized", Pool.ts:243);
// the owner fees and fee settings stay as they were.
// Place at: contracts/pool/assembly/__tests__/audit-bot/Pool.rt-imp-collector.spec.ts
import { Base58, MockVM, authority, chain, system_calls } from "@koinos/sdk-as";
import { Pool } from "../Pool";
import { pool } from "../proto/pool";
import { feesOn } from "./fee-helpers";

const CONTRACT_ID = Base58.decode("1DQzuCcTKacbs9GGScRTU1Hc8BsyARTPqe");
const OWNER = Base58.decode("1DAHmrQJMAbn4FmMMrew78wPUizjVdbBrd");
const USER = Base58.decode("1FkSxrCK6D3ELi2taw8QLgxPMBUnnoxfgy");
const OTHER = Base58.decode("19dG7aZ6oTVCmTPrLWAd3tbKeyG4jk1bAC");
const VETH = Base58.decode("1Tf1QKv3gVYLjq34yURSHw5ErTYbFjqTG");
const VUSDT = Base58.decode("12VoHz41a4HtfiyhTWbg9RXqGMRbYk6pXh");
const COLLECTOR = Base58.decode("1N8iYrYEJdCVK1rhbqv3qZUzHcpoeKmFnj");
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

describe("rt-imp collector acting as owner", () => {
  beforeEach(() => {
    MockVM.reset();
    MockVM.setContractId(CONTRACT_ID);
    MockVM.setHeadInfo(new chain.head_info(null, 1700000000000, 1)); // v2: the price oracle reads the block time
    MockVM.setCaller(new chain.caller_data(new Uint8Array(0), chain.privilege.user_mode));
  });

  it("rt-imp-collector-a: the collector cannot change fee settings", () => {
    const p = new Pool();
    authorize([CONTRACT_ID]);
    p.initialize(new pool.initialize_arguments(OWNER));
    authorize([OWNER]);
    feesOn(p, new pool.fee_settings(COLLECTOR, COLLECTOR));


    MockVM.commitTransaction(); // AB-036: save setup so the refused call below rolls back only itself


    expect(() => {
      const p2 = new Pool();
      authorize([COLLECTOR]);
      p2.set_fee_settings(new pool.fee_settings(OTHER, OTHER));
    }).toThrow("set_fee_settings signed by the collector must revert");

    const fs = p.get_fee_settings();
    expect(Base58.encode(fs.fee_to!)).toBe(Base58.encode(COLLECTOR), "fee_to unchanged");
    expect(Base58.encode(fs.collector!)).toBe(Base58.encode(COLLECTOR), "collector unchanged");
  });

  it("rt-imp-collector-b: collector without fee_to cannot claim to an address of its choice", () => {
    const p = new Pool();
    authorize([CONTRACT_ID]);
    p.initialize(new pool.initialize_arguments(OWNER));
    authorize([OWNER]);
    p.create_pool(new pool.create_pool_arguments(VETH, VUSDT, 300));
    authorize([OWNER]);
    okCalls(2);
    p.add_liquidity(new pool.add_liquidity_arguments(OWNER, VETH, VUSDT, 100 * E8, 300000 * E8, 0));
    authorize([USER]);
    okCalls(2);
    p.swap(new pool.swap_arguments(USER, VUSDT, VETH, 3000 * E8, 0, new Uint8Array(0)));
    const mid = p.get_pool(new pool.pair_arguments(VETH, VUSDT));

    // AB-033: a collector with an empty fee_to can no longer even be set up; the owner's call is refused.
    MockVM.commitTransaction(); // AB-036: save setup so the refused call below rolls back only itself
    expect(() => {
      const p1 = new Pool();
      authorize([OWNER]);
      p1.set_fee_settings(new pool.fee_settings(COLLECTOR, new Uint8Array(0)));
    }).toThrow("setting a collector without a fee_to must revert");


    MockVM.commitTransaction(); // AB-036: save setup so the refused call below rolls back only itself


    expect(() => {
      const p2 = new Pool();
      authorize([COLLECTOR]);
      okCalls(2);
      p2.claim_owner_fees(new pool.claim_arguments(VETH, VUSDT, COLLECTOR));
    }).toThrow("collector claim with an empty fee_to must revert");

    const after = p.get_pool(new pool.pair_arguments(VETH, VUSDT));
    expect(after.owner_fees_a + after.owner_fees_b).toBe(mid.owner_fees_a + mid.owner_fees_b, "owner fees untouched");
  });
});
