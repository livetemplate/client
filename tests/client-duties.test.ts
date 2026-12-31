/** What the real client owes an act that waits: `flush` at a break, `update` and `forget` (M5e decision 10). */
import type { Values } from "./helpers/edit-world";
import { ClientPage, waitingSaves } from "./helpers/edit-page";
import { mockSockets } from "./helpers/mock-connect";
import { EarlyLinks } from "../dom/early-links";

const FIRST: Values = { note: "", title: "a", day: "", done: false, color: null, tags: [] };
let page: ClientPage;
/** The data of each save that went over HTTP. */
let posted: unknown[];
/** Ends each request: true if the server answers it. */
let requests: ((isUp: boolean) => void)[];
let t: number;

const tick = () => new Promise((done) => setTimeout(done, 2));
const user = (name: string, value: string) => (page.enter(name), page.type(name, value));
const socket = () => mockSockets[mockSockets.length - 1];
const overSocket = () => socket().sent.map((m) => JSON.parse(m)).filter((m) => m.action === "change").map((m) => m.data);
const fromServer = (values: Values) => page.receive({ from: "connect", t: ++t, seq: 0, values: { ...FIRST, ...values }, reset: [] }, false);

beforeEach(async () => {
  page = await ClientPage.open(FIRST);
  [posted, requests, t] = [[], [], 0];
  const fetch = globalThis.fetch as unknown as jest.Mock;
  fetch.mockImplementation((_: string, options: RequestInit = {}) => {
    const reply = (text: string) => ({ ok: true, status: 200, headers: new Map(), text: async () => text });
    if (options.method !== "POST") return Promise.resolve(reply("{}"));
    posted.push(JSON.parse(options.body as string).data);
    return new Promise((resolve, reject) => {
      const answer = JSON.stringify({ tree: {}, meta: { success: true, errors: {}, action: "change" } });
      requests.push((isUp) => (isUp ? resolve(reply(answer)) : reject(new TypeError("no network"))));
    });
  });
});
afterEach(() => page.destroy());

/** The user types, and the connection ends during the pause. */
function breaks(text = "mine"): void {
  user("note", text);
  socket().close();
}

it("goes one time, over HTTP, when the server answers", async () => {
  breaks();
  expect(posted).toEqual([{ note: "mine" }]);
  requests[0](true);
  await tick();
  page.connect();
  fromServer({ note: "mine" });
  expect([posted.length, overSocket()]).toEqual([1, []]);
});

it.each([["before", true], ["after", false]])("goes one more time over the new socket, if its request fails %s the socket opens", async (_, isFirst) => {
  breaks();
  if (isFirst) requests[0](false);
  await tick();
  page.connect();
  if (!isFirst) requests[0](false);
  await tick();
  fromServer({});
  expect(overSocket()).toEqual([{ note: "mine" }]);
  fromServer({});
  expect(overSocket()).toHaveLength(1);
});

it("goes one more time after each break, for each new save", async () => {
  for (const [i, text] of ["one", "two"].entries()) {
    breaks(text);
    requests[i](false);
    await tick();
    page.connect();
    fromServer({});
    expect(overSocket()).toEqual([{ note: text }]);
  }
});

it("does not go into a different record", async () => {
  breaks();
  requests[0](false);
  await tick();
  page.connect();
  fromServer({ note: "theirs", title: "b" });
  expect([posted, overSocket()]).toEqual([[{ note: "mine" }], []]);
});

it("drops a save if the client shows the value of the server in the field, as after ctx.ResetField", () => {
  user("note", "mine");
  expect(waitingSaves()).toHaveLength(1);
  page.receive({ from: "push", t: ++t, seq: 0, values: { ...FIRST, note: "theirs" }, reset: ["note"] }, false);
  expect([page.shows("note").value, waitingSaves()]).toEqual(["theirs", []]);
});

// The page keeps the text of the user in the field of the new record. So `update` and `isOther` tell.
it("gives an act that waits the values of before, if an update opens a different record", () => {
  const client = page.client;
  const sent: any[] = [];
  client.send = (message: any) => void sent.push(message.data);
  const open = (id: string, title: string) => client.updateDOM(page.wrapper, {
    s: [`<form name="open" lvt-mod:debounce="1"><input type="hidden" name="id" value="`, `"><input name="t" value="`, `"><button>Open</button></form>`],
    0: id, 1: title,
  });
  open("1", "a");
  jest.useFakeTimers();
  const field = page.wrapper.querySelector<HTMLInputElement>("[name=t]")!;
  field.focus();
  field.value = "mine";
  field.dispatchEvent(new Event("input", { bubbles: true }));
  page.wrapper.querySelector("button")!.click();
  open("2", "theirs");
  jest.advanceTimersByTime(300);
  jest.useRealTimers();
  expect(sent).toEqual([{ id: "1", t: "mine" }]);
});

// A button of a component library says `type = "submit"` and has no `.form`.
it("sends the click of a custom element whose type is submit", () => {
  page.client.updateDOM(page.wrapper, { s: [`<x-button lvt-on:click="preview">Preview</x-button>`, ``], 0: "" });
  const button = page.wrapper.querySelector("x-button") as HTMLElement & { type?: string };
  button.type = "submit";
  button.click();
  expect(socket().sent.map((m) => JSON.parse(m).action)).toContain("preview");
});

it("the early fetch of links is the last step of connect, so an error there stops nothing else", async () => {
  page.destroy();
  jest.spyOn(EarlyLinks.prototype, "start").mockImplementationOnce(() => { throw new Error("planted"); });
  await expect(ClientPage.open(FIRST)).rejects.toThrow("planted");
  document.dispatchEvent(new Event("visibilitychange")); // the client then sends a ping
  expect(socket().sent.map((m) => JSON.parse(m).action)).toContain("__ping__");
});
