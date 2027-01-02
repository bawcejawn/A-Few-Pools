// Random-step model test, seed 1 (see random-runner.ts for what it checks after every step).
import { runSeed } from "./random-runner";
describe("escrow random", () => { it("seed 1", () => { runSeed(1); }); });
