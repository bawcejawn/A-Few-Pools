// Audit Bot red-team (SABOTEUR), A-Few-Pools commit 89c4f2255829bcb9b173b3536152fc255d1a5689 (fix-check).
// Place at: contracts/pool/assembly/__tests__/audit-bot/Pool.rt-sab-onesidefreeze.spec.ts
//
// Attack (a third-party token freezes BOTH sides of every pool it is in): remove_liquidity pays token_a, then token_b,
// and any failed transfer reverts the whole withdrawal (Pool.ts:615-616, 271-279). The pool's tokens are bridged/
// third-party contracts (vETH, vUSDT, vUSDC) whose admins can pause, blacklist the pool address, or upgrade them. When
// one of them refuses transfers OUT of the pool, LPs of KOIN/vETH can no longer take out their KOIN either, and
// claim_owner_fees is frozen the same way (Pool.ts:379-380). There is no single-sided or "skip the broken token" exit,
// so the code's promise "remove_liquidity always works" (Pool.ts:27, 590) holds only while every token cooperates.
// Severity: design (Low/Medium): needs a token admin (or a token upgrade), not a random user.
//
// Asserts the SAFE behaviour (fails today): when token_a's transfer out fails, the LP can still receive token_b.
// mock-vm note: only whether the call throws is checked; nothing depends on mock-vm keeping or rolling back writes.
import { Base58, MockVM, authority, chain, system_calls } from "@koinos/sdk-as";
import { Pool } from "../Pool";
import { pool } from "../proto/pool";

// addresses copied unchanged from the repo's pool-v2-oracle-exactout.spec.ts
const CONTRACT_ID = Base58.decode("1KfQ4ACh1xX2b6nRgW6rKabDakC8S1MohD");
const OWNER = Base58.decode("1DAHmrQJMAbn4FmMMrew78wPUizjVdbBrd");
const USER = Base58.decode("1FkSxrCK6D3ELi2taw8QLgxPMBUnnoxfgy");
const KOIN = Base58.decode("19GYjDBVXU7keLbYvMLazsGQn3GTWHjHkK");
const VETH = Base58.decode("1Tf1QKv3gVYLjq34yURSHw5ErTYbFjqTG");
const E8: u64 = 100000000;
const T0: u64 = 1700000000000;
let P: Pool | null = null; // closures in AssemblyScript can't capture locals
let SH: u64 = 0;

function okCalls(n: i32): void {
  const list: system_calls.exit_arguments[] = [];
  for (let i = 0; i < n; i++) list.push(new system_calls.exit_arguments(0, new chain.result(new Uint8Array(0))));
  MockVM.setCallContractResults(list);
}
// first transfer refused by the token (code 1), second fine
function firstFails(): void {
  const list: system_calls.exit_arguments[] = [];
  list.push(new system_calls.exit_arguments(1, new chain.result(new Uint8Array(0))));
  list.push(new system_calls.exit_arguments(0, new chain.result(new Uint8Array(0))));
  MockVM.setCallContractResults(list);
}
function auth(account: Uint8Array): void {
  const a: MockVM.MockAuthority[] = [];
  a.push(new MockVM.MockAuthority(authority.authorization_type.contract_call, account, true));
  MockVM.setAuthorities(a);
}
function at(ms: u64): void { MockVM.setHeadInfo(new chain.head_info(null, ms, 1)); }

describe("rt-sab-onesidefreeze: one token refusing transfers", () => {
  beforeEach(() => {
    MockVM.reset();
    MockVM.setContractId(CONTRACT_ID);
    MockVM.setCaller(new chain.caller_data(new Uint8Array(0), chain.privilege.user_mode));
    at(T0);
  });

  it("rt-sab-onesidefreeze: an LP still gets the other token when one pool token refuses to pay out", () => {
    const p = new Pool(); P = p;
    auth(CONTRACT_ID);
    p.initialize(new pool.initialize_arguments(OWNER));
    auth(OWNER);
    p.create_pool(new pool.create_pool_arguments(KOIN, VETH, 30));
    auth(USER); okCalls(2);
    p.add_liquidity(new pool.add_liquidity_arguments(USER, KOIN, VETH, 30000 * E8, 1 * E8, 0));
    SH = p.get_shares(new pool.shares_arguments(KOIN, VETH, USER)).value;
    at(T0 + 1000); auth(USER); firstFails();
    expect(() => {
      P!.remove_liquidity(new pool.remove_liquidity_arguments(USER, KOIN, VETH, SH, 0, 0));
    }).not.toThrow("RT-SAB-onesidefreeze: one token refusing its transfer blocks the LP's withdrawal of the OTHER token too (no single-sided exit)");
  });
});
