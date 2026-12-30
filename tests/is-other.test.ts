import type { Values } from "./helpers/edit-world";
import { ClientPage } from "./helpers/edit-page";

const FIRST: Values = { note: "", title: "a", day: "", done: false, color: null, tags: [] };
let page: ClientPage;
let t = 0;
const push = (values: Values) => page.receive({ from: "push", t: ++t, seq: 0, values, reset: [] }, false);
const reply = (n: number, values: Values, result: "accepted" | "refused" = "accepted") => page.receive({ from: n, t: ++t, seq: n, values, result, reset: [] }, false);
const el = (name: string) => page.wrapper.querySelector<HTMLInputElement>(`[name="${name}"]`)!;
const user = (name: string, value: string) => (page.enter(name), page.type(name, value));
const isOther = (name = "note") => page.client.user.hasOtherValue(el(name));

beforeEach(async () => { page = await ClientPage.open(FIRST); });
afterEach(() => page.destroy());

it("a field that the user did not change: not known", () => { push({ title: "b" }); expect(isOther("title")).toBeUndefined(); });
it("a push of a different person", () => { user("note", "mine"); push({ note: "theirs" }); expect(isOther()).toBe(true); });
it("the next push has nothing new: false again", () => { user("note", "mine"); push({ note: "theirs" }); push({ title: "b" }); expect(isOther()).toBe(false); });
it("a push for a different field", () => { user("note", "mine"); push({ title: "b" }); expect(isOther()).toBe(false); });
it("the answer to a save, with a clean text, while the user types on", () => {
  user("note", "mine ");
  const n = page.act("submit", ["note", "title", "day"]);
  user("note", "mine 2");
  reply(n, { note: "mine" });
  expect(isOther()).toBe(false);
});
it("the same for an automatic save", () => {
  user("note", "mine ");
  const n = page.act("automatic", ["note"]);
  user("note", "mine 2");
  reply(n, { note: "mine" });
  expect(isOther()).toBe(false);
});
it("a push brings the text of a save before its answer", () => {
  user("note", "mine");
  page.act("submit", ["note", "title", "day"]);
  user("note", "mine 2");
  push({ note: "mine" });
  expect(isOther()).toBe(false);
});
it("the answer to a refused save", () => {
  user("note", "mine ");
  const n = page.act("submit", ["note", "title", "day"]);
  user("note", "mine 2");
  reply(n, { note: "mine" }, "refused");
  expect(isOther()).toBe(false);
});
it("the answer to an action without this field, for example to open a different record", () => {
  user("note", "mine");
  reply(page.act("click", []), { note: "theirs" });
  expect(isOther()).toBe(true);
});
it("the server goes back to the text from before the edit: it is a different record or person", () => {
  push({ note: "first" });
  user("note", "mine");
  push({ note: "second" });
  push({ note: "first" });
  expect(isOther()).toBe(true);
});
it("the record of the field goes away in the same update", () => {
  user("note", "mine");
  reply(page.act("submit", ["note", "title", "day"]), { note: "mine" });
  page.enter("title");
  push({ note: "theirs" });
  expect([page.shows("note").value, isOther()]).toEqual(["theirs", true]);
});
