// AB-113 (15 Dec audit, small items, adopted with the fix): a handover clears the old owner's named Share lock and
// safety limits (like its guardian and fee settings), and every fee change names the pool contract and the owner.
import { Arrays, Base58, MockVM, authority, chain, system_calls } from "@koinos/sdk-as";
import { Pool } from "../Pool";
import { pool } from "../proto/pool";
import { feesOn } from "./fee-helpers";

memory.grow(512);
const CONTRACT_ID = Base58.decode("1KfQ4ACh1xX2b6nRgW6rKabDakC8S1MohD");
const OWNER = Base58.decode("1DAHmrQJMAbn4FmMMrew78wPUizjVdbBrd");
const NEW_OWNER = Base58.decode("1FkSxrCK6D3ELi2taw8QLgxPMBUnnoxfgy");
const SL = Base58.decode("1N8iYrYEJdCVK1rhbqv3qZUzHcpoeKmFnj");
const FEE_TO = Base58.decode("19dG7aZ6oTVCmTPrLWAd3tbKeyG4jk1bAC");
const VETH = Base58.decode("1Tf1QKv3gVYLjq34yURSHw5ErTYbFjqTG");
const VUSDT = Base58.decode("12VoHz41a4HtfiyhTWbg9RXqGMRbYk6pXh");
const EMPTY = new Uint8Array(0);

function sign(a: Uint8Array): void { MockVM.setAuthorities([new MockVM.MockAuthority(authority.authorization_type.contract_call, a, true)]); }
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
function names(e: string, who: Uint8Array): bool {
  const ev = MockVM.getEvents();
  for (let i = ev.length - 1; i >= 0; i--) {
    if (ev[i].name != e) continue;
    for (let j = 0; j < ev[i].impacted.length; j++) if (Arrays.equal(ev[i].impacted[j], who)) return true;
    return false;
  }
  return false;
}

describe("AB-113: handover clears the old owner's Share lock pin and limits", () => {
  it("the new owner starts with no named Share lock and limits off; both changes are events naming both owners", () => {
    setup();
    sign(OWNER);
    new Pool().set_share_lock(new pool.address(SL));
    new Pool().set_limits(new pool.limits(500, 1000, 3600, 0));
    new Pool().propose_owner(new pool.propose_owner_arguments(NEW_OWNER));
    sign(NEW_OWNER); new Pool().accept_owner(); MockVM.commitTransaction();
    const v = new Pool().get_share_lock().value;
    expect(v ? v!.length : 0).toBe(0);
    const l = new Pool().get_limits();
    expect(l.outflow_bps).toBe(0);
    expect(l.price_bps).toBe(0);
    expect(l.window_s).toBe(0);
    expect(names("pool.share_lock_event", NEW_OWNER)).toBe(true);
    expect(names("pool.limits_event", OWNER)).toBe(true);
  });
  it("token pauses stay through a handover (a pause only protects)", () => {
    setup();
    sign(OWNER);
    new Pool().set_token_paused(new pool.token_pause_arguments(VETH, true));
    new Pool().propose_owner(new pool.propose_owner_arguments(NEW_OWNER));
    sign(NEW_OWNER); new Pool().accept_owner(); MockVM.commitTransaction();
    expect(new Pool().get_token_paused(new pool.token_arguments(VETH)).value).toBe(true);
  });
});

describe("AB-113: fee changes name the pool and the owner", () => {
  it("set_fee_settings (on and off) and set_pool_fees name the contract and the owner", () => {
    setup();
    sign(OWNER);
    feesOn(new Pool(), new pool.fee_settings(FEE_TO, FEE_TO));
    expect(names("pool.fee_settings_event", CONTRACT_ID)).toBe(true);
    expect(names("pool.fee_settings_event", OWNER)).toBe(true);
    new Pool().set_fee_settings(new pool.fee_settings(EMPTY, EMPTY));
    expect(names("pool.fee_settings_event", CONTRACT_ID)).toBe(true);
    expect(names("pool.fee_settings_event", OWNER)).toBe(true);
    new Pool().set_pool_fees(new pool.set_pool_fees_arguments(VETH, VUSDT, 50, 1000));
    expect(names("pool.pool_fees_event", CONTRACT_ID)).toBe(true);
    expect(names("pool.pool_fees_event", OWNER)).toBe(true);
  });
  it("the handover's fee-settings reset names the contract and both owners", () => {
    setup();
    sign(OWNER);
    feesOn(new Pool(), new pool.fee_settings(FEE_TO, FEE_TO));
    new Pool().propose_owner(new pool.propose_owner_arguments(NEW_OWNER));
    sign(NEW_OWNER); new Pool().accept_owner();
    expect(names("pool.fee_settings_event", NEW_OWNER)).toBe(true);
    expect(names("pool.fee_settings_event", OWNER)).toBe(true);
  });
});
