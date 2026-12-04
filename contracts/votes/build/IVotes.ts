import { votes } from "./proto/votes";
import { authority, System, Protobuf, StringBytes } from "@koinos/sdk-as";


export class Votes {
  _contractId: Uint8Array;

  /**
   * Create an instance of a Votes contract
   * @example
   * ```ts
   *   const contract = new Votes(Base58.decode("1DQzuCcTKacbs9GGScFTU1Hc8BsyARTPqe"));
   * ```
   */
  constructor(contractId: Uint8Array) {
    this._contractId = contractId;
  }

  /**
   * Vote on one item: 1 = thumbs up, 2 = thumbs down, 0 = take the vote back. Signed by the voter.
   * @external
   * @event votes.vote_event votes.vote_event
   */
  vote(args: votes.vote_arguments): votes.empty_object {
    const argsBuffer = Protobuf.encode(args, votes.vote_arguments.encode);
    const callRes = System.call(this._contractId, 0xab274474, argsBuffer);
    if (callRes.code != 0) {
      const errorMessage = `failed to call 'Votes.vote': ${callRes.res.error && callRes.res.error!.message ? callRes.res.error!.message : "unknown error"}`;
      System.exit(callRes.code, StringBytes.stringToBytes(errorMessage));
    }
    if (!callRes.res.object) return new votes.empty_object();
    return Protobuf.decode<votes.empty_object>(callRes.res.object, votes.empty_object.decode);
  }

  /**
   * One wallet's vote on one item (0 = none, 1 = up, 2 = down).
   * @external
   * @readonly
   */
  get_vote(args: votes.get_vote_arguments): votes.choice {
    const argsBuffer = Protobuf.encode(args, votes.get_vote_arguments.encode);
    const callRes = System.call(this._contractId, 0x3bca4fe5, argsBuffer);
    if (callRes.code != 0) {
      const errorMessage = `failed to call 'Votes.get_vote': ${callRes.res.error && callRes.res.error!.message ? callRes.res.error!.message : "unknown error"}`;
      System.exit(callRes.code, StringBytes.stringToBytes(errorMessage));
    }
    if (!callRes.res.object) return new votes.choice();
    return Protobuf.decode<votes.choice>(callRes.res.object, votes.choice.decode);
  }

  /**
   * Up and down totals for up to 20 items, in the order asked.
   * @external
   * @readonly
   */
  get_tallies(args: votes.items): votes.tallies {
    const argsBuffer = Protobuf.encode(args, votes.items.encode);
    const callRes = System.call(this._contractId, 0x7605d84a, argsBuffer);
    if (callRes.code != 0) {
      const errorMessage = `failed to call 'Votes.get_tallies': ${callRes.res.error && callRes.res.error!.message ? callRes.res.error!.message : "unknown error"}`;
      System.exit(callRes.code, StringBytes.stringToBytes(errorMessage));
    }
    if (!callRes.res.object) return new votes.tallies();
    return Protobuf.decode<votes.tallies>(callRes.res.object, votes.tallies.decode);
  }

  /**
   * Nobody can act as this contract or upload new code over it.
   * @external
   */
  authorize(args: authority.authorize_arguments): authority.authorize_result {
    const argsBuffer = Protobuf.encode(args, authority.authorize_arguments.encode);
    const callRes = System.call(this._contractId, 0x4a2dbd90, argsBuffer);
    if (callRes.code != 0) {
      const errorMessage = `failed to call 'Votes.authorize': ${callRes.res.error && callRes.res.error!.message ? callRes.res.error!.message : "unknown error"}`;
      System.exit(callRes.code, StringBytes.stringToBytes(errorMessage));
    }
    if (!callRes.res.object) return new authority.authorize_result();
    return Protobuf.decode<authority.authorize_result>(callRes.res.object, authority.authorize_result.decode);
  }
}
