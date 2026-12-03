// Red-team IMPERSONATOR: the contract's own key (pool-contract.key) acting as owner after initialize.
// Attack: a holder of the contract key (or anything that can satisfy checkAuthority(contractId)) tries to
// re-run initialize(OTHER) to take ownership, or to call owner-only create_pool directly.
// Safe behaviour: initialize reverts "already initialized" (Pool.ts:174); create_pool reverts because only the
// stored owner's authority counts (Pool.ts:130-133). Note: the same key can still re-upload the code
// (deploy flags false) - that path is out of reach of this unit test.
// Place at: contracts/pool/assembly/__tests__/audit-bot/Pool.rt-imp-contractkey.spec.ts
import { Base58, MockVM, authority, chain } from "@koinos/sdk-as";
import { Pool } from "../Pool";
import { pool } from "../proto/pool";

const CONTRACT_ID = Base58.decode("1DQzuCcTKacbs9GGScRTU1Hc8BsyARTPqe");
const OWNER = Base58.decode("1DAHmrQJMAbn4FmMMrew78wPUizjVdbBrd");
const OTHER = Base58.decode("19dG7aZ6oTVCmTPrLWAd3tbKeyG4jk1bAC");
const VETH = Base58.decode("1Tf1QKv3gVYLjq34yURSHw5ErTYbFjqTG");
const VUSDT = Base58.decode("12VoHz41a4HtfiyhTWbg9RXqGMRbYk6pXh");

function authorize(accounts: Uint8Array[]): void {
  const auths: MockVM.MockAuthority[] = [];
  for (let i = 0; i < accounts.length; i++) auths.push(new MockVM.MockAuthority(authority.authorization_type.contract_call, accounts[i], true));
  MockVM.setAuthorities(auths);
}

describe("rt-imp contract key acting as owner", () => {
  beforeEach(() => {
    MockVM.reset();
    MockVM.setContractId(CONTRACT_ID);
    MockVM.setHeadInfo(new chain.head_info(null, 1700000000000, 1)); // v2: the price oracle reads the block time
    MockVM.setCaller(new chain.caller_data(new Uint8Array(0), chain.privilege.user_mode));
  });

  it("rt-imp-contractkey: contract authority cannot re-initialize or create pools", () => {
    const p = new Pool();
    authorize([CONTRACT_ID]);
    p.initialize(new pool.initialize_arguments(OWNER));


    MockVM.commitTransaction(); // AB-036: save setup so the refused call below rolls back only itself


    expect(() => {
      const p2 = new Pool();
      authorize([CONTRACT_ID, OTHER]);
      p2.initialize(new pool.initialize_arguments(OTHER));
    }).toThrow("second initialize must revert even with the contract's authority");


    MockVM.commitTransaction(); // AB-036: save setup so the refused call below rolls back only itself


    expect(() => {
      const p3 = new Pool();
      authorize([CONTRACT_ID]);
      p3.create_pool(new pool.create_pool_arguments(VETH, VUSDT, 100));
    }).toThrow("create_pool with only the contract's authority must revert");

    expect(Base58.encode(p.get_owner().value!)).toBe(Base58.encode(OWNER), "owner unchanged");
    expect(p.get_pool(new pool.pair_arguments(VETH, VUSDT)).exists).toBe(false, "no pool was created");
  });
});
