// The token answers one request_sponsor call reads (red team 2026-12-22): this contract's balance, the payment, the
// balance again, and the request fee if there is one. Shared by the specs.
import { Arrays, MockVM, Protobuf, chain, system_calls } from "@koinos/sdk-as";
import { baskets } from "../proto/baskets";

export const HELD_BEFORE: u64 = 7; // not 0: the contract may hold other sponsors' payments

export function ok(): system_calls.exit_arguments { return new system_calls.exit_arguments(0, new chain.result(new Uint8Array(0))); }
export function refusal(): system_calls.exit_arguments { return new system_calls.exit_arguments(1, new chain.result(new Uint8Array(0), new chain.error_data("refused"))); }
export function balance(v: u64): system_calls.exit_arguments {
  return new system_calls.exit_arguments(0, new chain.result(Protobuf.encode(new baskets.uint64(v), baskets.uint64.encode)));
}
// a token that delivers `pay` in full; hasFee: a request fee is paid too
export function payCalls(pay: u64, hasFee: bool = true): void {
  const list = [balance(HELD_BEFORE), ok(), balance(HELD_BEFORE + pay)];
  if (hasFee) list.push(ok());
  MockVM.setCallContractResults(list);
}
// the same for a payout (approve, refuse, withdraw): balance, transfer, balance, and exactly `pay` leaves
export function payOutCalls(pay: u64): void {
  MockVM.setCallContractResults([balance(HELD_BEFORE + pay), ok(), balance(HELD_BEFORE)]);
}
// the transfers among the token calls made so far (balance reads left out)
export function transfers(): system_calls.call_arguments[] {
  const all = MockVM.getCallContractArguments(), out: system_calls.call_arguments[] = [];
  for (let i = 0; i < all.length; i++) if (all[i].entry_point == 0x27f576ca) out.push(all[i]);
  return out;
}
// how many of the calls made so far are not a transfer or a balance read on `token`: a contract must make none
export function strangeCalls(token: Uint8Array): i32 {
  const all = MockVM.getCallContractArguments(); let n = 0;
  for (let i = 0; i < all.length; i++) {
    const e = all[i].entry_point;
    if (!Arrays.equal(all[i].contract_id, token) || (e != 0x27f576ca && e != 0x5c721497)) n++;
  }
  return n;
}
