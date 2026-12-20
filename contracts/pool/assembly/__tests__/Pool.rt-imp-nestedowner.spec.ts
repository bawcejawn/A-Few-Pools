// Red-team IMPERSONATOR: any contract that runs inside a transaction the OWNER signed acts as the owner (KX-33).
// Attack: the owner wallet (1AWB..., Kondor) has no authorize override, so System.checkAuthority(contract_call, owner)
// is true for ANY contract that asks while the owner's signature is on the transaction. The attacker gets their
// contract's code to run in an owner-signed transaction while the pool lock is free: e.g. a token the owner swaps
// on KoinDX, or the "Other token..." in the owner panel's create-pool + first-deposit transaction (its approve
// operation runs before add_liquidity takes the lock). From there it calls the pool directly:
//   claim_owner_fees(to = ATTACKER)                     -> every pool's owner fees to the attacker (Pool.ts:359-383)
//   set_fee_settings(collector = EVIL, fee_to = EVIL)   -> all future owner fees, claimable by EVIL at will (Pool.ts:341)
//   enable_upgrade_delay()                              -> irreversible switch flipped without the owner's intent (Pool.ts:442)
//   announce_upgrade(upArgs())                                  -> first of the two upgrade keys, silently (Pool.ts:466)
// _requireOwner (Pool.ts:252-256) only asks checkAuthority; it never checks that the pool was called directly
// (System.getCaller().caller empty). MockVM models "owner has no override and signed" with setAuthorities([OWNER]).
// Asserts the SAFE behaviour: fails if the attack works. Suggested fix: owner-only entry points require
// System.getCaller().caller.length == 0 (the site and the bot always call them as top-level operations).
// Place at: contracts/pool/assembly/__tests__/audit-bot/Pool.rt-imp-nestedowner.spec.ts
import { Pool } from "../Pool";
import { pool } from "../proto/pool";
import { upArgs, withUpload } from "./upgrade-helpers";
import { Base58, MockVM, authority, chain, system_calls } from "@koinos/sdk-as";

const CONTRACT_ID = Base58.decode("1KfQ4ACh1xX2b6nRgW6rKabDakC8S1MohD");
const OWNER = Base58.decode("1DAHmrQJMAbn4FmMMrew78wPUizjVdbBrd");
const USER = Base58.decode("1FkSxrCK6D3ELi2taw8QLgxPMBUnnoxfgy");
const EVIL = Base58.decode("19dG7aZ6oTVCmTPrLWAd3tbKeyG4jk1bAC"); // attacker's token / contract
const ATTACKER = Base58.decode("1NsQbH5AhQXgtSNg1ejpFqTi2hmCWz1eQS");
const VETH = Base58.decode("1Tf1QKv3gVYLjq34yURSHw5ErTYbFjqTG");
const VUSDT = Base58.decode("12VoHz41a4HtfiyhTWbg9RXqGMRbYk6pXh");
const E8: u64 = 100000000;
const HOUR: u64 = 3600 * 1000;
let P: Pool | null = null; // closures in AssemblyScript can't capture locals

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
function direct(): void { MockVM.setCaller(new chain.caller_data(new Uint8Array(0), chain.privilege.user_mode)); }
function calledBy(c: Uint8Array): void { MockVM.setCaller(new chain.caller_data(c, chain.privilege.user_mode)); }
// initialized pool with liquidity and some owner fees waiting
function fresh(): Pool {
  direct();
  const p = new Pool();
  auth(CONTRACT_ID);
  p.initialize(new pool.initialize_arguments(OWNER));
  auth(OWNER);
  p.create_pool(new pool.create_pool_arguments(VETH, VUSDT, 100));
  auth(USER);
  okCalls(2);
  p.add_liquidity(new pool.add_liquidity_arguments(USER, VETH, VUSDT, 10 * E8, 30000 * E8, 0));
  okCalls(2);
  p.swap(new pool.swap_arguments(USER, VETH, VUSDT, 1 * E8, 1, null));
  return p;
}

describe("rt-imp nested owner: a contract inside an owner-signed transaction", () => {
  beforeEach(() => {
    MockVM.reset();
    MockVM.setContractId(CONTRACT_ID);
    MockVM.setHeadInfo(new chain.head_info(null, 1000 * HOUR, 1));
  });

  it("rt-imp-nestedowner-claim: EVIL cannot claim the owner fees to ATTACKER using the owner's signature", () => {
    const p = fresh();
    const st = p.get_pool(new pool.pair_arguments(VETH, VUSDT));
    expect(st.owner_fees_a + st.owner_fees_b > 0).toBe(true, "fixture: owner fees are waiting");
    P = p;
    calledBy(EVIL);
    auth(OWNER);
    okCalls(2);
    expect(() => { P!.claim_owner_fees(new pool.claim_arguments(VETH, VUSDT, ATTACKER)); })
      .toThrow("claim_owner_fees called by another contract (caller = EVIL) in an owner-signed tx must revert");
  });

  it("rt-imp-nestedowner-feesettings: EVIL cannot make itself fee collector and fee destination", () => {
    P = fresh();
    calledBy(EVIL);
    auth(OWNER);
    expect(() => { P!.set_fee_settings(new pool.fee_settings(EVIL, EVIL)); })
      .toThrow("set_fee_settings called by another contract must revert (it would redirect all future owner fees)");
  });

  it("rt-imp-nestedowner-delay: EVIL cannot flip the one-way upgrade delay switch", () => {
    P = fresh();
    calledBy(EVIL);
    auth(OWNER);
    expect(() => { P!.enable_upgrade_delay(); })
      .toThrow("enable_upgrade_delay called by another contract must revert (irreversible)");
  });

  it("rt-imp-nestedowner-announce: EVIL cannot open the upgrade window", () => {
    P = fresh();
    calledBy(EVIL);
    auth(OWNER);
    expect(() => { P!.announce_upgrade(upArgs()); })
      .toThrow("announce_upgrade called by another contract must revert (first upgrade key)");
  });

  it("rt-imp-nestedowner-control: the owner calling directly still works (a direct-call guard keeps the site and bot working)", () => {
    const p = fresh();
    direct();
    auth(OWNER);
    okCalls(2);
    p.claim_owner_fees(new pool.claim_arguments(VETH, VUSDT, OWNER));
    const st = p.get_pool(new pool.pair_arguments(VETH, VUSDT));
    expect(st.owner_fees_a + st.owner_fees_b).toBe(0, "direct owner claim empties the fees");
  });
});
