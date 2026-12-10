// Audit Bot red-team (SABOTEUR), A-Few-Pools commit 89c4f2255829bcb9b173b3536152fc255d1a5689 (fix-check).
// Place at: contracts/pool/assembly/__tests__/audit-bot/Pool.rt-sab-oracleidle.spec.ts
//
// Attack (brick withdrawals through the price oracle): remove_liquidity, swap and add_liquidity all call _updateOracle
// (Pool.ts:535, 600, 767) BEFORE moving tokens. _oracleAt multiplies a Q64.64 price by the idle time
// (u128.mul(pa, dt), Pool.ts:639-640). A pool pushed to an extreme price (one reserve ~1,000 units, the other 1e17)
// and left idle for years makes pa * dt far larger than 2^128. If that multiplication or the add trapped instead of
// wrapping, every later remove_liquidity of that pool would abort for ever ("withdrawals always work", Pool.ts:27).
// The repo's own oracle test only covers a near-2^128 starting total with a 7-second gap.
// Expected result: PASS (u128.mul / u128.add wrap); recorded as a blocked attack if so.
//
// Asserts the SAFE behaviour (fails if the attack works): after 10 idle years at an extreme price, the LP can still
// withdraw, the oracle still reads, a swap still works, and the global lock is released.
// mock-vm note: no value here is near u64.MAX (largest is 1e17); nothing depends on mock-vm rollback.
import { Base58, MockVM, authority, chain, system_calls } from "@koinos/sdk-as";
import { Pool } from "../Pool";
import { pool } from "../proto/pool";

// addresses copied unchanged from the repo's pool-v2-oracle-exactout.spec.ts
const CONTRACT_ID = Base58.decode("1KfQ4ACh1xX2b6nRgW6rKabDakC8S1MohD");
const OWNER = Base58.decode("1DAHmrQJMAbn4FmMMrew78wPUizjVdbBrd");
const USER = Base58.decode("1FkSxrCK6D3ELi2taw8QLgxPMBUnnoxfgy");
const VETH = Base58.decode("1Tf1QKv3gVYLjq34yURSHw5ErTYbFjqTG");
const VUSDT = Base58.decode("12VoHz41a4HtfiyhTWbg9RXqGMRbYk6pXh");
const T0: u64 = 1700000000000; // ms
const TEN_YEARS_MS: u64 = 315360000000;
const SMALL: u64 = 1001;
const BIG: u64 = 100000000000000000; // 1e17

// helpers copied from pool-v2-oracle-exactout.spec.ts
function okCalls(n: i32): void {
  const list: system_calls.exit_arguments[] = [];
  for (let i = 0; i < n; i++) list.push(new system_calls.exit_arguments(0, new chain.result(new Uint8Array(0))));
  MockVM.setCallContractResults(list);
}
function auth(account: Uint8Array): void {
  const a: MockVM.MockAuthority[] = [];
  a.push(new MockVM.MockAuthority(authority.authorization_type.contract_call, account, true));
  MockVM.setAuthorities(a);
}
function at(ms: u64): void { MockVM.setHeadInfo(new chain.head_info(null, ms, 1)); }

function extremePool(): Pool {
  const p = new Pool();
  auth(CONTRACT_ID);
  p.initialize(new pool.initialize_arguments(OWNER));
  auth(OWNER);
  p.create_pool(new pool.create_pool_arguments(VETH, VUSDT, 30));
  auth(USER); okCalls(2);
  p.add_liquidity(new pool.add_liquidity_arguments(USER, VETH, VUSDT, SMALL, BIG, 0));
  // one swap a second later so the oracle clock is running with the extreme price
  at(T0 + 1000); auth(USER); okCalls(2);
  p.swap(new pool.swap_arguments(USER, VUSDT, VETH, BIG / 10, 0, null));
  return p;
}

describe("rt-sab-oracleidle: extreme price plus years of idle time", () => {
  beforeEach(() => {
    MockVM.reset();
    MockVM.setContractId(CONTRACT_ID);
    MockVM.setCaller(new chain.caller_data(new Uint8Array(0), chain.privilege.user_mode));
    at(T0);
  });

  it("rt-sab-oracleidle: the LP can still withdraw after 10 idle years at an extreme price", () => {
    const p = extremePool();
    const s = p.get_shares(new pool.shares_arguments(VETH, VUSDT, USER)).value;
    at(T0 + TEN_YEARS_MS); auth(USER); okCalls(2);
    const r = p.remove_liquidity(new pool.remove_liquidity_arguments(USER, VETH, VUSDT, s / 2, 0, 0));
    expect(r.amount_a + r.amount_b > 0).toBe(true, "RT-SAB-oracleidle: withdrawal paid nothing after the idle period");
    expect(p.lock.get()!.value).toBe(0, "RT-SAB-oracleidle: the global lock stayed taken after a withdrawal");
  });

  it("rt-sab-oracleidle: the oracle still reads and a swap still works 20 idle years later", () => {
    const p = extremePool();
    at(T0 + 2 * TEN_YEARS_MS);
    const o = p.get_oracle(new pool.pair_arguments(VETH, VUSDT));
    expect(o.time_s).toBe((T0 + 2 * TEN_YEARS_MS) / 1000, "RT-SAB-oracleidle: get_oracle did not advance");
    auth(USER); okCalls(2);
    const out = p.swap(new pool.swap_arguments(USER, VUSDT, VETH, BIG / 10, 0, null)).value;
    expect(out > 0).toBe(true, "RT-SAB-oracleidle: swap after the idle period paid nothing");
    expect(p.lock.get()!.value).toBe(0, "RT-SAB-oracleidle: the global lock stayed taken after a swap");
  });
});
