const path = require("path");
const { MockVM } = require("@koinos/mock-vm");

module.exports = {
  /**
   * A set of globs passed to the glob package that qualify typescript files for testing.
   */
  include: ["node_modules/@as-pect/assembly/assembly/index.ts"],
  /**
   * A set of globs passed to the glob package that quality files to be added to each test.
   */
  add: ["assembly/__tests__/**/*.include.ts"],
  /**
   * All the compiler flags needed for this test suite. Make sure that a binary file is output.
   */
  flags: {
    /** To output a wat file, uncomment the following line. */
    // "--textFile": ["output.wat"],
    /** A runtime must be provided here. */
    "--runtime": ["incremental"],
  },
  /**
   * A set of regexp that will disclude source files from testing.
   */
  disclude: [/node_modules/],
  /**
   * Add your required AssemblyScript imports here.
   */
  async instantiate(memory, createImports, instantiate, binary) {
    const mockVM = new MockVM();
    // On the chain every call runs in a transaction that has an id; the mock has none until a spec sets one, and then
    // System.getTransactionField("id") fails. The pool's busy flag names the transaction (AB-219), so a spec that sets
    // none runs in this one. A spec's own MockVM.setTransaction always wins. Test harness only.
    const { METADATA_SPACE, TRANSACTION_KEY } = require("@koinos/mock-vm/src/constants");
    const { koinos } = require("@koinos/proto-js");
    const aTransaction = koinos.protocol.transaction.encode({ id: Buffer.concat([Buffer.from([0x12, 0x20]), Buffer.alloc(32, 7)]) }).finish();
    const getObject = mockVM.db.getObject.bind(mockVM.db);
    mockVM.db.getObject = (space, key) => getObject(space, key)
      || (space === METADATA_SPACE && Buffer.from(key).equals(Buffer.from(TRANSACTION_KEY)) ? koinos.chain.database_object.create({ exists: true, value: aTransaction }) : null);
    const myImports = {
      wasi_snapshot_preview1: { fd_write: () => {}, proc_exit: () => {} },
      env: { memory, ...mockVM.getImports() },
    };
    // The mock answers calls to other contracts from a list the spec queues, one per call. Two reads the pool makes around
    // them are answered here instead, so a spec queues only transfers:
    // - balance_of(this pool) counts every transfer to and from the pool that was answered "ok", in full. A spec that wants
    //   a token that moves something else queues that transfer's answer with the amount that really reached or left the
    //   pool as 8 bytes (little-endian). Kept in the mock's own database, so reset and rollback undo it with the rest.
    //   A spec that writes reserves straight into storage writes these balances too ("held by the pool: " + the token's
    //   address in hex, as decimal text). A balance written as "broken" makes any balance_of of that token fail.
    // - a Share lock's get_settings() names this pool, unless the spec queued an answer of its own (an error or bytes).
    // No spec sees these two in the list of calls made. The real answers are tested on the local chain (integration/).
    // Test harness only.
    const K = require("@koinos/mock-vm/src/constants");
    const { chain } = koinos, META = METADATA_SPACE, CALL = chain.system_call_id.call;
    const listOf = key => { const o = mockVM.db.getObject(META, key); return o ? chain.list_type.decode(o.value).values : null; };
    const putList = (key, values) => mockVM.db.putObject(META, key, chain.list_type.encode({ values }).finish());
    const uint = b => { let v = 0n, i = 1, s = 0n; if (!b.length) return 0n; do { v |= BigInt(b[i] & 127) << s; s += 7n; } while (b[i++] & 128); return v; }; // field 1, varint
    const varint = n => { const o = [8]; do { o.push(Number(n & 127n) | (n > 127n ? 128 : 0)); n >>= 7n; } while (n); return Buffer.from(o); };
    const heldKey = token => Buffer.from("held by the pool: " + token);
    const held = token => { const o = mockVM.db.getObject(META, heldKey(token)); return o ? BigInt(Buffer.from(o.value).toString()) : 0n; };
    const broken = token => { const o = mockVM.db.getObject(META, heldKey(token)); return !!o && Buffer.from(o.value).toString() === "broken"; };
    const invoke = myImports.env.invoke_system_call;
    myImports.env.invoke_system_call = (sid, retPtr, retLen, argPtr, argLen, retBytes) => {
      if (sid !== CALL) return invoke(sid, retPtr, retLen, argPtr, argLen, retBytes);
      const c = chain.call_arguments.decode(Buffer.from(new Uint8Array(mockVM.memory.buffer, argPtr, argLen)));
      const self = Buffer.from((mockVM.db.getObject(META, K.CONTRACT_ID_KEY) || { value: [] }).value), token = Buffer.from(c.contract_id).toString("hex");
      const queue = listOf(K.CALL_CONTRACT_RESULTS_KEY), next = queue && queue.length ? chain.exit_arguments.decode(queue[0].bytes_value) : null;
      const own = next && (next.code || (next.res && next.res.object && next.res.object.length));
      let answer = null;
      if (c.entry_point === 0x5c721497) {
        if (!Buffer.from(c.args).equals(Buffer.concat([Buffer.from([10, self.length]), self]))) throw new Error("a spec's contract asked for the balance of another account than itself");
        if (broken(token)) throw new Error("balance_of of a broken token was called");
        if (held(token) < 0n) throw new Error("a spec's pool paid out more than it held");
        answer = held(token) ? varint(held(token)) : Buffer.alloc(0); // nothing: no bytes, as a real token answers
      }
      else if (c.entry_point === 0xf2dddcff && !own) answer = Buffer.concat([Buffer.from([10, self.length]), self]);
      if (answer) {
        const calls = listOf(K.CALL_CONTRACT_ARGUMENTS_KEY);
        putList(K.CALL_CONTRACT_RESULTS_KEY, [{ bytes_value: chain.exit_arguments.encode({ code: 0, res: { object: answer } }).finish() }, ...(queue || [])]);
        const r = invoke(sid, retPtr, retLen, argPtr, argLen, retBytes);
        putList(K.CALL_CONTRACT_ARGUMENTS_KEY, calls || []);
        return r;
      }
      const r = invoke(sid, retPtr, retLen, argPtr, argLen, retBytes);
      const a = Buffer.from(c.args), at = 27 + 2; // transfer(from = field 1, to = field 2, value = field 3): two 25-byte addresses
      const into = a.subarray(at, at + 25).equals(self), out = a.subarray(2, 27).equals(self);
      if (c.entry_point === 0x27f576ca && next && !next.code && into !== out && !broken(token)) {
        const moved = own ? Buffer.from(next.res.object).readBigUInt64LE() : uint(a.subarray(at + 25));
        mockVM.db.putObject(META, heldKey(token), Buffer.from(String(held(token) + (into ? moved : -moved))));
      }
      return r;
    };
    const instance = await instantiate(binary, createImports(myImports));
    // mock-vm keeps a view of memory; grow up front so it never goes stale. 2048 pages (was 512): the AB-123 upload
    // reads allocate a big system buffer, and with less room the extra garbage collection frees objects only the mock
    // still points at (seen as random "index out of range" decode failures in later specs). Test harness only.
    instance.exports.memory.grow(2048);
    mockVM.setInstance(instance);
    return instance;
  },
  // wasi: {
  //   // pass args here
  //   args: [],
  //   // inherit from env
  //   env: process.env,
  //   preopens: {
  //     // put your preopen's here
  //   },
  //   // let as-pect finish what it needs to finish
  //   returnOnExit: false,
  // },
  /** Enable code coverage. */
  coverage: [],
  /**
   * Specify if the binary wasm file should be written to the file system.
   */
  outputBinary: false,
};
