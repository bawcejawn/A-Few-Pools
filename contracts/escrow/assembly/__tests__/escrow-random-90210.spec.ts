// Random-step model test, seed 90210 (see random-runner.ts for what it checks after every step).
import { runSeed } from "./random-runner";
describe("escrow random", () => { it("seed 90210", () => { runSeed(90210); }); });
