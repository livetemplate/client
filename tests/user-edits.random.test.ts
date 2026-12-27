/** @jest-environment node */
import { EditWorld, LOSSES, type Values } from "./helpers/edit-world";
import { numbers, RandomUser } from "./helpers/random-user";

const RUNS = 3000;
const FIRST: Values = { note: "", title: "a", done: false, color: null, tags: [], day: "" };

it(`keeps each text of a random user in ${RUNS} runs, except where the plan permits it`, async () => {
  const user = new RandomUser();
  for (let seed = 1; seed <= RUNS; seed++) {
    const r = numbers(seed);
    const world = new EditWorld(FIRST, { http: r.chance(0.25), onlyLastChoice: r.chance(0.5), reads: r.chance(0.5), drafts: r.chance(0.3) });
    try {
      await user.run(r, world);
    } catch (e) {
      throw new Error(`seed ${seed}: ${(e as Error).message}`);
    }
  }
  console.log(`${RUNS} runs. ${user.report()}`);
  // Without this, the test could pass because a case never came.
  expect(LOSSES.filter((kind) => !user.lost.has(kind))).toEqual([]);
});
