// Audit 2026-12-11 mutation gaps: specs that fail if either of these lines is broken.
// - M0031, the AB-008 guard in add_liquidity: `amount_a == 0 || amount_b == 0` must refuse ONE zero side BEFORE the lock
//   and before any pool is read (`&&` would let it reach the later check). The mock rolls back refused writes, so the
//   spec uses a pair with no pool: only the early guard answers "amounts must be positive" there.
// - M0019, the owner handover: the old owner's fee settings are cleared when only ONE of fee_to / collector is set
//   (storage written by an older version can hold that; set_fee_settings itself only takes both or neither).
import { Base58, MockVM, Arrays, authority, chain, system_calls } from "@koinos/sdk-as";
import { Pool } from "../Pool";
import { pool } from "../proto/pool";
import { feesOn } from "./fee-helpers";

memory.grow(512);
const CONTRACT_ID = Base58.decode("1DQzuCcTKacbs9GGScRTU1Hc8BsyARTPqe");
const OWNER = Base58.decode("1DAHmrQJMAbn4FmMMrew78wPUizjVdbBrd");
const NEW_OWNER = Base58.decode("1FkSxrCK6D3ELi2taw8QLgxPMBUnnoxfgy");
const LP = Base58.decode("19dG7aZ6oTVCmTPrLWAd3tbKeyG4jk1bAC");
const BOT = Base58.decode("1N8iYrYEJdCVK1rhbqv3qZUzHcpoeKmFnj");
const VETH = Base58.decode("1Tf1QKv3gVYLjq34yURSHw5ErTYbFjqTG");
const VUSDT = Base58.decode("12VoHz41a4HtfiyhTWbg9RXqGMRbYk6pXh");
const NOPOOL = Base58.decode("1NsQbH5AhQXgtSNg1ejpFqTi2hmCWz1eQS"); // a token with no pool
const EMPTY = new Uint8Array(0);
const E8: u64 = 100000000;

function sign(a: Uint8Array): void { MockVM.setAuthorities([new MockVM.MockAuthority(authority.authorization_type.contract_call, a, true)]); }
function okCalls(n: i32): void {
  const list: system_calls.exit_arguments[] = [];
  for (let i = 0; i < n; i++) list.push(new system_calls.exit_arguments(0, new chain.result(new Uint8Array(0))));
  MockVM.setCallContractResults(list);
}
function setup(): void {
  MockVM.reset();
  MockVM.setContractId(CONTRACT_ID);
  MockVM.setHeadInfo(new chain.head_info(null, 1700000000000, 1));
  MockVM.setCaller(new chain.caller_data(EMPTY, chain.privilege.user_mode));
  sign(CONTRACT_ID);
  new Pool().initialize(new pool.initialize_arguments(OWNER));
  sign(OWNER);
  new Pool().create_pool(new pool.create_pool_arguments(VETH, VUSDT, 100));
  MockVM.commitTransaction();
}
function handOver(): void {
  sign(OWNER);
  new Pool().propose_owner(new pool.propose_owner_arguments(NEW_OWNER));
  sign(NEW_OWNER);
  new Pool().accept_owner();
  MockVM.commitTransaction();
}
function len(b: Uint8Array | null): i32 { return b ? b.length : 0; }

describe("pool v5 mutation gaps", () => {
  it("M0031: add_liquidity with only amount_b zero is refused before anything moves", () => {
    setup();
    sign(LP); okCalls(2);
    expect(() => { new Pool().add_liquidity(new pool.add_liquidity_arguments(LP, VETH, NOPOOL, 10 * E8, 0, 0)); }).toThrow();
    expect(MockVM.getErrorMessage()).toBe("amounts must be positive");
    MockVM.rollbackTransaction();
  });

  it("M0031: add_liquidity with only amount_a zero is refused before anything moves", () => {
    setup();
    sign(LP); okCalls(2);
    expect(() => { new Pool().add_liquidity(new pool.add_liquidity_arguments(LP, VETH, NOPOOL, 0, 30000 * E8, 0)); }).toThrow();
    expect(MockVM.getErrorMessage()).toBe("amounts must be positive");
    MockVM.rollbackTransaction();
  });

  it("M0019: an owner change clears fee settings that name only fee_to", () => {
    setup();
    new Pool().feeSettings.put(new pool.fee_settings(BOT, EMPTY));
    MockVM.commitTransaction();
    handOver();
    const fs = new Pool().get_fee_settings();
    expect(len(fs.fee_to)).toBe(0, "the old owner's fee_to must not survive the handover");
    expect(len(fs.collector)).toBe(0);
  });

  it("M0019: an owner change clears fee settings that name only a collector", () => {
    setup();
    new Pool().feeSettings.put(new pool.fee_settings(EMPTY, BOT));
    MockVM.commitTransaction();
    handOver();
    const fs = new Pool().get_fee_settings();
    expect(len(fs.collector)).toBe(0, "the old owner's collector must not survive the handover");
    expect(len(fs.fee_to)).toBe(0);
  });

  it("control: both set are cleared too, and the new owner can set them again", () => {
    setup();
    sign(OWNER);
    feesOn(new Pool(), new pool.fee_settings(BOT, BOT));
    MockVM.commitTransaction();
    handOver();
    expect(len(new Pool().get_fee_settings().fee_to)).toBe(0);
    sign(NEW_OWNER);
    feesOn(new Pool(), new pool.fee_settings(LP, LP));
    expect(Arrays.equal(new Pool().get_fee_settings().fee_to!, LP)).toBe(true);
  });
});

// AB-094 + AB-219: the busy flag names the transaction it was taken in (pool-v5-rs6.spec.ts has the same-block cases)
describe("pool v5 AB-094 busy flag", () => {
  it("a flag held in this transaction refuses a nested call; a flag left from an earlier one is taken over and released", () => {
    setup();
    const p = new Pool();
    p.lock.put(new pool.uint64(p._lockToken()));
    sign(OWNER);
    expect(() => { new Pool().set_pool_fees(new pool.set_pool_fees_arguments(VETH, VUSDT, 300, 2000)); }).toThrow();
    expect(MockVM.getErrorMessage()).toBe("reentrancy");
    MockVM.rollbackTransaction();
    new Pool().lock.put(new pool.uint64(1700000000000 - 3000)); // left by an earlier transaction
    MockVM.commitTransaction();
    sign(LP); okCalls(2);
    new Pool().add_liquidity(new pool.add_liquidity_arguments(LP, VETH, VUSDT, 10 * E8, 30000 * E8, 0));
    expect(new Pool().lock.get()!.value).toBe(0, "released after the call");
  });
});
