// v3: two-step owner handover (propose_owner by the owner, accept_owner signed by the proposed address).
// Expected failures are each in their own `it` (a failed call inside toThrow leaves storage as it was at the last
// commitTransaction).
import { Base58, MockVM, Arrays, authority, chain, system_calls } from "@koinos/sdk-as";
import { Pool } from "../Pool";
import { pool } from "../proto/pool";
import { feesOn } from "./fee-helpers";
import { upArgs, withUpload } from "./upgrade-helpers";

const CONTRACT_ID = Base58.decode("1DQzuCcTKacbs9GGScRTU1Hc8BsyARTPqe");
const OWNER = Base58.decode("1DAHmrQJMAbn4FmMMrew78wPUizjVdbBrd");
const NEW_OWNER = Base58.decode("1FkSxrCK6D3ELi2taw8QLgxPMBUnnoxfgy");
const OTHER = Base58.decode("19dG7aZ6oTVCmTPrLWAd3tbKeyG4jk1bAC");
const VETH = Base58.decode("1Tf1QKv3gVYLjq34yURSHw5ErTYbFjqTG");
const VUSDT = Base58.decode("12VoHz41a4HtfiyhTWbg9RXqGMRbYk6pXh");
const EMPTY = new Uint8Array(0);
const BOT = Base58.decode("1N8iYrYEJdCVK1rhbqv3qZUzHcpoeKmFnj");
const E8: u64 = 100000000;

function okCalls(n: i32): void {
  const r = new system_calls.exit_arguments(0, new chain.result(new Uint8Array(0)));
  const list: system_calls.exit_arguments[] = [];
  for (let i = 0; i < n; i++) list.push(r);
  MockVM.setCallContractResults(list);
}

function authorize(accounts: Uint8Array[]): void {
  const auths: MockVM.MockAuthority[] = [];
  for (let i = 0; i < accounts.length; i++) auths.push(new MockVM.MockAuthority(authority.authorization_type.contract_call, accounts[i], true));
  MockVM.setAuthorities(auths);
}
function setup(): Pool {
  const p = new Pool();
  authorize([CONTRACT_ID]);
  p.initialize(new pool.initialize_arguments(OWNER));
  return p;
}
function pending(p: Pool): Uint8Array {
  const v = p.get_pending_owner().value;
  return v ? v! : EMPTY;
}
function proposeNew(p: Pool): void {
  authorize([OWNER]);
  p.propose_owner(new pool.propose_owner_arguments(NEW_OWNER));
}

describe("Pool v3 owner handover", () => {
  beforeEach(() => {
    MockVM.reset();
    MockVM.setContractId(CONTRACT_ID);
    MockVM.setHeadInfo(new chain.head_info(null, 1700000000000, 1));
    MockVM.setCaller(new chain.caller_data(new Uint8Array(0), chain.privilege.user_mode));
  });

  it("propose then accept moves the owner; the proposal is cleared", () => {
    const p = setup();
    expect(pending(p).length).toBe(0, "no proposal at first");
    proposeNew(p);
    expect(Arrays.equal(pending(p), NEW_OWNER)).toBe(true, "NEW_OWNER is pending");
    expect(Arrays.equal(p.get_owner().value!, OWNER)).toBe(true, "a proposal alone changes nothing");
    authorize([NEW_OWNER]);
    p.accept_owner();
    expect(Arrays.equal(p.get_owner().value!, NEW_OWNER)).toBe(true, "NEW_OWNER is the owner");
    expect(pending(p).length).toBe(0, "proposal cleared after accept");
  });

  it("the new owner can pause and cancel an upgrade; accepting cancels an announced upgrade", () => {
    const p = setup();
    authorize([OWNER]);
    p.announce_upgrade(upArgs());
    expect(p.get_upgrade().announced_at > 0).toBe(true, "announced by the old owner");
    proposeNew(p);
    authorize([NEW_OWNER]);
    p.accept_owner();
    expect(p.get_upgrade().announced_at).toBe(0, "the old owner's announcement does not survive the handover");
    p.set_paused(new pool.bool_value(true));
    expect(p.get_paused().value).toBe(true, "new owner paused");
    p.announce_upgrade(upArgs());
    p.cancel_upgrade();
    expect(p.get_upgrade().announced_at).toBe(0, "new owner cancelled its upgrade");
    p.create_pool(new pool.create_pool_arguments(VETH, VUSDT, 30));
    expect(p.get_pool(new pool.pair_arguments(VETH, VUSDT)).exists).toBe(true, "new owner can use owner functions");
  });

  it("proposing the empty address cancels; a new proposal replaces the old one", () => {
    const p = setup();
    proposeNew(p);
    authorize([OWNER]);
    p.propose_owner(new pool.propose_owner_arguments(EMPTY));
    expect(pending(p).length).toBe(0, "cancelled");
    p.propose_owner(new pool.propose_owner_arguments(OTHER));
    expect(Arrays.equal(pending(p), OTHER)).toBe(true, "replaced");
  });

  it("refuses a proposal from a non-owner", () => {
    setup();
    MockVM.commitTransaction();
    expect(() => {
      const p2 = new Pool();
      authorize([OTHER]);
      p2.propose_owner(new pool.propose_owner_arguments(OTHER));
    }).toThrow("a stranger must not propose an owner");
  });

  it("refuses the pending owner proposing (it is not the owner yet)", () => {
    proposeNew(setup());
    MockVM.commitTransaction();
    expect(() => {
      const p2 = new Pool();
      authorize([NEW_OWNER]);
      p2.propose_owner(new pool.propose_owner_arguments(OTHER));
    }).toThrow("only the owner proposes");
  });

  it("refuses accept from the wrong address", () => {
    proposeNew(setup());
    MockVM.commitTransaction();
    expect(() => {
      const p2 = new Pool();
      authorize([OTHER]);
      p2.accept_owner();
    }).toThrow("only the proposed address may accept");
  });

  it("refuses accept by the old owner", () => {
    proposeNew(setup());
    MockVM.commitTransaction();
    expect(() => {
      const p2 = new Pool();
      authorize([OWNER]);
      p2.accept_owner();
    }).toThrow("the old owner can not accept for the new one");
  });

  it("refuses accept after the proposal was cancelled", () => {
    const p = setup();
    proposeNew(p);
    authorize([OWNER]);
    p.propose_owner(new pool.propose_owner_arguments(EMPTY));
    MockVM.commitTransaction();
    expect(() => {
      const p2 = new Pool();
      authorize([NEW_OWNER]);
      p2.accept_owner();
    }).toThrow("a cancelled proposal can not be accepted");
  });

  it("refuses accept with nothing proposed", () => {
    setup();
    MockVM.commitTransaction();
    expect(() => {
      const p2 = new Pool();
      authorize([NEW_OWNER]);
      p2.accept_owner();
    }).toThrow("nothing to accept");
  });

  it("refuses accept from inside another contract (AB-021)", () => {
    proposeNew(setup());
    MockVM.commitTransaction();
    expect(() => {
      const p2 = new Pool();
      authorize([NEW_OWNER]);
      MockVM.setCaller(new chain.caller_data(OTHER, chain.privilege.user_mode));
      p2.accept_owner();
    }).toThrow("accept must be a direct call");
  });

  it("refuses the pool contract itself as owner", () => {
    setup();
    MockVM.commitTransaction();
    expect(() => {
      const p2 = new Pool();
      authorize([OWNER]);
      p2.propose_owner(new pool.propose_owner_arguments(CONTRACT_ID));
    }).toThrow("the contract key must never become the owner");
  });

  it("refuses a malformed address", () => {
    setup();
    MockVM.commitTransaction();
    expect(() => {
      const p2 = new Pool();
      authorize([OWNER]);
      p2.propose_owner(new pool.propose_owner_arguments(new Uint8Array(3)));
    }).toThrow("invalid owner");
  });

  it("after the handover the old owner has no owner rights: pause", () => {
    const p = setup();
    proposeNew(p);
    authorize([NEW_OWNER]);
    p.accept_owner();
    MockVM.commitTransaction();
    expect(() => {
      const p2 = new Pool();
      authorize([OWNER]);
      p2.set_paused(new pool.bool_value(true));
    }).toThrow("old owner must not pause");
  });

  it("after the handover the old owner has no owner rights: announce upgrade", () => {
    const p = setup();
    proposeNew(p);
    authorize([NEW_OWNER]);
    p.accept_owner();
    MockVM.commitTransaction();
    expect(() => {
      const p2 = new Pool();
      authorize([OWNER]);
      p2.announce_upgrade(upArgs());
    }).toThrow("old owner must not announce an upgrade");
  });

  it("after the handover the old owner has no owner rights: propose itself back", () => {
    const p = setup();
    proposeNew(p);
    authorize([NEW_OWNER]);
    p.accept_owner();
    MockVM.commitTransaction();
    expect(() => {
      const p2 = new Pool();
      authorize([OWNER]);
      p2.propose_owner(new pool.propose_owner_arguments(OWNER));
    }).toThrow("old owner must not take the pool back");
  });
  it("the handover switches the old owner's fee collector off", () => {
    const p = setup();
    authorize([OWNER]);
    feesOn(p, new pool.fee_settings(BOT, BOT));
    proposeNew(p);
    authorize([NEW_OWNER]);
    p.accept_owner();
    const f = p.get_fee_settings();
    expect(!f.collector || f.collector!.length == 0).toBe(true, "collector cleared");
    expect(!f.fee_to || f.fee_to!.length == 0).toBe(true, "fee_to cleared");
  });

  it("after the handover the old owner's collector can not claim fees", () => {
    const p = setup();
    authorize([OWNER]);
    feesOn(p, new pool.fee_settings(BOT, BOT));
    p.create_pool(new pool.create_pool_arguments(VETH, VUSDT, 300));
    authorize([OTHER]);
    okCalls(2);
    p.add_liquidity(new pool.add_liquidity_arguments(OTHER, VETH, VUSDT, 100 * E8, 300000 * E8, 0));
    okCalls(2);
    p.swap(new pool.swap_arguments(OTHER, VUSDT, VETH, 3000 * E8, 0, new Uint8Array(0)));
    proposeNew(p);
    authorize([NEW_OWNER]);
    p.accept_owner();
    MockVM.commitTransaction();
    expect(() => {
      const p2 = new Pool();
      authorize([BOT]);
      okCalls(2);
      p2.claim_owner_fees(new pool.claim_arguments(VETH, VUSDT, BOT));
    }).toThrow("the old owner's bot must not claim after the handover");
  });

  it("refuses an address that is not a normal wallet address (does not start with 1)", () => {
    setup();
    MockVM.commitTransaction();
    expect(() => {
      const p2 = new Pool();
      authorize([OWNER]);
      const bad = new Uint8Array(25); bad[0] = 5;
      p2.propose_owner(new pool.propose_owner_arguments(bad));
    }).toThrow("invalid owner");
  });
});
