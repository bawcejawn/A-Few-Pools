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
