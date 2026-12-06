import { sharelock } from "./proto/sharelock";
import { authority, System, Protobuf, StringBytes } from "@koinos/sdk-as";


export class ShareLock {
  _contractId: Uint8Array;

  /**
   * Create an instance of a ShareLock contract
   * @example
   * ```ts
   *   const contract = new ShareLock(Base58.decode("1DQzuCcTKacbs9GGScFTU1Hc8BsyARTPqe"));
   * ```
   */
  constructor(contractId: Uint8Array) {
    this._contractId = contractId;
  }

  /**
   * Set once, in the upload transaction, signed by this contract's own key: the pool contract whose shares it holds.
   * @external
   */
  initialize(args: sharelock.initialize_arguments): sharelock.empty_object {
    const argsBuffer = Protobuf.encode(args, sharelock.initialize_arguments.encode);
    const callRes = System.call(this._contractId, 0x470ebe82, argsBuffer);
    if (callRes.code != 0) {
      const errorMessage = `failed to call 'ShareLock.initialize': ${callRes.res.error && callRes.res.error!.message ? callRes.res.error!.message : "unknown error"}`;
      System.exit(callRes.code, StringBytes.stringToBytes(errorMessage));
    }
    if (!callRes.res.object) return new sharelock.empty_object();
    return Protobuf.decode<sharelock.empty_object>(callRes.res.object, sharelock.empty_object.decode);
  }

  /**
   * @external
   * @readonly
   */
  get_settings(): sharelock.settings {
    const argsBuffer = new Uint8Array(0);
    const callRes = System.call(this._contractId, 0xf2dddcff, argsBuffer);
    if (callRes.code != 0) {
      const errorMessage = `failed to call 'ShareLock.get_settings': ${callRes.res.error && callRes.res.error!.message ? callRes.res.error!.message : "unknown error"}`;
      System.exit(callRes.code, StringBytes.stringToBytes(errorMessage));
    }
    if (!callRes.res.object) return new sharelock.settings();
    return Protobuf.decode<sharelock.settings>(callRes.res.object, sharelock.settings.decode);
  }

  /**
   * Lock `shares` of the pool token_a/token_b held by `from` until unlock_ms (milliseconds since 1970, later than now),
   * or for good when unlock_ms is 0. Signed by `from`. Returns the new lock id.
   * @external
   * @event sharelock.lock_event sharelock.lock_object
   */
  lock(args: sharelock.lock_arguments): sharelock.uint64 {
    const argsBuffer = Protobuf.encode(args, sharelock.lock_arguments.encode);
    const callRes = System.call(this._contractId, 0x0c030586, argsBuffer);
    if (callRes.code != 0) {
      const errorMessage = `failed to call 'ShareLock.lock': ${callRes.res.error && callRes.res.error!.message ? callRes.res.error!.message : "unknown error"}`;
      System.exit(callRes.code, StringBytes.stringToBytes(errorMessage));
    }
    if (!callRes.res.object) return new sharelock.uint64();
    return Protobuf.decode<sharelock.uint64>(callRes.res.object, sharelock.uint64.decode);
  }

  /**
   * After its date, the lock's owner takes the shares back (to the owner's own wallet). Signed by the owner.
   * A lifetime lock never unlocks.
   * @external
   * @event sharelock.unlock_event sharelock.lock_object
   */
  unlock(args: sharelock.id_arguments): sharelock.empty_object {
    const argsBuffer = Protobuf.encode(args, sharelock.id_arguments.encode);
    const callRes = System.call(this._contractId, 0x787600eb, argsBuffer);
    if (callRes.code != 0) {
      const errorMessage = `failed to call 'ShareLock.unlock': ${callRes.res.error && callRes.res.error!.message ? callRes.res.error!.message : "unknown error"}`;
      System.exit(callRes.code, StringBytes.stringToBytes(errorMessage));
    }
    if (!callRes.res.object) return new sharelock.empty_object();
    return Protobuf.decode<sharelock.empty_object>(callRes.res.object, sharelock.empty_object.decode);
  }

  /**
   * The lock's owner pushes the date later, or makes it a lifetime lock (unlock_ms 0). Never earlier.
   * @external
   * @event sharelock.extend_event sharelock.lock_object
   */
  extend(args: sharelock.extend_arguments): sharelock.empty_object {
    const argsBuffer = Protobuf.encode(args, sharelock.extend_arguments.encode);
    const callRes = System.call(this._contractId, 0xbf0bb4ee, argsBuffer);
    if (callRes.code != 0) {
      const errorMessage = `failed to call 'ShareLock.extend': ${callRes.res.error && callRes.res.error!.message ? callRes.res.error!.message : "unknown error"}`;
      System.exit(callRes.code, StringBytes.stringToBytes(errorMessage));
    }
    if (!callRes.res.object) return new sharelock.empty_object();
    return Protobuf.decode<sharelock.empty_object>(callRes.res.object, sharelock.empty_object.decode);
  }

  /**
   * @external
   * @readonly
   */
  get_lock(args: sharelock.id_arguments): sharelock.lock_object {
    const argsBuffer = Protobuf.encode(args, sharelock.id_arguments.encode);
    const callRes = System.call(this._contractId, 0xa85f2c13, argsBuffer);
    if (callRes.code != 0) {
      const errorMessage = `failed to call 'ShareLock.get_lock': ${callRes.res.error && callRes.res.error!.message ? callRes.res.error!.message : "unknown error"}`;
      System.exit(callRes.code, StringBytes.stringToBytes(errorMessage));
    }
    if (!callRes.res.object) return new sharelock.lock_object();
    return Protobuf.decode<sharelock.lock_object>(callRes.res.object, sharelock.lock_object.decode);
  }

  /**
   * Shares still locked in one pool (either token order).
   * @external
   * @readonly
   */
  get_pair_total(args: sharelock.pair_arguments): sharelock.pair_total {
    const argsBuffer = Protobuf.encode(args, sharelock.pair_arguments.encode);
    const callRes = System.call(this._contractId, 0x28fc87db, argsBuffer);
    if (callRes.code != 0) {
      const errorMessage = `failed to call 'ShareLock.get_pair_total': ${callRes.res.error && callRes.res.error!.message ? callRes.res.error!.message : "unknown error"}`;
      System.exit(callRes.code, StringBytes.stringToBytes(errorMessage));
    }
    if (!callRes.res.object) return new sharelock.pair_total();
    return Protobuf.decode<sharelock.pair_total>(callRes.res.object, sharelock.pair_total.decode);
  }

  /**
   * Locks by id, from `start` (1 = the first), at most 50 per call.
   * @external
   * @readonly
   */
  get_locks(args: sharelock.list_arguments): sharelock.lock_list {
    const argsBuffer = Protobuf.encode(args, sharelock.list_arguments.encode);
    const callRes = System.call(this._contractId, 0x8d82565b, argsBuffer);
    if (callRes.code != 0) {
      const errorMessage = `failed to call 'ShareLock.get_locks': ${callRes.res.error && callRes.res.error!.message ? callRes.res.error!.message : "unknown error"}`;
      System.exit(callRes.code, StringBytes.stringToBytes(errorMessage));
    }
    if (!callRes.res.object) return new sharelock.lock_list();
    return Protobuf.decode<sharelock.lock_list>(callRes.res.object, sharelock.lock_list.decode);
  }

  /**
   * Nobody can upload new code or send transactions as this contract. Contract calls: only this contract's own code.
   * @external
   */
  authorize(args: authority.authorize_arguments): authority.authorize_result {
    const argsBuffer = Protobuf.encode(args, authority.authorize_arguments.encode);
    const callRes = System.call(this._contractId, 0x4a2dbd90, argsBuffer);
    if (callRes.code != 0) {
      const errorMessage = `failed to call 'ShareLock.authorize': ${callRes.res.error && callRes.res.error!.message ? callRes.res.error!.message : "unknown error"}`;
      System.exit(callRes.code, StringBytes.stringToBytes(errorMessage));
    }
    if (!callRes.res.object) return new authority.authorize_result();
    return Protobuf.decode<authority.authorize_result>(callRes.res.object, authority.authorize_result.decode);
  }
}
