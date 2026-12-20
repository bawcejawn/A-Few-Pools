// Audit review (contracts), A-Few-Pools 77b1bd6, brought in with its fix (pool v5, audit 2026-12-09 AB-067).
//
// RC-05 (AB-047 contract side): Baskets and Votes name [contract, owner] as impacted on every upgrade event
// (Baskets.ts:207-209, Votes.ts:173-175). The pool's announce_upgrade, cancel_upgrade, accept_owner and the
// upload-consumed event in authorize use an EMPTY impacted list (Pool.ts:436, 614, 626, 667), and the event an
// accepted upload emits is identical to a manual cancel (0,0,0,true), so a history watcher can't tell them apart.
// Asserts the SAFE behaviour: announce_upgrade's event names the pool and the owner. Failed on v4; passes on v5.
import { Base58, MockVM, authority, chain } from "@koinos/sdk-as";
import { Pool } from "../Pool";
import { pool } from "../proto/pool";
import { upArgs, withUpload } from "./upgrade-helpers";

const CONTRACT_ID = Base58.decode("1DQzuCcTKacbs9GGScRTU1Hc8BsyARTPqe");
const OWNER = Base58.decode("1DAHmrQJMAbn4FmMMrew78wPUizjVdbBrd");
const NEXT = Base58.decode("19dG7aZ6oTVCmTPrLWAd3tbKeyG4jk1bAC");

function authorize(a: Uint8Array): void {
  const l: MockVM.MockAuthority[] = [];
  l.push(new MockVM.MockAuthority(authority.authorization_type.contract_call, a, true));
  MockVM.setAuthorities(l);
}
function has(list: Uint8Array[], a: Uint8Array): bool {
  for (let i = 0; i < list.length; i++) if (Base58.encode(list[i]) == Base58.encode(a)) return true;
  return false;
}

describe("RC-05: pool upgrade events must name the pool and the owner", () => {
  beforeEach(() => {
    MockVM.reset();
    MockVM.setContractId(CONTRACT_ID);
    MockVM.setHeadInfo(new chain.head_info(null, 1700000000000, 1));
    MockVM.setCaller(new chain.caller_data(new Uint8Array(0), chain.privilege.user_mode));
  });

  it("rc-05: announce_upgrade's event is indexed under the pool and the owner", () => {
    const p = new Pool();
    authorize(CONTRACT_ID);
    p.initialize(new pool.initialize_arguments(OWNER));
    authorize(OWNER);
    p.announce_upgrade(upArgs());
    const ev = MockVM.getEvents();
    let found = false;
    for (let i = 0; i < ev.length; i++) {
      if (ev[i].name == "pool.upgrade_event") {
        found = true;
        expect(has(ev[i].impacted, CONTRACT_ID) && has(ev[i].impacted, OWNER)).toBe(true, "rc-05: pool.upgrade_event has no impacted addresses");
      }
    }
    expect(found).toBe(true);
  });

  it("rc-05: cancel_upgrade's event is indexed under the pool and the owner too", () => {
    const p = new Pool();
    authorize(CONTRACT_ID);
    p.initialize(new pool.initialize_arguments(OWNER));
    authorize(OWNER);
    p.announce_upgrade(upArgs());
    authorize(OWNER);
    p.cancel_upgrade();
    const ev = MockVM.getEvents();
    let n = 0;
    for (let i = 0; i < ev.length; i++) {
      if (ev[i].name == "pool.upgrade_event") {
        n++;
        expect(has(ev[i].impacted, CONTRACT_ID) && has(ev[i].impacted, OWNER)).toBe(true, "every pool.upgrade_event names the pool and the owner");
      }
    }
    expect(n).toBe(2);
  });

  it("rc-05: switching the upgrade delay on is indexed under the pool and the owner", () => {
    const p = new Pool();
    authorize(CONTRACT_ID);
    p.initialize(new pool.initialize_arguments(OWNER));
    authorize(OWNER);
    p.enable_upgrade_delay();
    const ev = MockVM.getEvents();
    let n = 0;
    for (let i = 0; i < ev.length; i++) {
      if (ev[i].name == "pool.upgrade_delay_event") {
        n++;
        expect(has(ev[i].impacted, CONTRACT_ID) && has(ev[i].impacted, OWNER)).toBe(true, "the delay event names the pool and the owner");
      }
    }
    expect(n).toBe(1);
  });

  it("rc-05: an owner change that cancels an open announcement names the pool, the old owner and the new one", () => {
    const p = new Pool();
    authorize(CONTRACT_ID);
    p.initialize(new pool.initialize_arguments(OWNER));
    authorize(OWNER);
    p.announce_upgrade(upArgs());
    authorize(OWNER);
    p.propose_owner(new pool.propose_owner_arguments(NEXT));
    authorize(NEXT);
    p.accept_owner();
    const ev = MockVM.getEvents();
    let n = 0;
    for (let i = 0; i < ev.length; i++) {
      if (ev[i].name == "pool.upgrade_event") {
        n++;
        expect(has(ev[i].impacted, CONTRACT_ID) && has(ev[i].impacted, OWNER)).toBe(true, "names the pool and the owner");
        if (n == 2) expect(has(ev[i].impacted, NEXT)).toBe(true, "the cancel names the new owner too");
      }
    }
    expect(n).toBe(2);
  });
});
