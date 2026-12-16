// Random-step model test, seed 4242 (see random-runner.ts for what it checks after every step).
import { runSeed } from "./random-runner";
describe("escrow random", () => { it("seed 4242", () => { runSeed(4242); }); });
