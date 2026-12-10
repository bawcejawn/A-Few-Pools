// RED-TEAM (THIEF): rounding extraction through the v2 swap_exact_out path at the extreme fee settings, and
// fee-change sandwiching of an exact-out trader.
//
// Attack in plain words:
//   v2 adds swap_exact_out (Pool.ts:718-733, _amountInFor 747-759) and lets the owner set fee_bps 1..300 and
//   owner_share_bps 0..2000 at any time (393-412). The thief buys tiny/large exact amounts out at fee 1 bps with the
//   owner cut at 20% (owner cut rounds down, fee rounds up, need rounds up, payout is the exact amount), then sells
//   them straight back with swap(), hoping a rounding step lets amountIn undershoot so the cycle ends with more
//   than it started or the LPs' k shrinks. It also checks the books: for each token, what the contract really holds
//   (model of transfers) must equal reserve + set-aside owner fees after every step (nothing created, nothing
//   stranded). Second test: the owner raises the fee between a trader's quote and the exact-out trade; max_in must
//   stop it.
//
// Asserts the SAFE behaviour: fails if the attack works.
// Place at: contracts/pool/assembly/__tests__/audit-bot/Pool.rt-thief-exactout-extremes.spec.ts
// Helpers copied from contracts/pool/assembly/__tests__/pool-v2-oracle-exactout.spec.ts.
import { Pool } from "../Pool";
import { pool } from "../proto/pool";
import { Base58, MockVM, authority, chain, system_calls, u128 } from "@koinos/sdk-as";

memory.grow(512); // auditor: mock-vm reads stale memory otherwise (as in the repo fuzz)
const CONTRACT_ID = Base58.decode("1KfQ4ACh1xX2b6nRgW6rKabDakC8S1MohD");
const OWNER = Base58.decode("1DAHmrQJMAbn4FmMMrew78wPUizjVdbBrd");
const USER = Base58.decode("1FkSxrCK6D3ELi2taw8QLgxPMBUnnoxfgy");
const THIEF = Base58.decode("19dG7aZ6oTVCmTPrLWAd3tbKeyG4jk1bAC");
const VETH = Base58.decode("1Tf1QKv3gVYLjq34yURSHw5ErTYbFjqTG");
const VUSDT = Base58.decode("12VoHz41a4HtfiyhTWbg9RXqGMRbYk6pXh");
const E8: u64 = 100000000;
const HOUR: u64 = 3600 * 1000;
let P: Pool | null = null;
let Q: u64 = 0;
// model of what the contract really holds of each token (sum of transfers in minus out)
let HOLD_E: u64 = 0;
let HOLD_U: u64 = 0;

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
function poolNow(p: Pool): pool.pool_object { return p.get_pool(new pool.pair_arguments(VETH, VUSDT)); }
function k(p: pool.pool_object): u128 { return u128.mul(u128.fromU64(p.reserve_a), u128.fromU64(p.reserve_b)); }
function vethIsA(p: pool.pool_object): bool {
  const a = p.token_a!;
  for (let i = 0; i < a.length; i++) { if (a[i] != VETH[i]) return false; }
  return true;
}
function booksBalance(p: pool.pool_object): bool {
  const e: u64 = vethIsA(p) ? p.reserve_a + p.owner_fees_a : p.reserve_b + p.owner_fees_b;
  const u: u64 = vethIsA(p) ? p.reserve_b + p.owner_fees_b : p.reserve_a + p.owner_fees_a;
  return e == HOLD_E && u == HOLD_U;
}
function fresh(fee: u32, share: u32, re: u64, ru: u64): Pool {
  MockVM.reset();
  MockVM.setContractId(CONTRACT_ID);
  MockVM.setCaller(new chain.caller_data(new Uint8Array(0), chain.privilege.user_mode));
  at(1000 * HOUR);
  const p = new Pool();
  auth(CONTRACT_ID);
  p.initialize(new pool.initialize_arguments(OWNER));
  auth(OWNER);
  p.create_pool(new pool.create_pool_arguments(VETH, VUSDT, fee));
  auth(OWNER);
  p.set_pool_fees(new pool.set_pool_fees_arguments(VETH, VUSDT, fee, share));
  auth(USER); okCalls(2);
  p.add_liquidity(new pool.add_liquidity_arguments(USER, VETH, VUSDT, re, ru, 0));
  HOLD_E = re; HOLD_U = ru;
  MockVM.commitTransaction(); // auditor: keep setup (mock-vm 1.3 rolls back to the last commit on a refusal)
  return p;
}

const FEES: u32[] = [1, 1, 300, 300, 30];
const SHARES: u32[] = [2000, 0, 2000, 0, 1000];
const OUTS: u64[] = [1, 2, 3, 7, 1000, 99999, E8, 50 * E8];

// Repo adoption (harness only): one it() per fee setting, and fee setting 4 runs in
// Pool.rt-thief-exactout-extremes-b.spec.ts. All 40 fresh pools in one file made mock-vm 1.3 fail part-way with an
// unrelated decode error (more than about 34 fresh pools per file), and that crash broke the next it(). The cases
// are unchanged.
function roundTrips(f: i32): void {
    for (let j = 0; j < OUTS.length; j++) {
      // balanced pool (1 vETH unit ~ 1 vUSDT unit) so units compare directly
      const p = fresh(FEES[f], SHARES[f], 1000 * E8, 1000 * E8);
      const want = OUTS[j];
      const k0 = k(poolNow(p));
      auth(THIEF); okCalls(2);
      const paid = p.swap_exact_out(new pool.swap_exact_out_arguments(THIEF, VETH, VUSDT, want, 1000000000000000, new Uint8Array(0))).value;
      HOLD_E += paid; HOLD_U -= want;
      const s1 = poolNow(p);
      expect(paid > want).toBe(true, "THIEF: exact-out paid no more than it got on a 1:1 pool (fee " + FEES[f].toString() + ", out " + want.toString() + ")");
      expect(k(s1) >= k0).toBe(true, "THIEF: exact-out shrank the LPs' k");
      expect(booksBalance(s1)).toBe(true, "THIEF: books do not balance after exact-out");
      // sell back what was bought (skip dust that would only revert as 'amount too small')
      const back = p.get_quote(new pool.quote_arguments(VUSDT, VETH, want)).value;
      if (back > 0) {
        auth(THIEF); okCalls(2);
        const got = p.swap(new pool.swap_arguments(THIEF, VUSDT, VETH, want, back, new Uint8Array(0))).value;
        HOLD_U += want; HOLD_E -= got;
        const s2 = poolNow(p);
        expect(got < paid).toBe(true, "THIEF: the round trip returned at least what was paid (fee " + FEES[f].toString() + ", out " + want.toString() + ")");
        expect(k(s2) >= k(s1)).toBe(true, "THIEF: the sell-back shrank k");
        expect(booksBalance(s2)).toBe(true, "THIEF: books do not balance after the sell-back");
      }
    }
}

describe("rt-thief exact-out extremes", () => {
  it("rt-thief-exactout: buy exact then sell back never profits the thief, never shrinks k, books always balance (fee setting 0)", () => { roundTrips(0); });
  it("rt-thief-exactout: buy exact then sell back never profits the thief, never shrinks k, books always balance (fee setting 1)", () => { roundTrips(1); });
  it("rt-thief-exactout: buy exact then sell back never profits the thief, never shrinks k, books always balance (fee setting 2)", () => { roundTrips(2); });
  it("rt-thief-exactout: buy exact then sell back never profits the thief, never shrinks k, books always balance (fee setting 3)", () => { roundTrips(3); });

  it("rt-thief-exactout: the owner raising the fee between quote and trade cannot charge more than max_in", () => {
    const p = fresh(1, 0, 1000 * E8, 1000 * E8);
    const want: u64 = 10 * E8;
    Q = p.get_quote_in(new pool.quote_in_arguments(VETH, VUSDT, want)).value; // the trader's max_in
    auth(OWNER);
    p.set_pool_fees(new pool.set_pool_fees_arguments(VETH, VUSDT, 300, 2000)); // front-run: fee 0.01% -> 3%
    P = p;
    auth(USER); okCalls(2);
    expect(() => { P!.swap_exact_out(new pool.swap_exact_out_arguments(USER, VETH, VUSDT, 10 * E8, Q, new Uint8Array(0))); }).toThrow("THIEF: a fee raise made the exact-out trader pay above max_in");
  });
});
