// Independent reviewer check for the AB-008 "fixed" claim (A-Few-Pools 89c4f22).
// Place at: contracts/pool/assembly/__tests__/audit-bot/Pool.verify-ab008-failafterlock.spec.ts
// Run (from contracts/pool, the same way the other audit-bot Pool.*.spec.ts files are run), e.g.:
//   npx asp --file=audit-bot/Pool.verify-ab008-failafterlock.spec.ts
//
// AB-008's premise: a refused call's writes might survive when a calling contract catches the failure, so a call that
// stores lock=1 in _enter() and then fails leaves every pool bricked ("reentrancy"). The fix only moved argument
// validation (null / 25-byte) before _enter(). But plain System.fail() paths still run AFTER _enter() with
// attacker-chosen arguments and no funds:
//   swap amount_in == 0          Pool.ts:705-706
//   remove_liquidity shares == 0 Pool.ts:594-599 (from = attacker, who authorizes himself; no shares needed)
//   swap_exact_out amount_out==0 Pool.ts:724-725
// So under the same premise the attack still works. The test asserts the SAFE behaviour (lock 0 after the refusal):
//  - lock stays 0  -> this mock rolls back refused calls; the question can only be settled on a local chain;
//  - lock is 1     -> under the premise AB-008 was written against, the fix is incomplete.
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
function setupSeeded(): void {
  const p = new Pool();
  authorize([CONTRACT_ID]);
  p.initialize(new pool.initialize_arguments(OWNER));
  authorize([OWNER]);
  p.create_pool(new pool.create_pool_arguments(VETH, VUSDT, 100));
  okCalls(2);
  p.add_liquidity(new pool.add_liquidity_arguments(OWNER, VETH, VUSDT, 100 * E8, 300000 * E8, 0));
  MockVM.commitTransaction();
}

describe("verify AB-008: System.fail after _enter()", () => {
  beforeEach(() => {
    MockVM.reset();
    MockVM.setContractId(CONTRACT_ID);
    MockVM.setHeadInfo(new chain.head_info(null, 1700000000000, 1));
    MockVM.setCaller(new chain.caller_data(new Uint8Array(0), chain.privilege.user_mode));
  });

  it("swap with amount_in 0 (fails after _enter) leaves the lock at 0", () => {
    setupSeeded();
    expect(new Pool().lock.get()!.value).toBe(0, "precondition");
    expect(() => {
      const p2 = new Pool();
      authorize([OTHER]);
      okCalls(2);
      p2.swap(new pool.swap_arguments(OTHER, VETH, VUSDT, 0, 0, new Uint8Array(0)));
    }).toThrow("swap with amount_in 0 must be refused");
    expect(new Pool().lock.get()!.value).toBe(0, "VERIFY-AB008: amount_in=0 swap left the reentrancy lock set (fix incomplete under AB-008's premise)");
  });

  it("remove_liquidity with shares 0 by a stranger leaves the lock at 0", () => {
    setupSeeded();
    expect(() => {
      const p2 = new Pool();
      authorize([OTHER]);
      okCalls(2);
      p2.remove_liquidity(new pool.remove_liquidity_arguments(OTHER, VETH, VUSDT, 0, 0, 0));
    }).toThrow("remove_liquidity with 0 shares must be refused");
    expect(new Pool().lock.get()!.value).toBe(0, "VERIFY-AB008: shares=0 remove left the reentrancy lock set (fix incomplete under AB-008's premise)");
  });
});
