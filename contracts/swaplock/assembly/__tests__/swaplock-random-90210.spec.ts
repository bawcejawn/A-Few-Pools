import { runRandom } from "./random-runner";

describe("swap lock random model, seed 90210", () => {
  it("250 random steps keep every lock backed and every fee right", () => {
    runRandom(90210, 250);
  });
});
