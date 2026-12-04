import { Writer, Reader } from "as-proto";

export namespace votes {
  @unmanaged
  export class empty_object {
    static encode(message: empty_object, writer: Writer): void {}

    static decode(reader: Reader, length: i32): empty_object {
      const end: usize = length < 0 ? reader.end : reader.ptr + length;
      const message = new empty_object();

      while (reader.ptr < end) {
        const tag = reader.uint32();
        switch (tag >>> 3) {
          default:
            reader.skipType(tag & 7);
            break;
        }
      }

      return message;
    }

    constructor() {}
  }

  export class vote_arguments {
    static encode(message: vote_arguments, writer: Writer): void {
      const unique_name_voter = message.voter;
      if (unique_name_voter !== null) {
        writer.uint32(10);
        writer.bytes(unique_name_voter);
      }

      const unique_name_item = message.item;
      if (unique_name_item !== null) {
        writer.uint32(18);
        writer.string(unique_name_item);
      }

      if (message.choice != 0) {
        writer.uint32(24);
        writer.uint32(message.choice);
      }
    }

    static decode(reader: Reader, length: i32): vote_arguments {
      const end: usize = length < 0 ? reader.end : reader.ptr + length;
      const message = new vote_arguments();

      while (reader.ptr < end) {
        const tag = reader.uint32();
        switch (tag >>> 3) {
          case 1:
            message.voter = reader.bytes();
            break;

          case 2:
            message.item = reader.string();
            break;

          case 3:
            message.choice = reader.uint32();
            break;

          default:
            reader.skipType(tag & 7);
            break;
        }
      }

      return message;
    }

    voter: Uint8Array | null;
    item: string | null;
    choice: u32;

    constructor(
      voter: Uint8Array | null = null,
      item: string | null = null,
      choice: u32 = 0
    ) {
      this.voter = voter;
      this.item = item;
      this.choice = choice;
    }
  }

  export class get_vote_arguments {
    static encode(message: get_vote_arguments, writer: Writer): void {
      const unique_name_voter = message.voter;
      if (unique_name_voter !== null) {
        writer.uint32(10);
        writer.bytes(unique_name_voter);
      }

      const unique_name_item = message.item;
      if (unique_name_item !== null) {
        writer.uint32(18);
        writer.string(unique_name_item);
      }
    }

    static decode(reader: Reader, length: i32): get_vote_arguments {
      const end: usize = length < 0 ? reader.end : reader.ptr + length;
      const message = new get_vote_arguments();

      while (reader.ptr < end) {
        const tag = reader.uint32();
        switch (tag >>> 3) {
          case 1:
            message.voter = reader.bytes();
            break;

          case 2:
            message.item = reader.string();
            break;

          default:
            reader.skipType(tag & 7);
            break;
        }
      }

      return message;
    }

    voter: Uint8Array | null;
    item: string | null;

    constructor(voter: Uint8Array | null = null, item: string | null = null) {
      this.voter = voter;
      this.item = item;
    }
  }

  @unmanaged
  export class choice {
    static encode(message: choice, writer: Writer): void {
      if (message.value != 0) {
        writer.uint32(8);
        writer.uint32(message.value);
      }
    }

    static decode(reader: Reader, length: i32): choice {
      const end: usize = length < 0 ? reader.end : reader.ptr + length;
      const message = new choice();

      while (reader.ptr < end) {
        const tag = reader.uint32();
        switch (tag >>> 3) {
          case 1:
            message.value = reader.uint32();
            break;

          default:
            reader.skipType(tag & 7);
            break;
        }
      }

      return message;
    }

    value: u32;

    constructor(value: u32 = 0) {
      this.value = value;
    }
  }

  export class tally {
    static encode(message: tally, writer: Writer): void {
      const unique_name_item = message.item;
      if (unique_name_item !== null) {
        writer.uint32(10);
        writer.string(unique_name_item);
      }

      if (message.up != 0) {
        writer.uint32(16);
        writer.uint64(message.up);
      }

      if (message.down != 0) {
        writer.uint32(24);
        writer.uint64(message.down);
      }
    }

    static decode(reader: Reader, length: i32): tally {
      const end: usize = length < 0 ? reader.end : reader.ptr + length;
      const message = new tally();

      while (reader.ptr < end) {
        const tag = reader.uint32();
        switch (tag >>> 3) {
          case 1:
            message.item = reader.string();
            break;

          case 2:
            message.up = reader.uint64();
            break;

          case 3:
            message.down = reader.uint64();
            break;

          default:
            reader.skipType(tag & 7);
            break;
        }
      }

      return message;
    }

    item: string | null;
    up: u64;
    down: u64;

    constructor(item: string | null = null, up: u64 = 0, down: u64 = 0) {
      this.item = item;
      this.up = up;
      this.down = down;
    }
  }

  export class items {
    static encode(message: items, writer: Writer): void {
      const unique_name_ids = message.ids;
      if (unique_name_ids.length !== 0) {
        for (let i = 0; i < unique_name_ids.length; ++i) {
          writer.uint32(10);
          writer.string(unique_name_ids[i]);
        }
      }
    }

    static decode(reader: Reader, length: i32): items {
      const end: usize = length < 0 ? reader.end : reader.ptr + length;
      const message = new items();

      while (reader.ptr < end) {
        const tag = reader.uint32();
        switch (tag >>> 3) {
          case 1:
            message.ids.push(reader.string());
            break;

          default:
            reader.skipType(tag & 7);
            break;
        }
      }

      return message;
    }

    ids: Array<string>;

    constructor(ids: Array<string> = []) {
      this.ids = ids;
    }
  }

  export class tallies {
    static encode(message: tallies, writer: Writer): void {
      const unique_name_tallies = message.tallies;
      for (let i = 0; i < unique_name_tallies.length; ++i) {
        writer.uint32(10);
        writer.fork();
        tally.encode(unique_name_tallies[i], writer);
        writer.ldelim();
      }
    }

    static decode(reader: Reader, length: i32): tallies {
      const end: usize = length < 0 ? reader.end : reader.ptr + length;
      const message = new tallies();

      while (reader.ptr < end) {
        const tag = reader.uint32();
        switch (tag >>> 3) {
          case 1:
            message.tallies.push(tally.decode(reader, reader.uint32()));
            break;

          default:
            reader.skipType(tag & 7);
            break;
        }
      }

      return message;
    }

    tallies: Array<tally>;

    constructor(tallies: Array<tally> = []) {
      this.tallies = tallies;
    }
  }

  export class vote_event {
    static encode(message: vote_event, writer: Writer): void {
      const unique_name_voter = message.voter;
      if (unique_name_voter !== null) {
        writer.uint32(10);
        writer.bytes(unique_name_voter);
      }

      const unique_name_item = message.item;
      if (unique_name_item !== null) {
        writer.uint32(18);
        writer.string(unique_name_item);
      }

      if (message.choice != 0) {
        writer.uint32(24);
        writer.uint32(message.choice);
      }
    }

    static decode(reader: Reader, length: i32): vote_event {
      const end: usize = length < 0 ? reader.end : reader.ptr + length;
      const message = new vote_event();

      while (reader.ptr < end) {
        const tag = reader.uint32();
        switch (tag >>> 3) {
          case 1:
            message.voter = reader.bytes();
            break;

          case 2:
            message.item = reader.string();
            break;

          case 3:
            message.choice = reader.uint32();
            break;

          default:
            reader.skipType(tag & 7);
            break;
        }
      }

      return message;
    }

    voter: Uint8Array | null;
    item: string | null;
    choice: u32;

    constructor(
      voter: Uint8Array | null = null,
      item: string | null = null,
      choice: u32 = 0
    ) {
      this.voter = voter;
      this.item = item;
      this.choice = choice;
    }
  }
}
