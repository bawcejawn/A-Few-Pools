import { runRandom } from "./random-runner";

describe("swap lock random model, seed 2026", () => {
  it("250 random steps keep every lock backed and every fee right", () => {
    runRandom(2026, 250);
  });
});
