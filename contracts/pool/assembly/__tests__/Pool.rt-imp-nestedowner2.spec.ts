// Audit Bot red-team IMPERSONATOR (fix check, A-Few-Pools b8b3564, pool v4 HEAD). AB-021 completeness.
// Attack: a contract running inside an owner-signed transaction (owner = plain wallet, so checkAuthority(owner) is true
// for it) calls the owner entry points the earlier nested-owner test did not cover: propose_owner (v3 handover surface),
// set_pool_fees, set_paused, create_pool, cancel_upgrade; plus claim_owner_fees from a contract when the collector is
// set (must pay fee_to, never the `to` the contract chose).
// Expected: every one refused by _requireDirect (Pool.ts:301-311) / the collector rule (Pool.ts:505-512).
// Asserts the SAFE behaviour (regression guard; should PASS on HEAD).
// Place at: contracts/pool/assembly/__tests__/audit-bot/Pool.rt-imp-nestedowner2.spec.ts
import { Pool } from "../Pool";
import { pool } from "../proto/pool";
import { feesOn } from "./fee-helpers";
import { upArgs, withUpload } from "./upgrade-helpers";
import { Base58, MockVM, Protobuf, Arrays, authority, chain, system_calls } from "@koinos/sdk-as";

const CONTRACT_ID = Base58.decode("1KfQ4ACh1xX2b6nRgW6rKabDakC8S1MohD");
const OWNER = Base58.decode("1DAHmrQJMAbn4FmMMrew78wPUizjVdbBrd");
const USER = Base58.decode("1FkSxrCK6D3ELi2taw8QLgxPMBUnnoxfgy");
const FEE_TO = Base58.decode("1N8iYrYEJdCVK1rhbqv3qZUzHcpoeKmFnj");
const EVIL = Base58.decode("19dG7aZ6oTVCmTPrLWAd3tbKeyG4jk1bAC");
const ATTACKER = Base58.decode("1NsQbH5AhQXgtSNg1ejpFqTi2hmCWz1eQS");
const KOIN = Base58.decode("19GYjDBVXU7keLbYvMLazsGQn3GTWHjHkK");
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
// initialized pool with liquidity, owner fees waiting, an announced upgrade, and a collector EVIL does not control
function fresh(): Pool {
  direct();
  const p = new Pool();
  auth(CONTRACT_ID);
  p.initialize(new pool.initialize_arguments(OWNER));
  auth(OWNER);
  p.create_pool(new pool.create_pool_arguments(VETH, VUSDT, 100));
  feesOn(p, new pool.fee_settings(FEE_TO, FEE_TO));
  p.announce_upgrade(upArgs());
  auth(USER);
  okCalls(2);
  p.add_liquidity(new pool.add_liquidity_arguments(USER, VETH, VUSDT, 10 * E8, 30000 * E8, 0));
  okCalls(2);
  p.swap(new pool.swap_arguments(USER, VETH, VUSDT, 1 * E8, 1, null));
  MockVM.commitTransaction();
  return p;
}

describe("rt-imp pool nested owner 2: the remaining owner entry points", () => {
  beforeEach(() => {
    MockVM.reset();
    MockVM.setContractId(CONTRACT_ID);
    MockVM.setHeadInfo(new chain.head_info(null, 1000 * HOUR, 1));
    direct();
  });

  it("rt-imp-pool-nested-propose: EVIL cannot propose the attacker as next owner", () => {
    P = fresh();
    calledBy(EVIL);
    auth(OWNER);
    expect(() => { P!.propose_owner(new pool.propose_owner_arguments(ATTACKER)); })
      .toThrow("RT-IMP Pool: propose_owner from another contract must revert");
  });

  it("rt-imp-pool-nested-fees: EVIL cannot raise a pool's fee and owner cut", () => {
    P = fresh();
    calledBy(EVIL);
    auth(OWNER);
    expect(() => { P!.set_pool_fees(new pool.set_pool_fees_arguments(VETH, VUSDT, 300, 2000)); })
      .toThrow("RT-IMP Pool: set_pool_fees from another contract must revert");
  });

  it("rt-imp-pool-nested-pause: EVIL cannot pause the pools", () => {
    P = fresh();
    calledBy(EVIL);
    auth(OWNER);
    expect(() => { P!.set_paused(new pool.bool_value(true)); })
      .toThrow("RT-IMP Pool: set_paused from another contract must revert");
  });

  it("rt-imp-pool-nested-create: EVIL cannot create a pool with its own token", () => {
    P = fresh();
    calledBy(EVIL);
    auth(OWNER);
    expect(() => { P!.create_pool(new pool.create_pool_arguments(EVIL, KOIN, 100)); })
      .toThrow("RT-IMP Pool: create_pool from another contract must revert");
  });

  it("rt-imp-pool-nested-cancel: EVIL cannot cancel the owner's announced upgrade", () => {
    P = fresh();
    calledBy(EVIL);
    auth(OWNER);
    expect(() => { P!.cancel_upgrade(); })
      .toThrow("RT-IMP Pool: cancel_upgrade from another contract must revert");
  });

  it("rt-imp-pool-nested-accept: EVIL cannot accept a proposal for the proposed wallet", () => {
    const p = fresh();
    direct();
    auth(OWNER);
    p.propose_owner(new pool.propose_owner_arguments(USER));
    MockVM.commitTransaction();
    P = p;
    calledBy(EVIL);
    auth(USER);
    expect(() => { P!.accept_owner(); })
      .toThrow("RT-IMP Pool: accept_owner from another contract must revert");
  });

  it("rt-imp-pool-nested-claim-collector: from a contract, owner fees always go to fee_to, never to the chosen `to`", () => {
    const p = fresh();
    calledBy(EVIL);
    const a: MockVM.MockAuthority[] = [];
    a.push(new MockVM.MockAuthority(authority.authorization_type.contract_call, OWNER, true));
    a.push(new MockVM.MockAuthority(authority.authorization_type.contract_call, FEE_TO, true)); // FEE_TO is also the collector
    MockVM.setAuthorities(a);
    okCalls(2);
    MockVM.clearCallContractArguments();
    p.claim_owner_fees(new pool.claim_arguments(VETH, VUSDT, ATTACKER));
    const calls = MockVM.getCallContractArguments();
    expect(calls.length > 0).toBe(true, "fixture: something was paid");
    for (let i = 0; i < calls.length; i++) {
      const t = Protobuf.decode<pool.token_transfer_arguments>(calls[i].args, pool.token_transfer_arguments.decode);
      expect(Arrays.equal(t.to, FEE_TO)).toBe(true, "RT-IMP Pool: a nested claim must pay fee_to only");
      expect(Arrays.equal(t.to, ATTACKER)).toBe(false, "RT-IMP Pool: a nested claim must never pay the caller's `to`");
    }
  });
});
