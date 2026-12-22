import { Writer, Reader } from "as-proto";

export namespace offers {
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

  @unmanaged
  export class uint64 {
    static encode(message: uint64, writer: Writer): void {
      if (message.value != 0) {
        writer.uint32(8);
        writer.uint64(message.value);
      }
    }

    static decode(reader: Reader, length: i32): uint64 {
      const end: usize = length < 0 ? reader.end : reader.ptr + length;
      const message = new uint64();

      while (reader.ptr < end) {
        const tag = reader.uint32();
        switch (tag >>> 3) {
          case 1:
            message.value = reader.uint64();
            break;

          default:
            reader.skipType(tag & 7);
            break;
        }
      }

      return message;
    }

    value: u64;

    constructor(value: u64 = 0) {
      this.value = value;
    }
  }

  export class settings {
    static encode(message: settings, writer: Writer): void {
      const unique_name_fee_token = message.fee_token;
      if (unique_name_fee_token !== null) {
        writer.uint32(10);
        writer.bytes(unique_name_fee_token);
      }

      const unique_name_fee_to = message.fee_to;
      if (unique_name_fee_to !== null) {
        writer.uint32(18);
        writer.bytes(unique_name_fee_to);
      }

      if (message.fee_amount != 0) {
        writer.uint32(24);
        writer.uint64(message.fee_amount);
      }
    }

    static decode(reader: Reader, length: i32): settings {
      const end: usize = length < 0 ? reader.end : reader.ptr + length;
      const message = new settings();

      while (reader.ptr < end) {
        const tag = reader.uint32();
        switch (tag >>> 3) {
          case 1:
            message.fee_token = reader.bytes();
            break;

          case 2:
            message.fee_to = reader.bytes();
            break;

          case 3:
            message.fee_amount = reader.uint64();
            break;

          default:
            reader.skipType(tag & 7);
            break;
        }
      }

      return message;
    }

    fee_token: Uint8Array | null;
    fee_to: Uint8Array | null;
    fee_amount: u64;

    constructor(
      fee_token: Uint8Array | null = null,
      fee_to: Uint8Array | null = null,
      fee_amount: u64 = 0
    ) {
      this.fee_token = fee_token;
      this.fee_to = fee_to;
      this.fee_amount = fee_amount;
    }
  }

  export class listing {
    static encode(message: listing, writer: Writer): void {
      if (message.id != 0) {
        writer.uint32(8);
        writer.uint64(message.id);
      }

      const unique_name_lister = message.lister;
      if (unique_name_lister !== null) {
        writer.uint32(18);
        writer.bytes(unique_name_lister);
      }

      if (message.kind != 0) {
        writer.uint32(24);
        writer.uint32(message.kind);
      }

      const unique_name_ref_contract = message.ref_contract;
      if (unique_name_ref_contract !== null) {
        writer.uint32(34);
        writer.bytes(unique_name_ref_contract);
      }

      if (message.ref_id != 0) {
        writer.uint32(40);
        writer.uint64(message.ref_id);
      }

      const unique_name_note = message.note;
      if (unique_name_note !== null) {
        writer.uint32(50);
        writer.string(unique_name_note);
      }

      if (message.created != 0) {
        writer.uint32(56);
        writer.uint64(message.created);
      }

      if (message.expires != 0) {
        writer.uint32(64);
        writer.uint64(message.expires);
      }

      if (message.cancelled != false) {
        writer.uint32(72);
        writer.bool(message.cancelled);
      }

      if (message.paid != 0) {
        writer.uint32(80);
        writer.uint64(message.paid);
      }
    }

    static decode(reader: Reader, length: i32): listing {
      const end: usize = length < 0 ? reader.end : reader.ptr + length;
      const message = new listing();

      while (reader.ptr < end) {
        const tag = reader.uint32();
        switch (tag >>> 3) {
          case 1:
            message.id = reader.uint64();
            break;

          case 2:
            message.lister = reader.bytes();
            break;

          case 3:
            message.kind = reader.uint32();
            break;

          case 4:
            message.ref_contract = reader.bytes();
            break;

          case 5:
            message.ref_id = reader.uint64();
            break;

          case 6:
            message.note = reader.string();
            break;

          case 7:
            message.created = reader.uint64();
            break;

          case 8:
            message.expires = reader.uint64();
            break;

          case 9:
            message.cancelled = reader.bool();
            break;

          case 10:
            message.paid = reader.uint64();
            break;

          default:
            reader.skipType(tag & 7);
            break;
        }
      }

      return message;
    }

    id: u64;
    lister: Uint8Array | null;
    kind: u32;
    ref_contract: Uint8Array | null;
    ref_id: u64;
    note: string | null;
    created: u64;
    expires: u64;
    cancelled: bool;
    paid: u64;

    constructor(
      id: u64 = 0,
      lister: Uint8Array | null = null,
      kind: u32 = 0,
      ref_contract: Uint8Array | null = null,
      ref_id: u64 = 0,
      note: string | null = null,
      created: u64 = 0,
      expires: u64 = 0,
      cancelled: bool = false,
      paid: u64 = 0
    ) {
      this.id = id;
      this.lister = lister;
      this.kind = kind;
      this.ref_contract = ref_contract;
      this.ref_id = ref_id;
      this.note = note;
      this.created = created;
      this.expires = expires;
      this.cancelled = cancelled;
      this.paid = paid;
    }
  }

  export class post_arguments {
    static encode(message: post_arguments, writer: Writer): void {
      const unique_name_lister = message.lister;
      if (unique_name_lister !== null) {
        writer.uint32(10);
        writer.bytes(unique_name_lister);
      }

      if (message.kind != 0) {
        writer.uint32(16);
        writer.uint32(message.kind);
      }

      const unique_name_ref_contract = message.ref_contract;
      if (unique_name_ref_contract !== null) {
        writer.uint32(26);
        writer.bytes(unique_name_ref_contract);
      }

      if (message.ref_id != 0) {
        writer.uint32(32);
        writer.uint64(message.ref_id);
      }

      const unique_name_note = message.note;
      if (unique_name_note !== null) {
        writer.uint32(42);
        writer.string(unique_name_note);
      }

      if (message.days != 0) {
        writer.uint32(48);
        writer.uint32(message.days);
      }

      if (message.fee != 0) {
        writer.uint32(56);
        writer.uint64(message.fee);
      }
    }

    static decode(reader: Reader, length: i32): post_arguments {
      const end: usize = length < 0 ? reader.end : reader.ptr + length;
      const message = new post_arguments();

      while (reader.ptr < end) {
        const tag = reader.uint32();
        switch (tag >>> 3) {
          case 1:
            message.lister = reader.bytes();
            break;

          case 2:
            message.kind = reader.uint32();
            break;

          case 3:
            message.ref_contract = reader.bytes();
            break;

          case 4:
            message.ref_id = reader.uint64();
            break;

          case 5:
            message.note = reader.string();
            break;

          case 6:
            message.days = reader.uint32();
            break;

          case 7:
            message.fee = reader.uint64();
            break;

          default:
            reader.skipType(tag & 7);
            break;
        }
      }

      return message;
    }

    lister: Uint8Array | null;
    kind: u32;
    ref_contract: Uint8Array | null;
    ref_id: u64;
    note: string | null;
    days: u32;
    fee: u64;

    constructor(
      lister: Uint8Array | null = null,
      kind: u32 = 0,
      ref_contract: Uint8Array | null = null,
      ref_id: u64 = 0,
      note: string | null = null,
      days: u32 = 0,
      fee: u64 = 0
    ) {
      this.lister = lister;
      this.kind = kind;
      this.ref_contract = ref_contract;
      this.ref_id = ref_id;
      this.note = note;
      this.days = days;
      this.fee = fee;
    }
  }

  @unmanaged
  export class id_arguments {
    static encode(message: id_arguments, writer: Writer): void {
      if (message.id != 0) {
        writer.uint32(8);
        writer.uint64(message.id);
      }
    }

    static decode(reader: Reader, length: i32): id_arguments {
      const end: usize = length < 0 ? reader.end : reader.ptr + length;
      const message = new id_arguments();

      while (reader.ptr < end) {
        const tag = reader.uint32();
        switch (tag >>> 3) {
          case 1:
            message.id = reader.uint64();
            break;

          default:
            reader.skipType(tag & 7);
            break;
        }
      }

      return message;
    }

    id: u64;

    constructor(id: u64 = 0) {
      this.id = id;
    }
  }

  @unmanaged
  export class list_arguments {
    static encode(message: list_arguments, writer: Writer): void {
      if (message.skip != 0) {
        writer.uint32(8);
        writer.uint64(message.skip);
      }

      if (message.limit != 0) {
        writer.uint32(16);
        writer.uint32(message.limit);
      }
    }

    static decode(reader: Reader, length: i32): list_arguments {
      const end: usize = length < 0 ? reader.end : reader.ptr + length;
      const message = new list_arguments();

      while (reader.ptr < end) {
        const tag = reader.uint32();
        switch (tag >>> 3) {
          case 1:
            message.skip = reader.uint64();
            break;

          case 2:
            message.limit = reader.uint32();
            break;

          default:
            reader.skipType(tag & 7);
            break;
        }
      }

      return message;
    }

    skip: u64;
    limit: u32;

    constructor(skip: u64 = 0, limit: u32 = 0) {
      this.skip = skip;
      this.limit = limit;
    }
  }

  @unmanaged
  export class replies_arguments {
    static encode(message: replies_arguments, writer: Writer): void {
      if (message.id != 0) {
        writer.uint32(8);
        writer.uint64(message.id);
      }

      if (message.skip != 0) {
        writer.uint32(16);
        writer.uint64(message.skip);
      }

      if (message.limit != 0) {
        writer.uint32(24);
        writer.uint32(message.limit);
      }
    }

    static decode(reader: Reader, length: i32): replies_arguments {
      const end: usize = length < 0 ? reader.end : reader.ptr + length;
      const message = new replies_arguments();

      while (reader.ptr < end) {
        const tag = reader.uint32();
        switch (tag >>> 3) {
          case 1:
            message.id = reader.uint64();
            break;

          case 2:
            message.skip = reader.uint64();
            break;

          case 3:
            message.limit = reader.uint32();
            break;

          default:
            reader.skipType(tag & 7);
            break;
        }
      }

      return message;
    }

    id: u64;
    skip: u64;
    limit: u32;

    constructor(id: u64 = 0, skip: u64 = 0, limit: u32 = 0) {
      this.id = id;
      this.skip = skip;
      this.limit = limit;
    }
  }

  export class lister_arguments {
    static encode(message: lister_arguments, writer: Writer): void {
      const unique_name_lister = message.lister;
      if (unique_name_lister !== null) {
        writer.uint32(10);
        writer.bytes(unique_name_lister);
      }
    }

    static decode(reader: Reader, length: i32): lister_arguments {
      const end: usize = length < 0 ? reader.end : reader.ptr + length;
      const message = new lister_arguments();

      while (reader.ptr < end) {
        const tag = reader.uint32();
        switch (tag >>> 3) {
          case 1:
            message.lister = reader.bytes();
            break;

          default:
            reader.skipType(tag & 7);
            break;
        }
      }

      return message;
    }

    lister: Uint8Array | null;

    constructor(lister: Uint8Array | null = null) {
      this.lister = lister;
    }
  }

  export class listings {
    static encode(message: listings, writer: Writer): void {
      const unique_name_listings = message.listings;
      for (let i = 0; i < unique_name_listings.length; ++i) {
        writer.uint32(10);
        writer.fork();
        listing.encode(unique_name_listings[i], writer);
        writer.ldelim();
      }

      if (message.total != 0) {
        writer.uint32(16);
        writer.uint64(message.total);
      }
    }

    static decode(reader: Reader, length: i32): listings {
      const end: usize = length < 0 ? reader.end : reader.ptr + length;
      const message = new listings();

      while (reader.ptr < end) {
        const tag = reader.uint32();
        switch (tag >>> 3) {
          case 1:
            message.listings.push(listing.decode(reader, reader.uint32()));
            break;

          case 2:
            message.total = reader.uint64();
            break;

          default:
            reader.skipType(tag & 7);
            break;
        }
      }

      return message;
    }

    listings: Array<listing>;
    total: u64;

    constructor(listings: Array<listing> = [], total: u64 = 0) {
      this.listings = listings;
      this.total = total;
    }
  }

  export class prune_arguments {
    static encode(message: prune_arguments, writer: Writer): void {
      const unique_name_ids = message.ids;
      for (let i = 0; i < unique_name_ids.length; ++i) {
        writer.uint32(10);
        writer.fork();
        id_arguments.encode(unique_name_ids[i], writer);
        writer.ldelim();
      }
    }

    static decode(reader: Reader, length: i32): prune_arguments {
      const end: usize = length < 0 ? reader.end : reader.ptr + length;
      const message = new prune_arguments();

      while (reader.ptr < end) {
        const tag = reader.uint32();
        switch (tag >>> 3) {
          case 1:
            message.ids.push(id_arguments.decode(reader, reader.uint32()));
            break;

          default:
            reader.skipType(tag & 7);
            break;
        }
      }

      return message;
    }

    ids: Array<id_arguments>;

    constructor(ids: Array<id_arguments> = []) {
      this.ids = ids;
    }
  }

  export class id_list {
    static encode(message: id_list, writer: Writer): void {
      const unique_name_ids = message.ids;
      if (unique_name_ids.length !== 0) {
        for (let i = 0; i < unique_name_ids.length; ++i) {
          writer.uint32(8);
          writer.uint64(unique_name_ids[i]);
        }
      }
    }

    static decode(reader: Reader, length: i32): id_list {
      const end: usize = length < 0 ? reader.end : reader.ptr + length;
      const message = new id_list();

      while (reader.ptr < end) {
        const tag = reader.uint32();
        switch (tag >>> 3) {
          case 1:
            message.ids.push(reader.uint64());
            break;

          default:
            reader.skipType(tag & 7);
            break;
        }
      }

      return message;
    }

    ids: Array<u64>;

    constructor(ids: Array<u64> = []) {
      this.ids = ids;
    }
  }

  export class token_transfer_arguments {
    static encode(message: token_transfer_arguments, writer: Writer): void {
      const unique_name_from = message.from;
      if (unique_name_from !== null) {
        writer.uint32(10);
        writer.bytes(unique_name_from);
      }

      const unique_name_to = message.to;
      if (unique_name_to !== null) {
        writer.uint32(18);
        writer.bytes(unique_name_to);
      }

      if (message.value != 0) {
        writer.uint32(24);
        writer.uint64(message.value);
      }
    }

    static decode(reader: Reader, length: i32): token_transfer_arguments {
      const end: usize = length < 0 ? reader.end : reader.ptr + length;
      const message = new token_transfer_arguments();

      while (reader.ptr < end) {
        const tag = reader.uint32();
        switch (tag >>> 3) {
          case 1:
            message.from = reader.bytes();
            break;

          case 2:
            message.to = reader.bytes();
            break;

          case 3:
            message.value = reader.uint64();
            break;

          default:
            reader.skipType(tag & 7);
            break;
        }
      }

      return message;
    }

    from: Uint8Array | null;
    to: Uint8Array | null;
    value: u64;

    constructor(
      from: Uint8Array | null = null,
      to: Uint8Array | null = null,
      value: u64 = 0
    ) {
      this.from = from;
      this.to = to;
      this.value = value;
    }
  }
}
