// RED-TEAM (THIEF): claim twice / take value across the v1 -> v2 in-place upgrade.
//
// Attack in plain words:
//   v2 was uploaded over v1 at the same address and reads v1's storage (spaces 0-4) unchanged. A thief who is the
//   fee collector (or anyone) tries to: (1) claim the owner fees v1 accumulated twice, or send them somewhere other
//   than fee_to; (2) withdraw LP value that belongs to the owner's set-aside fees or to the 1000 locked shares;
//   (3) withdraw the same v1 shares twice. The pool state is written exactly as v1 left it (same proto, same keys:
//   pool key = sorted 25+25-byte tokens, share key = pool key ++ holder) and no v2-only storage (oracle, pause,
//   upgrade, delay) exists yet.
//   Expected BLOCKED by Pool.ts:372-380 (fees zeroed before paying, collector forced to fee_to at 366-371),
//   Pool.ts:597-613 (shares checked and burned, out = shares * reserve / total floored).
//
// Asserts the SAFE behaviour: fails if the attack works.
// Place at: contracts/pool/assembly/__tests__/audit-bot/Pool.rt-thief-v1carry.spec.ts
// Helpers copied from contracts/pool/assembly/__tests__/pool-v2-oracle-exactout.spec.ts (addresses, okCalls, auth, at,
// transferAt).
import { Pool } from "../Pool";
import { pool } from "../proto/pool";
import { feesOn } from "./fee-helpers";
import { Arrays, Base58, MockVM, Protobuf, StringBytes, System, authority, chain, system_calls } from "@koinos/sdk-as";

const CONTRACT_ID = Base58.decode("1KfQ4ACh1xX2b6nRgW6rKabDakC8S1MohD");
const OWNER = Base58.decode("1DAHmrQJMAbn4FmMMrew78wPUizjVdbBrd");
const USER = Base58.decode("1FkSxrCK6D3ELi2taw8QLgxPMBUnnoxfgy");
const COLLECTOR = Base58.decode("1NsQbH5AhQXgtSNg1ejpFqTi2hmCWz1eQS");
const FEE_TO = Base58.decode("19dG7aZ6oTVCmTPrLWAd3tbKeyG4jk1bAC");
const VETH = Base58.decode("1Tf1QKv3gVYLjq34yURSHw5ErTYbFjqTG");
const VUSDT = Base58.decode("12VoHz41a4HtfiyhTWbg9RXqGMRbYk6pXh");
const E8: u64 = 100000000;
const HOUR: u64 = 3600 * 1000;
const RA: u64 = 10 * E8;
const RB: u64 = 30000 * E8;
const TOTAL: u64 = 1000000;
const USER_SHARES: u64 = TOTAL - 1000;
const FA: u64 = 12345;
const FB: u64 = 6789012;
let P: Pool | null = null;
let TA: Uint8Array = new Uint8Array(0);
let TB: Uint8Array = new Uint8Array(0);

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
function transferAt(i: i32): pool.token_transfer_arguments {
  const calls = MockVM.getCallContractArguments();
  return Protobuf.decode<pool.token_transfer_arguments>(calls[i].args, pool.token_transfer_arguments.decode);
}
function lt(a: Uint8Array, b: Uint8Array): bool {
  for (let i = 0; i < a.length; i++) { if (a[i] != b[i]) return a[i] < b[i]; }
  return false;
}
function concat(a: Uint8Array, b: Uint8Array): Uint8Array {
  const out = new Uint8Array(a.length + b.length); out.set(a, 0); out.set(b, a.length); return out;
}
function poolNow(p: Pool): pool.pool_object { return p.get_pool(new pool.pair_arguments(VETH, VUSDT)); }

// what the pool really holds of a token, read by the test harness (as-pect.config.js)
function holds(token: Uint8Array, amount: u64): void {
  let hex = "";
  for (let i = 0; i < token.length; i++) hex += (token[i] < 16 ? "0" : "") + token[i].toString(16);
  System.putBytes(MockVM.METADATA_SPACE, "held by the pool: " + hex, StringBytes.stringToBytes(amount.toString()));
}

// The contract as v1 left it: owner initialized, fee settings, one pool with reserves, set-aside owner fees and one
// LP's shares (plus the 1000 locked). Written through the same storage maps v1 used.
function v1State(): Pool {
  const p = new Pool();
  auth(CONTRACT_ID);
  p.initialize(new pool.initialize_arguments(OWNER));
  auth(OWNER);
  feesOn(p, new pool.fee_settings(FEE_TO, COLLECTOR));
  TA = lt(VETH, VUSDT) ? VETH : VUSDT;
  TB = lt(VETH, VUSDT) ? VUSDT : VETH;
  const key = concat(TA, TB);
  p.pools.put(key, new pool.pool_object(true, TA, TB, RA, RB, 30, 1000, TOTAL, FA, FB));
  p.shares.put(concat(key, USER), new pool.uint64(USER_SHARES));
  holds(TA, RA + FA); holds(TB, RB + FB); // exactly what those books say, no more
  MockVM.clearCallContractArguments();
  return p;
}

describe("rt-thief v1 to v2 carry-over", () => {
  beforeEach(() => {
    MockVM.reset();
    MockVM.setContractId(CONTRACT_ID);
    MockVM.setCaller(new chain.caller_data(new Uint8Array(0), chain.privilege.user_mode));
    at(1000 * HOUR);
  });

  it("rt-thief-v1carry: v1 owner fees are paid once, only to fee_to, never out of the LP reserves", () => {
    const p = v1State();
    // the collector asks for the fees to go to itself
    auth(COLLECTOR); okCalls(2);
    p.claim_owner_fees(new pool.claim_arguments(VETH, VUSDT, COLLECTOR));
    const calls = MockVM.getCallContractArguments();
    expect(calls.length).toBe(2, "THIEF: one transfer per token");
    expect(Arrays.equal(transferAt(0).to, FEE_TO)).toBe(true, "THIEF: the collector redirected the fees (token a)");
    expect(Arrays.equal(transferAt(1).to, FEE_TO)).toBe(true, "THIEF: the collector redirected the fees (token b)");
    expect(transferAt(0).value).toBe(FA, "THIEF: paid more than the set-aside fee a");
    expect(transferAt(1).value).toBe(FB, "THIEF: paid more than the set-aside fee b");
    const after = poolNow(p);
    expect(after.owner_fees_a).toBe(0);
    expect(after.owner_fees_b).toBe(0);
    expect(after.reserve_a).toBe(RA, "THIEF: the claim took LP reserves");
    expect(after.reserve_b).toBe(RB, "THIEF: the claim took LP reserves");
    // second claim: nothing moves
    MockVM.clearCallContractArguments();
    auth(COLLECTOR); okCalls(2);
    p.claim_owner_fees(new pool.claim_arguments(VETH, VUSDT, COLLECTOR));
    expect(MockVM.getCallContractArguments().length).toBe(0, "THIEF: the v1 fees were paid a second time");
    expect(poolNow(p).reserve_a).toBe(RA);
    expect(poolNow(p).reserve_b).toBe(RB);
  });

  it("rt-thief-v1carry: an LP holding v1 shares withdraws exactly its share once; owner fees and the locked 1000 stay", () => {
    const p = v1State();
    auth(USER); okCalls(2);
    const r = p.remove_liquidity(new pool.remove_liquidity_arguments(USER, TA, TB, USER_SHARES, 0, 0));
    const wantA: u64 = USER_SHARES * RA / TOTAL; // fits u64 (1e6 * 3e12)
    const wantB: u64 = USER_SHARES * RB / TOTAL;
    expect(r.amount_a).toBe(wantA, "THIEF: LP got more than its share of a");
    expect(r.amount_b).toBe(wantB, "THIEF: LP got more than its share of b");
    const after = poolNow(p);
    expect(after.total_shares).toBe(1000, "the locked 1000 shares remain");
    expect(after.reserve_a).toBe(RA - wantA);
    expect(after.reserve_b).toBe(RB - wantB);
    expect(after.reserve_a >= RA * 1000 / TOTAL).toBe(true, "THIEF: the locked shares' value was withdrawn");
    expect(after.owner_fees_a).toBe(FA, "THIEF: LP withdrawal took owner fees a");
    expect(after.owner_fees_b).toBe(FB, "THIEF: LP withdrawal took owner fees b");
    expect(p.get_shares(new pool.shares_arguments(TA, TB, USER)).value).toBe(0);
    // the same shares again: refused (state is not read after this)
    P = p;
    auth(USER); okCalls(2);
    expect(() => { P!.remove_liquidity(new pool.remove_liquidity_arguments(USER, TA, TB, 1, 0, 0)); }).toThrow("THIEF: withdrew the same v1 shares twice");
  });
});
