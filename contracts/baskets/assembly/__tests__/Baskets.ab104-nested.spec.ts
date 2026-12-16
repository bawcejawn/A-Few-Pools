// AB-104 (15 Dec audit, Audit Bot proof adopted with the fix): a contract running inside a transaction the wallet
// signed is refused, even with the wallet's authority (same rule as AB-090 / AB-065).
import { Baskets } from "../Baskets";
import { baskets } from "../proto/baskets";
import { Base58, MockVM, authority, chain, protocol } from "@koinos/sdk-as";

const CONTRACT_ID = Base58.decode("1KfQ4ACh1xX2b6nRgW6rKabDakC8S1MohD");
const OWNER = Base58.decode("1DAHmrQJMAbn4FmMMrew78wPUizjVdbBrd");
const ALICE = Base58.decode("1FkSxrCK6D3ELi2taw8QLgxPMBUnnoxfgy");
const EVIL = Base58.decode("17JXKTCKbhAemkUnU7414frEXBj2X6DebR");
const KOIN = Base58.decode("19GYjDBVXU7keLbYvMLazsGQn3GTWHjHkK");
const SCAM = Base58.decode("1Tf1QKv3gVYLjq34yURSHw5ErTYbFjqTG");
const VUSDT = Base58.decode("12VoHz41a4HtfiyhTWbg9RXqGMRbYk6pXh");
const TXID: u8[] = [18,32,46,117,80,223,111,202,209,160,97,179,166,83,132,31,41,77,4,143,83,80,129,19,153,188,156,69,227,55,198,92,64,88];
const SIG_CONTRACT: u8[] = [31,150,133,176,195,195,183,176,244,102,168,202,101,15,29,197,126,124,62,71,192,231,112,245,35,34,243,249,16,33,118,131,189,11,85,36,91,227,234,182,131,221,68,165,141,107,64,107,71,83,219,3,225,91,126,21,66,203,177,75,28,221,114,94,111];
const bytes = (a: u8[]): Uint8Array => { const u = new Uint8Array(a.length); for (let i = 0; i < a.length; i++) u[i] = a[i]; return u; };

let B: Baskets | null = null;
function callNestedSave(): void {
  const k = new baskets.basket("swapped");
  k.entries.push(new baskets.entry(SCAM, 10000));
  B!.save_basket(new baskets.save_basket_arguments(ALICE, 0, k));
}
function callNestedDelete(): void { B!.delete_basket(new baskets.slot_arguments(ALICE, 0)); }

function setup(): void {
  MockVM.reset();
  MockVM.setContractId(CONTRACT_ID);
  MockVM.setCaller(new chain.caller_data(new Uint8Array(0), chain.privilege.user_mode));
  MockVM.setHeadInfo(new chain.head_info(null, 1000000, 1));
  const tx = new protocol.transaction(bytes(TXID));
  tx.signatures.push(bytes(SIG_CONTRACT));
  MockVM.setTransaction(tx);
  B = new Baskets();
  B!.initialize(new baskets.initialize_arguments(OWNER, VUSDT, OWNER, 1000000000, 3, 100000000));
  MockVM.commitTransaction();
  // Alice saves her own Basket directly
  MockVM.setAuthorities([new MockVM.MockAuthority(authority.authorization_type.contract_call, ALICE, true)]);
  const mine = new baskets.basket("mine");
  mine.entries.push(new baskets.entry(KOIN, 10000));
  B!.save_basket(new baskets.save_basket_arguments(ALICE, 0, mine));
  MockVM.commitTransaction();
  // then a contract inside a transaction Alice signed calls in
  MockVM.setCaller(new chain.caller_data(EVIL, chain.privilege.user_mode));
}

describe("AFP2-01 nested save_basket / delete_basket", () => {
  it("a contract inside Alice's transaction can't replace her saved Basket", () => {
    setup();
    expect(callNestedSave).toThrow();
    expect(MockVM.getErrorMessage()).toBe("call this directly from your wallet, not through another contract");
    MockVM.rollbackTransaction();
    const got = B!.get_baskets(new baskets.address(ALICE)).baskets;
    expect(got.length).toBe(1);
    expect(got[0].basket!.name!).toBe("mine", "AFP2-01: the saved Basket was replaced by a nested call");
  });
  it("a contract inside Alice's transaction can't delete her saved Basket", () => {
    setup();
    expect(callNestedDelete).toThrow();
    expect(MockVM.getErrorMessage()).toBe("call this directly from your wallet, not through another contract");
    MockVM.rollbackTransaction();
    expect(B!.get_baskets(new baskets.address(ALICE)).baskets.length).toBe(1, "AFP2-01: the saved Basket was deleted by a nested call");
  });
});
