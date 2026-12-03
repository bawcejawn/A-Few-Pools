// TEST FIXTURE ONLY. Never deploy to mainnet.
// A plain token whose transfers can be switched to refuse, like a bridged token whose admin froze it (AB-031).
// When refusing, it first moves the balances and only then exits with an error, so the test also proves the chain
// throws away a refused call's own writes (otherwise a refused payout would still arrive).

import { System, Storage, authority, Arrays } from "@koinos/sdk-as";
import { freeze } from "./proto/freeze";

export class Freeze {
  callArgs: System.getArgumentsReturn | null;
  contractId: Uint8Array = System.getContractId();

  balances: Storage.Map<Uint8Array, freeze.uint64> = new Storage.Map(this.contractId, 0, freeze.uint64.decode, freeze.uint64.encode, () => new freeze.uint64(0));
  allowances: Storage.Map<Uint8Array, freeze.uint64> = new Storage.Map(this.contractId, 1, freeze.uint64.decode, freeze.uint64.encode, () => new freeze.uint64(0));
  mode: Storage.Obj<freeze.mode_args> = new Storage.Obj(this.contractId, 2, freeze.mode_args.decode, freeze.mode_args.encode, () => new freeze.mode_args(0));

  /**
   * @external
   * @readonly
   */
  balance_of(args: freeze.balance_of_args): freeze.uint64 { return this.balances.get(args.owner!)!; }

  /**
   * @external
   * @readonly
   */
  allowance(args: freeze.allowance_args): freeze.uint64 { return this.allowances.get(this.akey(args.owner!, args.spender!))!; }

  /**
   * @external
   */
  mint(args: freeze.mint_args): freeze.empty_object {
    const b = this.balances.get(args.to!)!;
    b.value += args.value;
    this.balances.put(args.to!, b);
    return new freeze.empty_object();
  }

  /**
   * @external
   */
  set_mode(args: freeze.mode_args): freeze.empty_object {
    this.mode.put(args);
    return new freeze.empty_object();
  }

  /**
   * @external
   */
  approve(args: freeze.approve_args): freeze.empty_object {
    if (!System.checkAuthority(authority.authorization_type.contract_call, args.owner!)) System.fail("approve not authorized");
    this.allowances.put(this.akey(args.owner!, args.spender!), new freeze.uint64(args.value));
    return new freeze.empty_object();
  }

  akey(o: Uint8Array, s: Uint8Array): Uint8Array { const k = new Uint8Array(o.length + s.length); k.set(o, 0); k.set(s, o.length); return k; }

  checkSpend(from: Uint8Array, value: u64): void {
    const caller = System.getCaller().caller;
    if (caller && caller.length > 0 && Arrays.equal(caller, from)) return;
    if (caller && caller.length > 0) {
      const k = this.akey(from, caller);
      const a = this.allowances.get(k)!;
      if (a.value >= value) { a.value -= value; this.allowances.put(k, a); return; }
    }
    if (!System.checkAuthority(authority.authorization_type.contract_call, from)) System.revert("from has not authorized transfer");
  }

  /**
   * @external
   */
  transfer(args: freeze.transfer_args): freeze.empty_object {
    this.checkSpend(args.from!, args.value);
    const from = this.balances.get(args.from!)!;
    if (from.value < args.value) System.revert("insufficient balance");
    from.value -= args.value;
    this.balances.put(args.from!, from);
    const to = this.balances.get(args.to!)!;
    to.value += args.value;
    this.balances.put(args.to!, to);
    const m = this.mode.get()!.mode;
    if (m == 1) System.revert("token is frozen");
    if (m == 2) System.fail("token is frozen");
    return new freeze.empty_object();
  }
}
