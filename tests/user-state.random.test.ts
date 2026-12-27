/**
 * The random user of user-edits.random.test.ts, with the real client and a real form. The
 * log of EditWorld knows what the user typed and what the server got, and it never reads
 * the record of the client.
 */
import { ClientPage } from "./helpers/edit-page";
import { EditWorld } from "./helpers/edit-world";
import { numbers, RandomUser } from "./helpers/random-user";

const RUNS = Number(process.env.USER_STATE_RUNS ?? 150);
const FIRST_SEED = Number(process.env.USER_STATE_SEED ?? 1);
const FIRST = { note: "", title: "a", day: "", done: false, color: null, tags: [] };

it(`keeps each text of a random user in ${RUNS} runs, except where the plan permits it`, async () => {
  const user = new RandomUser();
  for (let seed = FIRST_SEED; seed < FIRST_SEED + RUNS; seed++) {
    const page = await ClientPage.open(FIRST);
    try {
      await user.run(numbers(seed), new EditWorld(FIRST, { page, onlyLastChoice: true, reads: seed % 2 === 0 }));
    } catch (e) {
      throw new Error(`seed ${seed}: ${(e as Error).message}`);
    } finally {
      page.destroy();
    }
  }
  console.log(user.report());
}, 1_000 * RUNS);
