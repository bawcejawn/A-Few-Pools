// RUN 6 fixes in pool v5: AB-211 (a new fee wallet or collector waits 24 hours), AB-213 (every Share lock ever named is
// refused as a destination, for good), AB-219 (the busy flag names the transaction), AB-101 (a pause that changes nothing
// emits nothing), and two test gaps from the RUN 6 mutation table (AB-040).
import { Arrays, Base58, MockVM, authority, chain, protocol, system_calls } from "@koinos/sdk-as";
import { Pool } from "../Pool";
import { pool } from "../proto/pool";

memory.grow(512);
const CONTRACT_ID = Base58.decode("1DQzuCcTKacbs9GGScRTU1Hc8BsyARTPqe");
const OWNER = Base58.decode("1DAHmrQJMAbn4FmMMrew78wPUizjVdbBrd");
const LP = Base58.decode("1FkSxrCK6D3ELi2taw8QLgxPMBUnnoxfgy");
const GUARD = Base58.decode("19dG7aZ6oTVCmTPrLWAd3tbKeyG4jk1bAC");
const OTHER = Base58.decode("1NsQbH5AhQXgtSNg1ejpFqTi2hmCWz1eQS");
const NEW_OWNER = Base58.decode("1N8iYrYEJdCVK1rhbqv3qZUzHcpoeKmFnj");
const BOT = Base58.decode("17sSArs9dkLDbDjt9Vj3vjKz3Uw3o7pvQJ");
const SL = Base58.decode("1KoxeNMCRjwYTmigXYrmmpXr7Gt3z7L4dL");
const SL2 = Base58.decode("14iGTHgHY9eoHBbwzABs64yuBw1aAAJD4U");
const VETH = Base58.decode("1Tf1QKv3gVYLjq34yURSHw5ErTYbFjqTG");
const VUSDT = Base58.decode("12VoHz41a4HtfiyhTWbg9RXqGMRbYk6pXh");
const E8: u64 = 100000000;
const T0: u64 = 1700000000000;
const DAY: u64 = 24 * 3600 * 1000;
const NONE = new Uint8Array(0);
const ANNOUNCE = "pool.fee_settings_announce_event";

function sign(a: Uint8Array): void { MockVM.setAuthorities([new MockVM.MockAuthority(authority.authorization_type.contract_call, a, true)]); }
function caller(c: Uint8Array): void { MockVM.setCaller(new chain.caller_data(c, chain.privilege.user_mode)); }
function at(ms: u64): void { MockVM.setHeadInfo(new chain.head_info(null, ms, 1)); }
function inTx(n: u8): void { const t = new protocol.transaction(new Uint8Array(34)); t.id![0] = 0x12; t.id![1] = 0x20; t.id![2] = n; MockVM.setTransaction(t); }
function okCalls(n: i32): void {
  const list: system_calls.exit_arguments[] = [];
  for (let i = 0; i < n; i++) list.push(new system_calls.exit_arguments(0, new chain.result(new Uint8Array(0))));
  MockVM.setCallContractResults(list);
}
function owner(): void { sign(OWNER); caller(NONE); }
function len(v: Uint8Array | null): i32 { return v ? v.length : 0; }
function refused(fn: () => void, msg: string): void {
  expect(fn).toThrow();
  expect(MockVM.getErrorMessage()).toBe(msg);
  MockVM.rollbackTransaction();
}
function sharesOf(a: Uint8Array): u64 { return new Pool().get_shares(new pool.shares_arguments(VETH, VUSDT, a)).value; }
function concat(a: Uint8Array, b: Uint8Array): Uint8Array { const o = new Uint8Array(a.length + b.length); o.set(a, 0); o.set(b, a.length); return o; }
function events(name: string): i32 { const ev = MockVM.getEvents(); let n = 0; for (let i = 0; i < ev.length; i++) if (ev[i].name == name) n++; return n; }
function names(name: string, a: Uint8Array): bool {
  const ev = MockVM.getEvents();
  for (let i = 0; i < ev.length; i++) if (ev[i].name == name) for (let k = 0; k < ev[i].impacted.length; k++) if (Arrays.equal(ev[i].impacted[k], a)) return true;
  return false;
}
function setup(): void {
  MockVM.reset();
  MockVM.setContractId(CONTRACT_ID);
  at(T0); inTx(1);
  caller(NONE);
  sign(CONTRACT_ID);
  new Pool().initialize(new pool.initialize_arguments(OWNER));
  owner();
  new Pool().create_pool(new pool.create_pool_arguments(VETH, VUSDT, 100));
  sign(LP); okCalls(2);
  new Pool().add_liquidity(new pool.add_liquidity_arguments(LP, VETH, VUSDT, 10 * E8, 30000 * E8, 0));
  sign(LP); okCalls(2);
  new Pool().swap(new pool.swap_arguments(LP, VETH, VUSDT, E8, 0));
  MockVM.commitTransaction();
}
function feesAre(to: Uint8Array): bool { const f = new Pool().get_fee_settings(); return len(f.fee_to) == 25 && Arrays.equal(f.fee_to!, to) && Arrays.equal(f.collector!, to); }
function waiting(): bool { return new Pool().get_pending_fee_settings().allowed_from > 0; }
function name(a: Uint8Array): void { owner(); new Pool().set_fee_settings(new pool.fee_settings(a, a)); MockVM.commitTransaction(); }
function accept(): void { new Pool().accept_fee_settings(); }

describe("AB-211: new fee settings wait 24 hours", () => {
  it("nothing changes at once: no claim to the new wallet by the owner or the new collector, delay on or off", () => {
    for (let on = 0; on < 2; on++) {
      setup(); owner();
      if (on) new Pool().enable_upgrade_delay();
      MockVM.commitTransaction(); MockVM.clearEvents();
      name(BOT);
      expect(len(new Pool().get_fee_settings().fee_to)).toBe(0);
      expect(events(ANNOUNCE)).toBe(1);
      expect(events("pool.fee_settings_event")).toBe(0);
      expect(names(ANNOUNCE, CONTRACT_ID) && names(ANNOUNCE, OWNER) && names(ANNOUNCE, BOT)).toBe(true);
      const w = new Pool().get_pending_fee_settings();
      expect(Arrays.equal(w.fee_to!, BOT) && Arrays.equal(w.collector!, BOT)).toBe(true);
      expect(w.allowed_from).toBe(T0 + DAY);
      expect(w.allowed_until).toBe(T0 + 8 * DAY);
      owner(); okCalls(2);
      refused(() => { new Pool().claim_owner_fees(new pool.claim_arguments(VETH, VUSDT, BOT)); }, "owner fees can only go to the owner or the fee wallet");
      sign(BOT); okCalls(2);
      refused(() => { new Pool().claim_owner_fees(new pool.claim_arguments(VETH, VUSDT, BOT)); }, "not authorized");
    }
  });
  it("accepted from exactly 24 hours to exactly 8 days, by the owner only, directly only, once", () => {
    setup(); name(BOT);
    owner(); at(T0 + DAY - 1);
    refused(accept, "the fee settings can take effect only 24 hours after they were named");
    at(T0 + 8 * DAY + 1);
    refused(accept, "the fee settings waited too long: name them again");
    at(T0 + DAY);
    sign(BOT); refused(accept, "not authorized by account");
    sign(OWNER); caller(OTHER); refused(accept, "owner actions must be called directly, not from another contract");
    owner(); accept();
    expect(feesAre(BOT)).toBe(true, "at 24 h");
    expect(waiting()).toBe(false);
    MockVM.rollbackTransaction();
    at(T0 + 8 * DAY); owner(); MockVM.clearEvents(); accept();
    expect(feesAre(BOT)).toBe(true, "at 8 days");
    expect(names("pool.fee_settings_event", CONTRACT_ID) && names("pool.fee_settings_event", OWNER) && names("pool.fee_settings_event", BOT)).toBe(true);
    MockVM.commitTransaction();
    refused(accept, "no fee settings are waiting");
    // legitimate use: the bot now claims to the fee wallet
    sign(BOT); okCalls(2);
    new Pool().claim_owner_fees(new pool.claim_arguments(VETH, VUSDT, OTHER));
    const p = new Pool().get_pool(new pool.pair_arguments(VETH, VUSDT));
    expect(p.owner_fees_a + p.owner_fees_b).toBe(0);
  });
  it("the settings in use keep working while new ones wait; naming again restarts the 24 hours", () => {
    setup(); name(BOT); at(T0 + DAY); owner(); accept(); MockVM.commitTransaction();
    name(OTHER);
    expect(feesAre(BOT)).toBe(true);
    sign(BOT); okCalls(2);
    new Pool().claim_owner_fees(new pool.claim_arguments(VETH, VUSDT, BOT));
    MockVM.commitTransaction();
    at(T0 + 2 * DAY - 1000); name(GUARD);
    at(T0 + 2 * DAY); owner();
    refused(accept, "the fee settings can take effect only 24 hours after they were named");
    at(T0 + 3 * DAY - 1000); owner(); accept();
    expect(feesAre(GUARD)).toBe(true);
  });
  it("switching off is instant and drops waiting settings; naming the ones in use drops them and changes nothing", () => {
    setup(); name(BOT); at(T0 + DAY); owner(); accept(); MockVM.commitTransaction();
    name(OTHER); MockVM.clearEvents();
    name(BOT);
    expect(feesAre(BOT)).toBe(true);
    expect(waiting()).toBe(false);
    expect(events(ANNOUNCE)).toBe(1);
    expect(events("pool.fee_settings_event")).toBe(0);
    name(OTHER); MockVM.clearEvents(); owner();
    new Pool().set_fee_settings(new pool.fee_settings(NONE, NONE));
    expect(len(new Pool().get_fee_settings().fee_to) + len(new Pool().get_fee_settings().collector)).toBe(0);
    expect(waiting()).toBe(false);
    expect(events(ANNOUNCE)).toBe(1);
    expect(events("pool.fee_settings_event")).toBe(1);
  });
  it("an owner handover drops waiting settings, so the old owner's wallet never switches on", () => {
    setup(); name(OTHER); owner();
    new Pool().propose_owner(new pool.propose_owner_arguments(NEW_OWNER));
    MockVM.clearEvents(); sign(NEW_OWNER); new Pool().accept_owner(); MockVM.commitTransaction();
    expect(waiting()).toBe(false);
    expect(names(ANNOUNCE, OWNER) && names(ANNOUNCE, NEW_OWNER)).toBe(true);
    at(T0 + DAY); sign(NEW_OWNER);
    refused(accept, "no fee settings are waiting");
  });
});

function unusedLock(a: Uint8Array): void { // every way to send something to a Share lock address
  G = a;
  sign(LP); caller(NONE); okCalls(2);
  refused(() => { new Pool().swap(new pool.swap_arguments(LP, VETH, VUSDT, E8, 0, G)); }, "receiver can not be a Share lock (now or earlier): it could never give this back");
  okCalls(2);
  refused(() => { new Pool().swap_exact_out(new pool.swap_exact_out_arguments(LP, VETH, VUSDT, E8, 10 * E8, G)); }, "receiver can not be a Share lock (now or earlier): it could never give this back");
  expect(() => { new Pool().add_liquidity(new pool.add_liquidity_arguments(LP, VETH, VUSDT, E8, 3000 * E8, 0, G)); }).toThrow(); MockVM.rollbackTransaction();
  expect(() => { new Pool().transfer_shares(new pool.transfer_shares_arguments(LP, G, VETH, VUSDT, 1000)); }).toThrow(); MockVM.rollbackTransaction();
  refused(() => { new Pool().claim_balance(new pool.claim_balance_arguments(VETH, LP, G)); }, "to can not be a Share lock (now or earlier): it could never give this back");
  owner();
  refused(() => { new Pool().set_fee_settings(new pool.fee_settings(G, BOT)); }, "fee_to can not be a Share lock (now or earlier): it could never give this back");
}
let G: Uint8Array = NONE;

describe("AB-213: a Share lock is never a destination, for good", () => {
  it("named, replaced, switched off, waiting, dropped by a handover: always refused", () => {
    setup(); owner();
    new Pool().set_share_lock(new pool.address(SL)); MockVM.commitTransaction();
    unusedLock(SL);
    owner(); new Pool().set_share_lock(new pool.address(SL2)); MockVM.commitTransaction();
    unusedLock(SL); unusedLock(SL2);
    owner(); new Pool().set_share_lock(new pool.address(NONE)); MockVM.commitTransaction();
    unusedLock(SL); unusedLock(SL2);
    setup(); owner();
    new Pool().enable_upgrade_delay(); new Pool().set_share_lock(new pool.address(SL)); MockVM.commitTransaction();
    expect(len(new Pool().get_share_lock().value)).toBe(0, "still waiting");
    unusedLock(SL);
    owner(); new Pool().propose_owner(new pool.propose_owner_arguments(NEW_OWNER)); sign(NEW_OWNER); new Pool().accept_owner(); MockVM.commitTransaction();
    sign(LP);
    expect(() => { new Pool().transfer_shares(new pool.transfer_shares_arguments(LP, SL, VETH, VUSDT, 1000)); }).toThrow();
  });
  it("legitimate use: other destinations, the account itself, and naming an earlier Share lock again still work", () => {
    setup(); owner();
    new Pool().set_share_lock(new pool.address(SL)); new Pool().set_share_lock(new pool.address(NONE)); new Pool().set_share_lock(new pool.address(SL));
    // even a wallet that was named by mistake keeps its own trades, deposits and withdrawals
    new Pool().set_share_lock(new pool.address(LP)); new Pool().set_share_lock(new pool.address(SL)); MockVM.commitTransaction();
    sign(LP); okCalls(2);
    expect(new Pool().swap(new pool.swap_arguments(LP, VETH, VUSDT, E8, 0, LP)).value > 0).toBe(true);
    okCalls(2); new Pool().add_liquidity(new pool.add_liquidity_arguments(LP, VETH, VUSDT, E8, 3000 * E8, 0, LP));
    okCalls(2); expect(new Pool().swap(new pool.swap_arguments(LP, VETH, VUSDT, E8, 0, OTHER)).value > 0).toBe(true);
    new Pool().transfer_shares(new pool.transfer_shares_arguments(LP, OTHER, VETH, VUSDT, 1000));
    okCalls(2); new Pool().remove_liquidity(new pool.remove_liquidity_arguments(LP, VETH, VUSDT, 1000, 0, 0));
    // what exit_liquidity held back is still claimed to the wallet itself
    okCalls(1); new Pool().exit_liquidity(new pool.exit_liquidity_arguments(LP, VETH, VUSDT, 100000, 0, 0, VETH));
    expect(new Pool().get_claimable(new pool.claimable_arguments(VETH, LP)).value > 0).toBe(true);
    okCalls(1); new Pool().claim_balance(new pool.claim_balance_arguments(VETH, LP, LP));
    expect(new Pool().get_claimable(new pool.claimable_arguments(VETH, LP)).value).toBe(0);
  });
  it("the owner and the fee wallet can't be named as the Share lock; a fee wallet named as one while it waits is refused", () => {
    setup(); owner();
    refused(() => { new Pool().set_share_lock(new pool.address(OWNER)); }, "the Share lock can not be the owner or the fee wallet");
    name(BOT); owner(); new Pool().set_share_lock(new pool.address(BOT)); MockVM.commitTransaction();
    at(T0 + DAY); owner();
    refused(accept, "fee_to can not be a Share lock (now or earlier): it could never give this back");
    setup(); name(BOT); at(T0 + DAY); owner(); accept(); MockVM.commitTransaction();
    refused(() => { new Pool().set_share_lock(new pool.address(BOT)); }, "the Share lock can not be the owner or the fee wallet");
  });
});

describe("AB-219: the busy flag names the transaction", () => {
  it("held by this transaction: refused; left by another transaction of the SAME block: taken over", () => {
    setup(); inTx(9);
    const mine = new Pool()._lockToken();
    inTx(10);
    expect(new Pool()._lockToken() != mine).toBe(true, "two transactions of one block differ");
    new Pool().lock.put(new pool.uint64(mine)); MockVM.commitTransaction();
    sign(LP); okCalls(2);
    expect(new Pool().swap(new pool.swap_arguments(LP, VETH, VUSDT, E8, 0)).value > 0).toBe(true);
    expect(new Pool().lock.get()!.value).toBe(0, "released");
    MockVM.rollbackTransaction();
    inTx(9); MockVM.commitTransaction();
    sign(LP); okCalls(2);
    refused(() => { new Pool().swap(new pool.swap_arguments(LP, VETH, VUSDT, E8, 0)); }, "reentrancy");
    // taking it writes this transaction's own value and a second take is refused until it is released (the test VM can't
    // run a token that calls back, so the two halves are called directly)
    inTx(11); const c = new Pool(); c.lock.put(new pool.uint64(0)); MockVM.commitTransaction();
    c._enter(); expect(c.lock.get()!.value).toBe(c._lockToken(), "held while the token runs");
    MockVM.commitTransaction();
    refused(() => { new Pool()._enter(); }, "reentrancy");
    new Pool()._exit(); new Pool()._enter(); expect(new Pool().lock.get()!.value).toBe(new Pool()._lockToken(), "free again after release");
    inTx(9); new Pool().lock.put(new pool.uint64(mine)); MockVM.commitTransaction();
    // a later block does not open it to the same transaction either
    at(T0 + 3000);
    refused(() => { new Pool().remove_liquidity(new pool.remove_liquidity_arguments(LP, VETH, VUSDT, 1000, 0, 0)); }, "reentrancy");
  });
});

describe("AB-213: a Share lock can always give shares back", () => {
  it("unlock pays a provider who was named as Share lock himself: in use, replaced, cleared, or only waiting", () => {
    for (let k = 0; k < 4; k++) {
      setup(); owner();
      new Pool().set_share_lock(new pool.address(SL));
      if (k == 3) new Pool().enable_upgrade_delay();
      new Pool().shares.put(concat(new Pool()._key(VETH, VUSDT), SL), new pool.uint64(5000)); // what lock() moved there
      new Pool().set_share_lock(new pool.address(LP));
      if (k == 1) new Pool().set_share_lock(new pool.address(SL2));
      if (k == 2) new Pool().set_share_lock(new pool.address(NONE));
      MockVM.commitTransaction();
      const before = sharesOf(LP);
      caller(SL); sign(SL);
      new Pool().transfer_shares(new pool.transfer_shares_arguments(SL, LP, VETH, VUSDT, 5000));
      expect(sharesOf(LP)).toBe(before + 5000);
      expect(sharesOf(SL)).toBe(0);
    }
  });
  it("only the Share lock contract itself: being on the list lifts no rule for a wallet", () => {
    setup(); owner();
    new Pool().set_share_lock(new pool.address(LP)); new Pool().set_share_lock(new pool.address(SL2)); new Pool().set_share_lock(new pool.address(SL));
    MockVM.commitTransaction();
    // LP is on the list. The Share lock in use still may not take LP's shares without LP's own lock call (AB-115)
    sign(LP); caller(SL);
    refused(() => { new Pool().transfer_shares(new pool.transfer_shares_arguments(LP, SL, VETH, VUSDT, 1000)); }, "the Share lock can move only the shares of your own lock call");
    sign(LP); caller(NONE);
    refused(() => { new Pool().transfer_shares(new pool.transfer_shares_arguments(LP, SL, VETH, VUSDT, 1000)); }, "lock shares with the Share lock's lock(), never by sending them to it");
    refused(() => { new Pool().transfer_shares(new pool.transfer_shares_arguments(LP, SL2, VETH, VUSDT, 1000)); }, "to can not be a Share lock (now or earlier): it could never give this back");
    // and a contract that never was a Share lock gets no exception
    new Pool().shares.put(concat(new Pool()._key(VETH, VUSDT), OTHER), new pool.uint64(5000)); MockVM.commitTransaction();
    sign(OTHER); caller(OTHER);
    refused(() => { new Pool().transfer_shares(new pool.transfer_shares_arguments(OTHER, SL2, VETH, VUSDT, 1000)); }, "to can not be a Share lock (now or earlier): it could never give this back");
  });
});

describe("AB-101: a pause or resume that changes nothing emits nothing", () => {
  it("platform and token pause", () => {
    setup(); owner(); new Pool().set_guardian(new pool.address(GUARD)); MockVM.clearEvents();
    new Pool().set_paused(new pool.bool_value(false)); new Pool().set_token_paused(new pool.token_pause_arguments(VETH, false));
    expect(events("pool.paused_event") + events("pool.token_paused_event")).toBe(0);
    sign(GUARD);
    for (let i = 0; i < 3; i++) { new Pool().set_paused(new pool.bool_value(true)); new Pool().set_token_paused(new pool.token_pause_arguments(VETH, true)); }
    expect(events("pool.paused_event")).toBe(1);
    expect(events("pool.token_paused_event")).toBe(1);
    expect(new Pool().get_paused().value && new Pool().get_token_paused(new pool.token_arguments(VETH)).value).toBe(true);
    owner(); new Pool().set_paused(new pool.bool_value(false)); new Pool().set_paused(new pool.bool_value(false));
    expect(events("pool.paused_event")).toBe(2);
    // who may do it is still checked first
    MockVM.commitTransaction(); sign(OTHER);
    refused(() => { new Pool().set_paused(new pool.bool_value(false)); }, "only the owner can resume");
  });
});

describe("AB-040: RUN 6 test gaps", () => {
  it("a first deposit worth exactly the locked minimum is refused for that reason", () => {
    MockVM.reset(); MockVM.setContractId(CONTRACT_ID); at(T0); inTx(1); caller(NONE); sign(CONTRACT_ID);
    new Pool().initialize(new pool.initialize_arguments(OWNER)); owner();
    new Pool().create_pool(new pool.create_pool_arguments(VETH, VUSDT, 100)); MockVM.commitTransaction();
    sign(LP); okCalls(2);
    refused(() => { new Pool().add_liquidity(new pool.add_liquidity_arguments(LP, VETH, VUSDT, 1000, 1000, 0)); }, "first deposit too small");
  });
  it("proposing the wallet that is already the owner is refused", () => {
    setup(); owner();
    refused(() => { new Pool().propose_owner(new pool.propose_owner_arguments(OWNER)); }, "that address is already the owner");
    expect(len(new Pool().get_pending_owner().value)).toBe(0);
  });
});
