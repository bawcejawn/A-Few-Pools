import { runRandom } from "./random-runner";

describe("swap lock random model, seed 31337", () => {
  it("250 random steps keep every lock backed and every fee right", () => {
    runRandom(31337, 250);
  });
});
