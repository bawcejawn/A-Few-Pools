import { Votes } from "./Votes";
import { votes } from "./proto/votes";
import { authority, System, Protobuf } from "@koinos/sdk-as";

const contract = new Votes();
contract.callArgs = System.getArguments();
let returnBuffer = new Uint8Array(1024);

switch (contract.callArgs!.entry_point) {
  /* class Votes */
    
  // vote
  case 0xab274474: {
    const args = Protobuf.decode<votes.vote_arguments>(contract.callArgs!.args, votes.vote_arguments.decode);
    const result = contract.vote(args);
    returnBuffer = Protobuf.encode(result, votes.empty_object.encode);
    break;
  }

  // get_vote
  case 0x3bca4fe5: {
    const args = Protobuf.decode<votes.get_vote_arguments>(contract.callArgs!.args, votes.get_vote_arguments.decode);
    const result = contract.get_vote(args);
    returnBuffer = Protobuf.encode(result, votes.choice.encode);
    break;
  }

  // get_tallies
  case 0x7605d84a: {
    const args = Protobuf.decode<votes.items>(contract.callArgs!.args, votes.items.decode);
    const result = contract.get_tallies(args);
    returnBuffer = Protobuf.encode(result, votes.tallies.encode);
    break;
  }

  // authorize
  case 0x4a2dbd90: {
    const args = Protobuf.decode<authority.authorize_arguments>(contract.callArgs!.args, authority.authorize_arguments.decode);
    const result = contract.authorize(args);
    returnBuffer = Protobuf.encode(result, authority.authorize_result.encode);
    break;
  }

  default: {
    System.exit(1);
    break;
  }
}

System.exit(0, returnBuffer);
