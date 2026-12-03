// Audit Bot red-team (SABOTEUR) attack test, A-Few-Pools commit c8f4ead3f10fc08541dd2d3be04779c135ff4244.
// Place at: contracts/pool/assembly/__tests__/audit-bot/Pool.rt-sab-traplock.spec.ts
//
// Attack: the global reentrancy lock (storage space 3, Pool.ts:117-124) is written by _enter() BEFORE the
// token fields are null-checked. swap() calls _enter() (Pool.ts:393) and only then dereferences
// args.token_in! / args.token_out! (Pool.ts:395). add_liquidity does the same (Pool.ts:269-270) and so does
// remove_liquidity (Pool.ts:327-328). A swap with token_in left out of the protobuf decodes to null and
// traps (release build uses "abort=" -> unreachable) after the lock was stored.
// If the chain lets a calling contract survive that trap (a failure code returned by System.call) and keeps
// the callee's writes, an attacker contract can call pool.swap(from = itself, token_in missing) once, ignore
// the error and finish its transaction: the lock stays 1 and EVERY entry point of EVERY pool
// (swap, add_liquidity, remove_liquidity, claim_owner_fees) fails with "reentrancy" until the code is re-uploaded.
// LPs are locked out of withdrawing.
//
// MockVM models exactly the "callee writes kept after a caught failure" case (no rollback), so here the test
// shows what the contract does in that model. Whether mainnet behaves this way must be checked on a local
// chain (playbook section 15) with an evil contract that calls swap with a missing token_in and ignores the code.
//
// Asserts the SAFE behaviour: FAILS while arguments are dereferenced after _enter(), PASSES once every
// argument is validated (non-null, 25 bytes) before the lock is taken.
import { Base58, MockVM, authority, chain, system_calls } from "@koinos/sdk-as";
import { Pool } from "../Pool";
import { pool } from "../proto/pool";

// addresses copied unchanged from the repo's own test (assembly/__tests__/pool.spec.ts)
const CONTRACT_ID = Base58.decode("1DQzuCcTKacbs9GGScRTU1Hc8BsyARTPqe");
const OWNER = Base58.decode("1DAHmrQJMAbn4FmMMrew78wPUizjVdbBrd");
const USER = Base58.decode("1FkSxrCK6D3ELi2taw8QLgxPMBUnnoxfgy");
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
function seed(p: Pool, a: u64, b: u64): pool.add_liquidity_result {
  authorize([OWNER]);
  okCalls(2);
  return p.add_liquidity(new pool.add_liquidity_arguments(OWNER, VETH, VUSDT, a, b, 0));
}

describe("RT-SAB traplock: a trapped call must not leave the global lock set", () => {
  beforeEach(() => {
    MockVM.reset();
    MockVM.setContractId(CONTRACT_ID);
    MockVM.setHeadInfo(new chain.head_info(null, 1700000000000, 1)); // v2: the price oracle reads the block time
    MockVM.setCaller(new chain.caller_data(new Uint8Array(0), chain.privilege.user_mode));
  });

  it("rt-sab-traplock swap with a missing token_in leaves the lock at 0", () => {
    const p = setup(100);
    seed(p, 100 * E8, 300000 * E8);
    expect(p.lock.get()!.value).toBe(0, "RT-SAB-traplock: precondition, lock is free after a normal deposit");

    // the attacker's single bad call (from = attacker, who authorizes it); token_in is absent -> null
    expect(() => {
      const p2 = new Pool();
      authorize([OTHER]);
      okCalls(2);
      p2.swap(new pool.swap_arguments(OTHER, null, VUSDT, 10 * E8, 0, new Uint8Array(0)));
    }).toThrow("RT-SAB-traplock: a swap without token_in must be refused");

    const lockAfter = new Pool().lock.get()!.value;
    expect(lockAfter).toBe(0, "RT-SAB-traplock: the bad swap left the global reentrancy lock set; every pool is now bricked (reentrancy) if the chain keeps callee writes after a caught failure");
  });

  it("rt-sab-traplock add_liquidity with a missing token_a leaves the lock at 0", () => {
    const p = setup(100);
    seed(p, 100 * E8, 300000 * E8);
    expect(() => {
      const p2 = new Pool();
      authorize([OTHER]);
      okCalls(2);
      p2.add_liquidity(new pool.add_liquidity_arguments(OTHER, null, VUSDT, 1 * E8, 3000 * E8, 0));
    }).toThrow("RT-SAB-traplock: add_liquidity without token_a must be refused");
    const lockAfter = new Pool().lock.get()!.value;
    expect(lockAfter).toBe(0, "RT-SAB-traplock: add_liquidity trap left the global reentrancy lock set (LPs could no longer remove liquidity)");
  });

  it("rt-sab-traplock remove_liquidity with a missing token_b leaves the lock at 0", () => {
    const p = setup(100);
    seed(p, 100 * E8, 300000 * E8);
    expect(() => {
      const p2 = new Pool();
      authorize([USER]);
      okCalls(2);
      p2.remove_liquidity(new pool.remove_liquidity_arguments(USER, VETH, null, 1, 0, 0));
    }).toThrow("RT-SAB-traplock: remove_liquidity without token_b must be refused");
    const lockAfter = new Pool().lock.get()!.value;
    expect(lockAfter).toBe(0, "RT-SAB-traplock: remove_liquidity trap left the global reentrancy lock set");
  });

  // AB-008 (rest): the zero-amount and zero-share refusals also happen before the lock is taken
  it("rt-sab-traplock swap with amount_in 0 leaves the lock at 0", () => {
    const p = setup(100);
    seed(p, 100 * E8, 300000 * E8);
    expect(() => {
      const p2 = new Pool();
      authorize([OTHER]);
      okCalls(2);
      p2.swap(new pool.swap_arguments(OTHER, VETH, VUSDT, 0, 0, new Uint8Array(0)));
    }).toThrow("a zero swap must be refused");
    expect(new Pool().lock.get()!.value).toBe(0, "AB-008: a zero swap left the lock set");
  });

  it("rt-sab-traplock swap_exact_out with amount_out 0 leaves the lock at 0", () => {
    const p = setup(100);
    seed(p, 100 * E8, 300000 * E8);
    expect(() => {
      const p2 = new Pool();
      authorize([OTHER]);
      okCalls(2);
      p2.swap_exact_out(new pool.swap_exact_out_arguments(OTHER, VETH, VUSDT, 0, 10 * E8, new Uint8Array(0)));
    }).toThrow("a zero exact-out swap must be refused");
    expect(new Pool().lock.get()!.value).toBe(0, "AB-008: a zero exact-out swap left the lock set");
  });

  it("rt-sab-traplock remove_liquidity with 0 shares leaves the lock at 0", () => {
    const p = setup(100);
    seed(p, 100 * E8, 300000 * E8);
    expect(() => {
      const p2 = new Pool();
      authorize([OWNER]);
      okCalls(2);
      p2.remove_liquidity(new pool.remove_liquidity_arguments(OWNER, VETH, VUSDT, 0, 0, 0));
    }).toThrow("removing 0 shares must be refused");
    expect(new Pool().lock.get()!.value).toBe(0, "AB-008: a zero-share removal left the lock set");
  });
});
