import { runRandom } from "./random-runner";

describe("swap lock random model, seed 4242", () => {
  it("250 random steps keep every lock backed and every fee right", () => {
    runRandom(4242, 250);
  });
});
