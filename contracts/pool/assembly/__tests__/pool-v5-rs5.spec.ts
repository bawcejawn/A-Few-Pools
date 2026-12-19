// RUN 5 (18 Dec audit) pool v5 fixes: AB-115 Share lock waits with the delay on, AB-123 announced code + flags,
// AB-125 guardian first, AB-141 no shares straight to the Share lock, AB-147 mutation-test gaps.
import { Base58, MockVM, authority, chain, system_calls, protocol, Protobuf, u128 } from "@koinos/sdk-as";
import { Pool, mulDiv } from "../Pool";
import { pool } from "../proto/pool";
import { upArgs, withUpload, NEW_CODE, codeSha } from "./upgrade-helpers";

memory.grow(512);
const CONTRACT_ID = Base58.decode("1DQzuCcTKacbs9GGScRTU1Hc8BsyARTPqe");
const OWNER = Base58.decode("1DAHmrQJMAbn4FmMMrew78wPUizjVdbBrd");
const LP = Base58.decode("1FkSxrCK6D3ELi2taw8QLgxPMBUnnoxfgy");
const GUARD = Base58.decode("19dG7aZ6oTVCmTPrLWAd3tbKeyG4jk1bAC");
const OTHER = Base58.decode("1NsQbH5AhQXgtSNg1ejpFqTi2hmCWz1eQS");
const FEE_TO = Base58.decode("17sSArs9dkLDbDjt9Vj3vjKz3Uw3o7pvQJ");
const VETH = Base58.decode("1Tf1QKv3gVYLjq34yURSHw5ErTYbFjqTG");
const VUSDT = Base58.decode("12VoHz41a4HtfiyhTWbg9RXqGMRbYk6pXh");
const KOIN = Base58.decode("19GYjDBVXU7keLbYvMLazsGQn3GTWHjHkK");
const E8: u64 = 100000000;
const T0: u64 = 1700000000000;
const NONE = new Uint8Array(0);

function sign(a: Uint8Array): void { MockVM.setAuthorities([new MockVM.MockAuthority(authority.authorization_type.contract_call, a, true)]); }
function caller(c: Uint8Array): void { MockVM.setCaller(new chain.caller_data(c, chain.privilege.user_mode)); }
function at(ms: u64): void { MockVM.setHeadInfo(new chain.head_info(null, ms, 1)); }
function okCalls(n: i32): void {
  const list: system_calls.exit_arguments[] = [];
  for (let i = 0; i < n; i++) list.push(new system_calls.exit_arguments(0, new chain.result(new Uint8Array(0))));
  MockVM.setCallContractResults(list);
}
let lpShares: u64 = 0;
function setup(): void {
  MockVM.reset();
  MockVM.setContractId(CONTRACT_ID);
  at(T0);
  caller(NONE);
  sign(CONTRACT_ID);
  new Pool().initialize(new pool.initialize_arguments(OWNER));
  sign(OWNER);
  new Pool().create_pool(new pool.create_pool_arguments(VETH, VUSDT, 100));
  new Pool().create_pool(new pool.create_pool_arguments(KOIN, VUSDT, 100));
  sign(LP); okCalls(2);
  lpShares = new Pool().add_liquidity(new pool.add_liquidity_arguments(LP, VETH, VUSDT, 10 * E8, 30000 * E8, 0)).shares;
  sign(LP); okCalls(2);
  new Pool().add_liquidity(new pool.add_liquidity_arguments(LP, KOIN, VUSDT, 100000 * E8, 1000 * E8, 0));
  MockVM.commitTransaction();
}
function swapEth(amountIn: u64): u64 {
  sign(LP); okCalls(2);
  const out = new Pool().swap(new pool.swap_arguments(LP, VETH, VUSDT, amountIn, 0)).value;
  MockVM.commitTransaction();
  return out;
}
function has(list: Uint8Array[], a: Uint8Array): bool {
  for (let i = 0; i < list.length; i++) if (Base58.encode(list[i]) == Base58.encode(a)) return true;
  return false;
}
function eventImpacts(name: string, a: Uint8Array, b: Uint8Array): bool {
  const ev = MockVM.getEvents();
  let found = false;
  for (let i = 0; i < ev.length; i++) if (ev[i].name == name) { found = true; if (!(has(ev[i].impacted, a) && has(ev[i].impacted, b))) return false; }
  return found;
}
function refused(fn: () => void, msg: string): void {
  expect(fn).toThrow();
  expect(MockVM.getErrorMessage()).toBe(msg);
  MockVM.rollbackTransaction();
}
function owner(): void { sign(OWNER); caller(NONE); }
function withGuardian(): void {
  setup();
  owner();
  new Pool().set_guardian(new pool.address(GUARD));
  MockVM.commitTransaction();
  expect(new Pool().get_guardian().value).toStrictEqual(GUARD);
}
function len(v: Uint8Array | null): i32 { return v ? v.length : 0; } // an empty bytes field reads back as null
const SL = Base58.decode("1KoxeNMCRjwYTmigXYrmmpXr7Gt3z7L4dL"); // stands for a Share lock contract
const DAY: u64 = 24 * 3600 * 1000;
const TXID: u8[] = [18,32,46,117,80,223,111,202,209,160,97,179,166,83,132,31,41,77,4,143,83,80,129,19,153,188,156,69,227,55,198,92,64,88];
// throwaway contract key material for CONTRACT_ID 1DQzuC… is not available here: the upload tests sign with no key and
// check the AB-123 refusals that come BEFORE or regardless of the signature; Pool.ab043-gate and pool-v2-fees cover
// the approved path (with the key) using the announced code
const upload = (): authority.authorize_arguments => new authority.authorize_arguments(authority.authorization_type.contract_upload, null);

describe("RUN 5 AB-115: a new Share lock waits 24 hours once the upgrade delay is on", () => {
  it("delay off: it takes effect at once (as before)", () => {
    setup(); owner();
    new Pool().set_share_lock(new pool.address(SL));
    expect(new Pool().get_share_lock().value).toStrictEqual(SL);
    expect(len(new Pool().get_pending_share_lock().value)).toBe(0);
  });
  it("delay on: it is only announced; accept works between 24 hours and 8 days later; clearing stays instant", () => {
    setup(); owner();
    new Pool().enable_upgrade_delay();
    MockVM.clearEvents();
    new Pool().set_share_lock(new pool.address(SL));
    MockVM.commitTransaction();
    expect(len(new Pool().get_share_lock().value)).toBe(0, "not in effect yet");
    const st = new Pool().get_pending_share_lock();
    expect(st.value).toStrictEqual(SL);
    expect(st.allowed_from).toBe(T0 + DAY);
    expect(st.allowed_until).toBe(T0 + 8 * DAY);
    expect(eventImpacts("pool.share_lock_announce_event", CONTRACT_ID, OWNER)).toBe(true, "announced publicly");
    at(T0 + DAY - 1); owner();
    refused(() => { new Pool().accept_share_lock(); }, "the Share lock can take effect only 24 hours after it was named");
    at(T0 + DAY); owner(); caller(LP);
    refused(() => { new Pool().accept_share_lock(); }, "owner actions must be called directly, not from another contract");
    caller(NONE); sign(LP);
    expect(() => { new Pool().accept_share_lock(); }).toThrow(); MockVM.rollbackTransaction();
    owner();
    new Pool().accept_share_lock();
    MockVM.commitTransaction();
    expect(new Pool().get_share_lock().value).toStrictEqual(SL);
    expect(len(new Pool().get_pending_share_lock().value)).toBe(0);
    refused(() => { new Pool().accept_share_lock(); }, "no Share lock is waiting");
    // clearing: at once, and it drops a waiting one too
    new Pool().set_share_lock(new pool.address(OTHER));
    new Pool().set_share_lock(new pool.address(NONE));
    MockVM.commitTransaction();
    expect(len(new Pool().get_share_lock().value)).toBe(0);
    expect(len(new Pool().get_pending_share_lock().value)).toBe(0);
  });
  it("delay on: a Share lock that waited past its window must be named again", () => {
    setup(); owner();
    new Pool().enable_upgrade_delay();
    new Pool().set_share_lock(new pool.address(SL));
    MockVM.commitTransaction();
    at(T0 + 8 * DAY + 1); owner();
    refused(() => { new Pool().accept_share_lock(); }, "the Share lock waited too long: name it again");
    at(T0 + 8 * DAY); owner();
    new Pool().accept_share_lock();
    expect(new Pool().get_share_lock().value).toStrictEqual(SL, "the last moment still works");
  });
  it("an owner handover drops a waiting Share lock", () => {
    setup(); owner();
    new Pool().enable_upgrade_delay();
    new Pool().set_share_lock(new pool.address(SL));
    new Pool().propose_owner(new pool.propose_owner_arguments(OTHER));
    MockVM.commitTransaction();
    sign(OTHER);
    MockVM.clearEvents();
    new Pool().accept_owner();
    MockVM.commitTransaction();
    expect(len(new Pool().get_pending_share_lock().value)).toBe(0);
    // the drop is in the history, named under the old and the new owner, with an empty value (the bot's "dropped" email)
    expect(eventImpacts("pool.share_lock_announce_event", OWNER, OTHER)).toBe(true, "drop event names both owners");
    const ev = MockVM.getEvents();
    for (let i = 0; i < ev.length; i++) if (ev[i].name == "pool.share_lock_announce_event") {
      const st = Protobuf.decode<pool.share_lock_state>(ev[i].data!, pool.share_lock_state.decode);
      expect(len(st.value)).toBe(0);
      expect(st.allowed_from).toBe(0);
    }
  });
  it("a handover with no Share lock waiting emits no drop event", () => {
    setup(); owner();
    new Pool().propose_owner(new pool.propose_owner_arguments(OTHER));
    MockVM.commitTransaction();
    sign(OTHER);
    MockVM.clearEvents();
    new Pool().accept_owner();
    MockVM.commitTransaction();
    const ev = MockVM.getEvents();
    for (let i = 0; i < ev.length; i++) expect(ev[i].name).not.toBe("pool.share_lock_announce_event");
  });
});

describe("RUN 5 AB-141: shares can't be sent straight to the named Share lock", () => {
  it("add_liquidity with shares_to = the Share lock is refused", () => {
    setup(); owner();
    new Pool().set_share_lock(new pool.address(SL));
    MockVM.commitTransaction();
    sign(LP); okCalls(2);
    refused(() => { new Pool().add_liquidity(new pool.add_liquidity_arguments(LP, VETH, VUSDT, E8, 3000 * E8, 0, SL)); }, "shares_to can not be the Share lock: lock shares with its lock()");
    // another shares_to still works
    sign(LP); okCalls(2);
    new Pool().add_liquidity(new pool.add_liquidity_arguments(LP, VETH, VUSDT, E8, 3000 * E8, 0, OTHER));
  });
});

describe("RUN 5 AB-123: an upgrade names its code and flags", () => {
  it("announce refuses a missing or short hash and any flag off", () => {
    setup(); owner();
    refused(() => { new Pool().announce_upgrade(new pool.announce_upgrade_arguments(new Uint8Array(0), true, true, true)); }, "name the new code's sha256 (32 bytes)");
    refused(() => { new Pool().announce_upgrade(new pool.announce_upgrade_arguments(new Uint8Array(31), true, true, true)); }, "name the new code's sha256 (32 bytes)");
    refused(() => { new Pool().announce_upgrade(new pool.announce_upgrade_arguments(codeSha(NEW_CODE), false, true, true)); }, "the new code must be uploaded with all three authorize flags on");
    refused(() => { new Pool().announce_upgrade(new pool.announce_upgrade_arguments(codeSha(NEW_CODE), true, false, true)); }, "the new code must be uploaded with all three authorize flags on");
    refused(() => { new Pool().announce_upgrade(new pool.announce_upgrade_arguments(codeSha(NEW_CODE), true, true, false)); }, "the new code must be uploaded with all three authorize flags on");
    const h = codeSha(NEW_CODE);
    new Pool().announce_upgrade(upArgs());
    const u = new Pool().get_upgrade();
    expect(u.announced_at).toBe(T0);
    expect(u.code_sha256).toStrictEqual(h, "the view and event show the announced code");
  });
  it("AB-147: the upgrade view with nothing announced is all zero (no times, no code)", () => {
    setup();
    const u = new Pool().get_upgrade();
    expect(u.announced_at).toBe(0);
    expect(u.allowed_from).toBe(0);
    expect(u.allowed_until).toBe(0);
    expect(len(u.code_sha256)).toBe(0);
  });
});

describe("RUN 5 AB-125: a guardian pause never depends on the owner's authority", () => {
  it("owner and guardian both sign a token pause: the guardian is checked first and named in the event", () => {
    withGuardian();
    MockVM.setAuthorities([
      new MockVM.MockAuthority(authority.authorization_type.contract_call, GUARD, true),
      new MockVM.MockAuthority(authority.authorization_type.contract_call, OWNER, true),
    ]);
    caller(NONE);
    MockVM.clearEvents();
    new Pool().set_token_paused(new pool.token_pause_arguments(VETH, true));
    const ev = MockVM.getEvents();
    let by = new Uint8Array(0);
    for (let i = 0; i < ev.length; i++) if (ev[i].name == "pool.token_paused_event") by = Protobuf.decode<pool.token_paused_event>(ev[i].data!, pool.token_paused_event.decode).by!;
    expect(by).toStrictEqual(GUARD);
  });
});

describe("RUN 5 AB-147: test gaps from mutation testing", () => {
  it("limits switched off with a window still stored: deposits and withdrawals leave that window alone", () => {
    setup(); owner();
    new Pool().set_limits(new pool.limits(5000, 0, 0));
    MockVM.commitTransaction();
    swapEth(E8); // opens a window
    const before = new Pool().get_limit_state(new pool.pair_arguments(VETH, VUSDT));
    expect(before.ref_a > 0).toBe(true);
    owner();
    new Pool().set_limits(new pool.limits(0, 0, 0));
    MockVM.commitTransaction();
    sign(LP); okCalls(2);
    new Pool().add_liquidity(new pool.add_liquidity_arguments(LP, VETH, VUSDT, 5 * E8, 20000 * E8, 0));
    MockVM.commitTransaction();
    const after = new Pool().get_limit_state(new pool.pair_arguments(VETH, VUSDT));
    expect(after.ref_a).toBe(before.ref_a, "limits off: the stored window is not rescaled");
    expect(after.ref_b).toBe(before.ref_b);
  });
  it("mulDiv: a result of exactly u64 max is fine; one more fails", () => {
    expect(mulDiv(u64.MAX_VALUE, 1, 1)).toBe(u64.MAX_VALUE);
    expect(mulDiv(u64.MAX_VALUE, 3, 3)).toBe(u64.MAX_VALUE);
    expect(() => { mulDiv(u64.MAX_VALUE, 2, 1); }).toThrow();
  });
  it("a handover with fees already off emits no fee settings event", () => {
    setup(); owner();
    new Pool().propose_owner(new pool.propose_owner_arguments(OTHER));
    MockVM.commitTransaction();
    sign(OTHER);
    MockVM.clearEvents();
    new Pool().accept_owner();
    const ev = MockVM.getEvents();
    let n = 0;
    for (let i = 0; i < ev.length; i++) if (ev[i].name == "pool.fee_settings_event") n++;
    expect(n).toBe(0);
  });
});
