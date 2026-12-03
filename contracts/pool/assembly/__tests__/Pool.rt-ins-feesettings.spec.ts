// Red-team INSIDER (A-Few-Pools, commit 89c4f22). Place at contracts/pool/assembly/__tests__/audit-bot/.
// Abuse: a stolen owner wallet (or a careless owner) calls set_fee_settings(fee_to, collector). Unlike every other
// owner power (set_pool_fees, set_paused, announce/cancel_upgrade, enable_upgrade_delay) it emits NO event, and it
// checks neither address. So (1) the collector / fee destination can be switched to an attacker silently: no event
// for explorers, indexers or the bot to see; the bot only logs "Auto-claim is off" once a day; and (2) a malformed
// fee_to (e.g. 3 bytes) is stored, after which the collector's claims send the owner fees to an address nobody
// controls. Terms 6/7: "Every change is recorded on-chain" / the operator can "choose who may collect".
// Asserts the SAFE behaviour: the change is announced by an event, and malformed addresses are refused.
// Each expectation is in its own `it` (mock-vm does not roll back a refused call's writes).
import { Pool } from "../Pool";
import { pool } from "../proto/pool";
import { Base58, MockVM, authority, chain, system_calls } from "@koinos/sdk-as";

const CONTRACT_ID = Base58.decode("1KfQ4ACh1xX2b6nRgW6rKabDakC8S1MohD");
const OWNER = Base58.decode("1DAHmrQJMAbn4FmMMrew78wPUizjVdbBrd");
const USER = Base58.decode("1FkSxrCK6D3ELi2taw8QLgxPMBUnnoxfgy");
const ATTACKER = Base58.decode("1NsQbH5AhQXgtSNg1ejpFqTi2hmCWz1eQS");
const VETH = Base58.decode("1Tf1QKv3gVYLjq34yURSHw5ErTYbFjqTG");
const VUSDT = Base58.decode("12VoHz41a4HtfiyhTWbg9RXqGMRbYk6pXh");
const E8: u64 = 100000000;
const HOUR: u64 = 3600 * 1000;
let P: Pool | null = null; // closures in AssemblyScript can't capture locals
let SHORT: Uint8Array = new Uint8Array(3);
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
function fresh(): Pool {
  const p = new Pool();
  auth(CONTRACT_ID);
  p.initialize(new pool.initialize_arguments(OWNER));
  auth(OWNER);
  p.create_pool(new pool.create_pool_arguments(VETH, VUSDT, 100));
  auth(USER);
  okCalls(2);
  p.add_liquidity(new pool.add_liquidity_arguments(USER, VETH, VUSDT, 10 * E8, 30000 * E8, 0));
  return p;
}

describe("rt-ins set_fee_settings: silent and unchecked", () => {
  beforeEach(() => {
    MockVM.reset();
    MockVM.setContractId(CONTRACT_ID);
    MockVM.setCaller(new chain.caller_data(new Uint8Array(0), chain.privilege.user_mode));
    MockVM.setHeadInfo(new chain.head_info(null, 1000 * HOUR, 1));
  });

  it("rt-ins-feesettings-a: switching the fee collector and destination emits an event", () => {
    const p = fresh();
    MockVM.clearEvents();
    auth(OWNER);
    p.set_fee_settings(new pool.fee_settings(ATTACKER, ATTACKER));
    expect(MockVM.getEvents().length > 0).toBe(true,
      "rt-ins-feesettings: the owner switched fee_to/collector to a new address and nothing was recorded as an event");
  });

  it("rt-ins-feesettings-b: a 3-byte fee_to is refused", () => {
    const p = fresh();
    auth(OWNER);
    P = p;
    SHORT = new Uint8Array(3);
    expect(() => { P!.set_fee_settings(new pool.fee_settings(SHORT, Base58.decode("1NsQbH5AhQXgtSNg1ejpFqTi2hmCWz1eQS"))); })
      .toThrow("rt-ins-feesettings: a malformed fee_to was stored; the collector's claims would send owner fees to it");
  });

  it("rt-ins-feesettings-c: a 3-byte collector is refused", () => {
    const p = fresh();
    auth(OWNER);
    P = p;
    SHORT = new Uint8Array(3);
    expect(() => { P!.set_fee_settings(new pool.fee_settings(Base58.decode("1NsQbH5AhQXgtSNg1ejpFqTi2hmCWz1eQS"), SHORT)); })
      .toThrow("rt-ins-feesettings: a malformed collector address was stored");
  });
});
