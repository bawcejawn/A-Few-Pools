// Random-step model test, seed 31337 (see random-runner.ts for what it checks after every step).
import { runSeed } from "./random-runner";
describe("escrow random", () => { it("seed 31337", () => { runSeed(31337); }); });
