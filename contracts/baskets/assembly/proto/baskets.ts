import { Writer, Reader } from "as-proto";

export namespace baskets {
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

  export class address {
    static encode(message: address, writer: Writer): void {
      const unique_name_value = message.value;
      if (unique_name_value !== null) {
        writer.uint32(10);
        writer.bytes(unique_name_value);
      }
    }

    static decode(reader: Reader, length: i32): address {
      const end: usize = length < 0 ? reader.end : reader.ptr + length;
      const message = new address();

      while (reader.ptr < end) {
        const tag = reader.uint32();
        switch (tag >>> 3) {
          case 1:
            message.value = reader.bytes();
            break;

          default:
            reader.skipType(tag & 7);
            break;
        }
      }

      return message;
    }

    value: Uint8Array | null;

    constructor(value: Uint8Array | null = null) {
      this.value = value;
    }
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

  export class entry {
    static encode(message: entry, writer: Writer): void {
      const unique_name_token = message.token;
      if (unique_name_token !== null) {
        writer.uint32(10);
        writer.bytes(unique_name_token);
      }

      if (message.bps != 0) {
        writer.uint32(16);
        writer.uint32(message.bps);
      }
    }

    static decode(reader: Reader, length: i32): entry {
      const end: usize = length < 0 ? reader.end : reader.ptr + length;
      const message = new entry();

      while (reader.ptr < end) {
        const tag = reader.uint32();
        switch (tag >>> 3) {
          case 1:
            message.token = reader.bytes();
            break;

          case 2:
            message.bps = reader.uint32();
            break;

          default:
            reader.skipType(tag & 7);
            break;
        }
      }

      return message;
    }

    token: Uint8Array | null;
    bps: u32;

    constructor(token: Uint8Array | null = null, bps: u32 = 0) {
      this.token = token;
      this.bps = bps;
    }
  }

  export class basket {
    static encode(message: basket, writer: Writer): void {
      const unique_name_name = message.name;
      if (unique_name_name !== null) {
        writer.uint32(10);
        writer.string(unique_name_name);
      }

      const unique_name_entries = message.entries;
      for (let i = 0; i < unique_name_entries.length; ++i) {
        writer.uint32(18);
        writer.fork();
        entry.encode(unique_name_entries[i], writer);
        writer.ldelim();
      }
    }

    static decode(reader: Reader, length: i32): basket {
      const end: usize = length < 0 ? reader.end : reader.ptr + length;
      const message = new basket();

      while (reader.ptr < end) {
        const tag = reader.uint32();
        switch (tag >>> 3) {
          case 1:
            message.name = reader.string();
            break;

          case 2:
            message.entries.push(entry.decode(reader, reader.uint32()));
            break;

          default:
            reader.skipType(tag & 7);
            break;
        }
      }

      return message;
    }

    name: string | null;
    entries: Array<entry>;

    constructor(name: string | null = null, entries: Array<entry> = []) {
      this.name = name;
      this.entries = entries;
    }
  }

  export class initialize_arguments {
    static encode(message: initialize_arguments, writer: Writer): void {
      const unique_name_owner = message.owner;
      if (unique_name_owner !== null) {
        writer.uint32(10);
        writer.bytes(unique_name_owner);
      }

      const unique_name_pay_token = message.pay_token;
      if (unique_name_pay_token !== null) {
        writer.uint32(18);
        writer.bytes(unique_name_pay_token);
      }

      const unique_name_fee_to = message.fee_to;
      if (unique_name_fee_to !== null) {
        writer.uint32(26);
        writer.bytes(unique_name_fee_to);
      }

      if (message.price_per_week != 0) {
        writer.uint32(32);
        writer.uint64(message.price_per_week);
      }

      if (message.max_active != 0) {
        writer.uint32(40);
        writer.uint32(message.max_active);
      }

      if (message.request_fee != 0) {
        writer.uint32(48);
        writer.uint64(message.request_fee);
      }
    }

    static decode(reader: Reader, length: i32): initialize_arguments {
      const end: usize = length < 0 ? reader.end : reader.ptr + length;
      const message = new initialize_arguments();

      while (reader.ptr < end) {
        const tag = reader.uint32();
        switch (tag >>> 3) {
          case 1:
            message.owner = reader.bytes();
            break;

          case 2:
            message.pay_token = reader.bytes();
            break;

          case 3:
            message.fee_to = reader.bytes();
            break;

          case 4:
            message.price_per_week = reader.uint64();
            break;

          case 5:
            message.max_active = reader.uint32();
            break;

          case 6:
            message.request_fee = reader.uint64();
            break;

          default:
            reader.skipType(tag & 7);
            break;
        }
      }

      return message;
    }

    owner: Uint8Array | null;
    pay_token: Uint8Array | null;
    fee_to: Uint8Array | null;
    price_per_week: u64;
    max_active: u32;
    request_fee: u64;

    constructor(
      owner: Uint8Array | null = null,
      pay_token: Uint8Array | null = null,
      fee_to: Uint8Array | null = null,
      price_per_week: u64 = 0,
      max_active: u32 = 0,
      request_fee: u64 = 0
    ) {
      this.owner = owner;
      this.pay_token = pay_token;
      this.fee_to = fee_to;
      this.price_per_week = price_per_week;
      this.max_active = max_active;
      this.request_fee = request_fee;
    }
  }

  export class settings {
    static encode(message: settings, writer: Writer): void {
      const unique_name_owner = message.owner;
      if (unique_name_owner !== null) {
        writer.uint32(10);
        writer.bytes(unique_name_owner);
      }

      const unique_name_pay_token = message.pay_token;
      if (unique_name_pay_token !== null) {
        writer.uint32(18);
        writer.bytes(unique_name_pay_token);
      }

      const unique_name_fee_to = message.fee_to;
      if (unique_name_fee_to !== null) {
        writer.uint32(26);
        writer.bytes(unique_name_fee_to);
      }

      if (message.price_per_week != 0) {
        writer.uint32(32);
        writer.uint64(message.price_per_week);
      }

      const unique_name_pending_owner = message.pending_owner;
      if (unique_name_pending_owner !== null) {
        writer.uint32(42);
        writer.bytes(unique_name_pending_owner);
      }

      if (message.max_active != 0) {
        writer.uint32(48);
        writer.uint32(message.max_active);
      }

      if (message.request_fee != 0) {
        writer.uint32(56);
        writer.uint64(message.request_fee);
      }
    }

    static decode(reader: Reader, length: i32): settings {
      const end: usize = length < 0 ? reader.end : reader.ptr + length;
      const message = new settings();

      while (reader.ptr < end) {
        const tag = reader.uint32();
        switch (tag >>> 3) {
          case 1:
            message.owner = reader.bytes();
            break;

          case 2:
            message.pay_token = reader.bytes();
            break;

          case 3:
            message.fee_to = reader.bytes();
            break;

          case 4:
            message.price_per_week = reader.uint64();
            break;

          case 5:
            message.pending_owner = reader.bytes();
            break;

          case 6:
            message.max_active = reader.uint32();
            break;

          case 7:
            message.request_fee = reader.uint64();
            break;

          default:
            reader.skipType(tag & 7);
            break;
        }
      }

      return message;
    }

    owner: Uint8Array | null;
    pay_token: Uint8Array | null;
    fee_to: Uint8Array | null;
    price_per_week: u64;
    pending_owner: Uint8Array | null;
    max_active: u32;
    request_fee: u64;

    constructor(
      owner: Uint8Array | null = null,
      pay_token: Uint8Array | null = null,
      fee_to: Uint8Array | null = null,
      price_per_week: u64 = 0,
      pending_owner: Uint8Array | null = null,
      max_active: u32 = 0,
      request_fee: u64 = 0
    ) {
      this.owner = owner;
      this.pay_token = pay_token;
      this.fee_to = fee_to;
      this.price_per_week = price_per_week;
      this.pending_owner = pending_owner;
      this.max_active = max_active;
      this.request_fee = request_fee;
    }
  }

  export class set_settings_arguments {
    static encode(message: set_settings_arguments, writer: Writer): void {
      const unique_name_fee_to = message.fee_to;
      if (unique_name_fee_to !== null) {
        writer.uint32(10);
        writer.bytes(unique_name_fee_to);
      }

      if (message.price_per_week != 0) {
        writer.uint32(16);
        writer.uint64(message.price_per_week);
      }

      if (message.max_active != 0) {
        writer.uint32(24);
        writer.uint32(message.max_active);
      }

      if (message.request_fee != 0) {
        writer.uint32(32);
        writer.uint64(message.request_fee);
      }
    }

    static decode(reader: Reader, length: i32): set_settings_arguments {
      const end: usize = length < 0 ? reader.end : reader.ptr + length;
      const message = new set_settings_arguments();

      while (reader.ptr < end) {
        const tag = reader.uint32();
        switch (tag >>> 3) {
          case 1:
            message.fee_to = reader.bytes();
            break;

          case 2:
            message.price_per_week = reader.uint64();
            break;

          case 3:
            message.max_active = reader.uint32();
            break;

          case 4:
            message.request_fee = reader.uint64();
            break;

          default:
            reader.skipType(tag & 7);
            break;
        }
      }

      return message;
    }

    fee_to: Uint8Array | null;
    price_per_week: u64;
    max_active: u32;
    request_fee: u64;

    constructor(
      fee_to: Uint8Array | null = null,
      price_per_week: u64 = 0,
      max_active: u32 = 0,
      request_fee: u64 = 0
    ) {
      this.fee_to = fee_to;
      this.price_per_week = price_per_week;
      this.max_active = max_active;
      this.request_fee = request_fee;
    }
  }

  export class save_basket_arguments {
    static encode(message: save_basket_arguments, writer: Writer): void {
      const unique_name_owner = message.owner;
      if (unique_name_owner !== null) {
        writer.uint32(10);
        writer.bytes(unique_name_owner);
      }

      if (message.slot != 0) {
        writer.uint32(16);
        writer.uint32(message.slot);
      }

      const unique_name_basket = message.basket;
      if (unique_name_basket !== null) {
        writer.uint32(26);
        writer.fork();
        basket.encode(unique_name_basket, writer);
        writer.ldelim();
      }
    }

    static decode(reader: Reader, length: i32): save_basket_arguments {
      const end: usize = length < 0 ? reader.end : reader.ptr + length;
      const message = new save_basket_arguments();

      while (reader.ptr < end) {
        const tag = reader.uint32();
        switch (tag >>> 3) {
          case 1:
            message.owner = reader.bytes();
            break;

          case 2:
            message.slot = reader.uint32();
            break;

          case 3:
            message.basket = basket.decode(reader, reader.uint32());
            break;

          default:
            reader.skipType(tag & 7);
            break;
        }
      }

      return message;
    }

    owner: Uint8Array | null;
    slot: u32;
    basket: basket | null;

    constructor(
      owner: Uint8Array | null = null,
      slot: u32 = 0,
      basket: basket | null = null
    ) {
      this.owner = owner;
      this.slot = slot;
      this.basket = basket;
    }
  }

  export class slot_arguments {
    static encode(message: slot_arguments, writer: Writer): void {
      const unique_name_owner = message.owner;
      if (unique_name_owner !== null) {
        writer.uint32(10);
        writer.bytes(unique_name_owner);
      }

      if (message.slot != 0) {
        writer.uint32(16);
        writer.uint32(message.slot);
      }
    }

    static decode(reader: Reader, length: i32): slot_arguments {
      const end: usize = length < 0 ? reader.end : reader.ptr + length;
      const message = new slot_arguments();

      while (reader.ptr < end) {
        const tag = reader.uint32();
        switch (tag >>> 3) {
          case 1:
            message.owner = reader.bytes();
            break;

          case 2:
            message.slot = reader.uint32();
            break;

          default:
            reader.skipType(tag & 7);
            break;
        }
      }

      return message;
    }

    owner: Uint8Array | null;
    slot: u32;

    constructor(owner: Uint8Array | null = null, slot: u32 = 0) {
      this.owner = owner;
      this.slot = slot;
    }
  }

  export class saved_basket {
    static encode(message: saved_basket, writer: Writer): void {
      if (message.slot != 0) {
        writer.uint32(8);
        writer.uint32(message.slot);
      }

      const unique_name_basket = message.basket;
      if (unique_name_basket !== null) {
        writer.uint32(18);
        writer.fork();
        basket.encode(unique_name_basket, writer);
        writer.ldelim();
      }
    }

    static decode(reader: Reader, length: i32): saved_basket {
      const end: usize = length < 0 ? reader.end : reader.ptr + length;
      const message = new saved_basket();

      while (reader.ptr < end) {
        const tag = reader.uint32();
        switch (tag >>> 3) {
          case 1:
            message.slot = reader.uint32();
            break;

          case 2:
            message.basket = basket.decode(reader, reader.uint32());
            break;

          default:
            reader.skipType(tag & 7);
            break;
        }
      }

      return message;
    }

    slot: u32;
    basket: basket | null;

    constructor(slot: u32 = 0, basket: basket | null = null) {
      this.slot = slot;
      this.basket = basket;
    }
  }

  export class saved_baskets {
    static encode(message: saved_baskets, writer: Writer): void {
      const unique_name_baskets = message.baskets;
      for (let i = 0; i < unique_name_baskets.length; ++i) {
        writer.uint32(10);
        writer.fork();
        saved_basket.encode(unique_name_baskets[i], writer);
        writer.ldelim();
      }
    }

    static decode(reader: Reader, length: i32): saved_baskets {
      const end: usize = length < 0 ? reader.end : reader.ptr + length;
      const message = new saved_baskets();

      while (reader.ptr < end) {
        const tag = reader.uint32();
        switch (tag >>> 3) {
          case 1:
            message.baskets.push(saved_basket.decode(reader, reader.uint32()));
            break;

          default:
            reader.skipType(tag & 7);
            break;
        }
      }

      return message;
    }

    baskets: Array<saved_basket>;

    constructor(baskets: Array<saved_basket> = []) {
      this.baskets = baskets;
    }
  }

  export class sponsor_request {
    static encode(message: sponsor_request, writer: Writer): void {
      if (message.id != 0) {
        writer.uint32(8);
        writer.uint64(message.id);
      }

      const unique_name_sponsor = message.sponsor;
      if (unique_name_sponsor !== null) {
        writer.uint32(18);
        writer.bytes(unique_name_sponsor);
      }

      const unique_name_basket = message.basket;
      if (unique_name_basket !== null) {
        writer.uint32(26);
        writer.fork();
        basket.encode(unique_name_basket, writer);
        writer.ldelim();
      }

      if (message.weeks != 0) {
        writer.uint32(32);
        writer.uint32(message.weeks);
      }

      if (message.paid != 0) {
        writer.uint32(40);
        writer.uint64(message.paid);
      }

      if (message.status != 0) {
        writer.uint32(48);
        writer.uint32(message.status);
      }

      if (message.requested_at != 0) {
        writer.uint32(56);
        writer.uint64(message.requested_at);
      }

      if (message.start != 0) {
        writer.uint32(64);
        writer.uint64(message.start);
      }

      if (message.end != 0) {
        writer.uint32(72);
        writer.uint64(message.end);
      }

      if (message.fee != 0) {
        writer.uint32(80);
        writer.uint64(message.fee);
      }
    }

    static decode(reader: Reader, length: i32): sponsor_request {
      const end: usize = length < 0 ? reader.end : reader.ptr + length;
      const message = new sponsor_request();

      while (reader.ptr < end) {
        const tag = reader.uint32();
        switch (tag >>> 3) {
          case 1:
            message.id = reader.uint64();
            break;

          case 2:
            message.sponsor = reader.bytes();
            break;

          case 3:
            message.basket = basket.decode(reader, reader.uint32());
            break;

          case 4:
            message.weeks = reader.uint32();
            break;

          case 5:
            message.paid = reader.uint64();
            break;

          case 6:
            message.status = reader.uint32();
            break;

          case 7:
            message.requested_at = reader.uint64();
            break;

          case 8:
            message.start = reader.uint64();
            break;

          case 9:
            message.end = reader.uint64();
            break;

          case 10:
            message.fee = reader.uint64();
            break;

          default:
            reader.skipType(tag & 7);
            break;
        }
      }

      return message;
    }

    id: u64;
    sponsor: Uint8Array | null;
    basket: basket | null;
    weeks: u32;
    paid: u64;
    status: u32;
    requested_at: u64;
    start: u64;
    end: u64;
    fee: u64;

    constructor(
      id: u64 = 0,
      sponsor: Uint8Array | null = null,
      basket: basket | null = null,
      weeks: u32 = 0,
      paid: u64 = 0,
      status: u32 = 0,
      requested_at: u64 = 0,
      start: u64 = 0,
      end: u64 = 0,
      fee: u64 = 0
    ) {
      this.id = id;
      this.sponsor = sponsor;
      this.basket = basket;
      this.weeks = weeks;
      this.paid = paid;
      this.status = status;
      this.requested_at = requested_at;
      this.start = start;
      this.end = end;
      this.fee = fee;
    }
  }

  export class request_sponsor_arguments {
    static encode(message: request_sponsor_arguments, writer: Writer): void {
      const unique_name_sponsor = message.sponsor;
      if (unique_name_sponsor !== null) {
        writer.uint32(10);
        writer.bytes(unique_name_sponsor);
      }

      const unique_name_basket = message.basket;
      if (unique_name_basket !== null) {
        writer.uint32(18);
        writer.fork();
        basket.encode(unique_name_basket, writer);
        writer.ldelim();
      }

      if (message.weeks != 0) {
        writer.uint32(24);
        writer.uint32(message.weeks);
      }

      if (message.max_pay != 0) {
        writer.uint32(32);
        writer.uint64(message.max_pay);
      }
    }

    static decode(reader: Reader, length: i32): request_sponsor_arguments {
      const end: usize = length < 0 ? reader.end : reader.ptr + length;
      const message = new request_sponsor_arguments();

      while (reader.ptr < end) {
        const tag = reader.uint32();
        switch (tag >>> 3) {
          case 1:
            message.sponsor = reader.bytes();
            break;

          case 2:
            message.basket = basket.decode(reader, reader.uint32());
            break;

          case 3:
            message.weeks = reader.uint32();
            break;

          case 4:
            message.max_pay = reader.uint64();
            break;

          default:
            reader.skipType(tag & 7);
            break;
        }
      }

      return message;
    }

    sponsor: Uint8Array | null;
    basket: basket | null;
    weeks: u32;
    max_pay: u64;

    constructor(
      sponsor: Uint8Array | null = null,
      basket: basket | null = null,
      weeks: u32 = 0,
      max_pay: u64 = 0
    ) {
      this.sponsor = sponsor;
      this.basket = basket;
      this.weeks = weeks;
      this.max_pay = max_pay;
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

  export class upgrade_info {
    static encode(message: upgrade_info, writer: Writer): void {
      if (message.announced_at != 0) {
        writer.uint32(8);
        writer.uint64(message.announced_at);
      }

      if (message.allowed_until != 0) {
        writer.uint32(16);
        writer.uint64(message.allowed_until);
      }

      if (message.allowed_from != 0) {
        writer.uint32(24);
        writer.uint64(message.allowed_from);
      }

      const unique_name_code_sha256 = message.code_sha256;
      if (unique_name_code_sha256 !== null) {
        writer.uint32(34);
        writer.bytes(unique_name_code_sha256);
      }
    }

    static decode(reader: Reader, length: i32): upgrade_info {
      const end: usize = length < 0 ? reader.end : reader.ptr + length;
      const message = new upgrade_info();

      while (reader.ptr < end) {
        const tag = reader.uint32();
        switch (tag >>> 3) {
          case 1:
            message.announced_at = reader.uint64();
            break;

          case 2:
            message.allowed_until = reader.uint64();
            break;

          case 3:
            message.allowed_from = reader.uint64();
            break;

          case 4:
            message.code_sha256 = reader.bytes();
            break;

          default:
            reader.skipType(tag & 7);
            break;
        }
      }

      return message;
    }

    announced_at: u64;
    allowed_until: u64;
    allowed_from: u64;
    code_sha256: Uint8Array | null;

    constructor(
      announced_at: u64 = 0,
      allowed_until: u64 = 0,
      allowed_from: u64 = 0,
      code_sha256: Uint8Array | null = null
    ) {
      this.announced_at = announced_at;
      this.allowed_until = allowed_until;
      this.allowed_from = allowed_from;
      this.code_sha256 = code_sha256;
    }
  }

  export class upgrade_state {
    static encode(message: upgrade_state, writer: Writer): void {
      if (message.announced_at != 0) {
        writer.uint32(8);
        writer.uint64(message.announced_at);
      }

      const unique_name_code_sha256 = message.code_sha256;
      if (unique_name_code_sha256 !== null) {
        writer.uint32(18);
        writer.bytes(unique_name_code_sha256);
      }
    }

    static decode(reader: Reader, length: i32): upgrade_state {
      const end: usize = length < 0 ? reader.end : reader.ptr + length;
      const message = new upgrade_state();

      while (reader.ptr < end) {
        const tag = reader.uint32();
        switch (tag >>> 3) {
          case 1:
            message.announced_at = reader.uint64();
            break;

          case 2:
            message.code_sha256 = reader.bytes();
            break;

          default:
            reader.skipType(tag & 7);
            break;
        }
      }

      return message;
    }

    announced_at: u64;
    code_sha256: Uint8Array | null;

    constructor(announced_at: u64 = 0, code_sha256: Uint8Array | null = null) {
      this.announced_at = announced_at;
      this.code_sha256 = code_sha256;
    }
  }

  export class announce_upgrade_arguments {
    static encode(message: announce_upgrade_arguments, writer: Writer): void {
      const unique_name_code_sha256 = message.code_sha256;
      if (unique_name_code_sha256 !== null) {
        writer.uint32(10);
        writer.bytes(unique_name_code_sha256);
      }

      if (message.authorizes_call_contract != false) {
        writer.uint32(16);
        writer.bool(message.authorizes_call_contract);
      }

      if (message.authorizes_transaction_application != false) {
        writer.uint32(24);
        writer.bool(message.authorizes_transaction_application);
      }

      if (message.authorizes_upload_contract != false) {
        writer.uint32(32);
        writer.bool(message.authorizes_upload_contract);
      }
    }

    static decode(reader: Reader, length: i32): announce_upgrade_arguments {
      const end: usize = length < 0 ? reader.end : reader.ptr + length;
      const message = new announce_upgrade_arguments();

      while (reader.ptr < end) {
        const tag = reader.uint32();
        switch (tag >>> 3) {
          case 1:
            message.code_sha256 = reader.bytes();
            break;

          case 2:
            message.authorizes_call_contract = reader.bool();
            break;

          case 3:
            message.authorizes_transaction_application = reader.bool();
            break;

          case 4:
            message.authorizes_upload_contract = reader.bool();
            break;

          default:
            reader.skipType(tag & 7);
            break;
        }
      }

      return message;
    }

    code_sha256: Uint8Array | null;
    authorizes_call_contract: bool;
    authorizes_transaction_application: bool;
    authorizes_upload_contract: bool;

    constructor(
      code_sha256: Uint8Array | null = null,
      authorizes_call_contract: bool = false,
      authorizes_transaction_application: bool = false,
      authorizes_upload_contract: bool = false
    ) {
      this.code_sha256 = code_sha256;
      this.authorizes_call_contract = authorizes_call_contract;
      this.authorizes_transaction_application =
        authorizes_transaction_application;
      this.authorizes_upload_contract = authorizes_upload_contract;
    }
  }

  export class busy_state {
    static encode(message: busy_state, writer: Writer): void {
      const unique_name_txid = message.txid;
      if (unique_name_txid !== null) {
        writer.uint32(10);
        writer.bytes(unique_name_txid);
      }
    }

    static decode(reader: Reader, length: i32): busy_state {
      const end: usize = length < 0 ? reader.end : reader.ptr + length;
      const message = new busy_state();

      while (reader.ptr < end) {
        const tag = reader.uint32();
        switch (tag >>> 3) {
          case 1:
            message.txid = reader.bytes();
            break;

          default:
            reader.skipType(tag & 7);
            break;
        }
      }

      return message;
    }

    txid: Uint8Array | null;

    constructor(txid: Uint8Array | null = null) {
      this.txid = txid;
    }
  }

  @unmanaged
  export class page_arguments {
    static encode(message: page_arguments, writer: Writer): void {
      if (message.offset != 0) {
        writer.uint32(8);
        writer.uint32(message.offset);
      }

      if (message.limit != 0) {
        writer.uint32(16);
        writer.uint32(message.limit);
      }
    }

    static decode(reader: Reader, length: i32): page_arguments {
      const end: usize = length < 0 ? reader.end : reader.ptr + length;
      const message = new page_arguments();

      while (reader.ptr < end) {
        const tag = reader.uint32();
        switch (tag >>> 3) {
          case 1:
            message.offset = reader.uint32();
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

    offset: u32;
    limit: u32;

    constructor(offset: u32 = 0, limit: u32 = 0) {
      this.offset = offset;
      this.limit = limit;
    }
  }

  export class sponsor_requests {
    static encode(message: sponsor_requests, writer: Writer): void {
      const unique_name_requests = message.requests;
      for (let i = 0; i < unique_name_requests.length; ++i) {
        writer.uint32(10);
        writer.fork();
        sponsor_request.encode(unique_name_requests[i], writer);
        writer.ldelim();
      }

      if (message.total != 0) {
        writer.uint32(16);
        writer.uint32(message.total);
      }
    }

    static decode(reader: Reader, length: i32): sponsor_requests {
      const end: usize = length < 0 ? reader.end : reader.ptr + length;
      const message = new sponsor_requests();

      while (reader.ptr < end) {
        const tag = reader.uint32();
        switch (tag >>> 3) {
          case 1:
            message.requests.push(
              sponsor_request.decode(reader, reader.uint32())
            );
            break;

          case 2:
            message.total = reader.uint32();
            break;

          default:
            reader.skipType(tag & 7);
            break;
        }
      }

      return message;
    }

    requests: Array<sponsor_request>;
    total: u32;

    constructor(requests: Array<sponsor_request> = [], total: u32 = 0) {
      this.requests = requests;
      this.total = total;
    }
  }

  export class sponsor_event {
    static encode(message: sponsor_event, writer: Writer): void {
      if (message.id != 0) {
        writer.uint32(8);
        writer.uint64(message.id);
      }

      const unique_name_sponsor = message.sponsor;
      if (unique_name_sponsor !== null) {
        writer.uint32(18);
        writer.bytes(unique_name_sponsor);
      }

      if (message.status != 0) {
        writer.uint32(24);
        writer.uint32(message.status);
      }

      if (message.paid != 0) {
        writer.uint32(32);
        writer.uint64(message.paid);
      }

      if (message.fee != 0) {
        writer.uint32(40);
        writer.uint64(message.fee);
      }
    }

    static decode(reader: Reader, length: i32): sponsor_event {
      const end: usize = length < 0 ? reader.end : reader.ptr + length;
      const message = new sponsor_event();

      while (reader.ptr < end) {
        const tag = reader.uint32();
        switch (tag >>> 3) {
          case 1:
            message.id = reader.uint64();
            break;

          case 2:
            message.sponsor = reader.bytes();
            break;

          case 3:
            message.status = reader.uint32();
            break;

          case 4:
            message.paid = reader.uint64();
            break;

          case 5:
            message.fee = reader.uint64();
            break;

          default:
            reader.skipType(tag & 7);
            break;
        }
      }

      return message;
    }

    id: u64;
    sponsor: Uint8Array | null;
    status: u32;
    paid: u64;
    fee: u64;

    constructor(
      id: u64 = 0,
      sponsor: Uint8Array | null = null,
      status: u32 = 0,
      paid: u64 = 0,
      fee: u64 = 0
    ) {
      this.id = id;
      this.sponsor = sponsor;
      this.status = status;
      this.paid = paid;
      this.fee = fee;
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
