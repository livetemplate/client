import type { Values } from "./helpers/edit-world";
import { ClientPage } from "./helpers/edit-page";
import { mockSockets } from "./helpers/mock-connect";

const FIRST: Values = { note: "", title: "a", day: "", done: false, color: null, tags: [] };

let page: ClientPage;
let t = 0;
const push = (values: Values, more: { min?: boolean; reset?: string[] } = {}, fails = false) =>
  page.receive({ from: "push", t: ++t, seq: 0, values, reset: [], ...more }, fails);
const reply = (n: number, values: Values = {}, result: "accepted" | "refused" = "accepted", reset: string[] = [], fails = false) =>
  page.receive({ from: n, t: ++t, seq: n, values, result, reset }, fails);
const el = (name: string) => page.wrapper.querySelector<HTMLInputElement>(`[name="${name}"]`)!;
const shows = (name: string) => page.shows(name).value;
/** The actions that went out: the name, and the data. */
const sent = () =>
  mockSockets.flatMap((s) => s.sent.map((m: string) => JSON.parse(m))).filter((m) => !m.action.startsWith("__")).map((m) => [m.action, m.data]);
const user = (name: string, value: string, part = "") => {
  page.enter(name);
  page.type(name, value, part);
};

beforeEach(async () => {
  page = await ClientPage.open(FIRST);
});
afterEach(() => page.destroy());

describe("a text that the user typed", () => {
  it("stays when a different field changes", () => {
    user("note", "mine");
    push({ title: "b" });
    page.enter(undefined);
    push({ title: "c" });
    expect([shows("note"), shows("title")]).toEqual(["mine", "c"]);
  });

  it("stays when the server changes this field, until a save has it", () => {
    user("note", "mine");
    push({ note: "theirs" });
    expect([shows("note"), el("note").defaultValue]).toEqual(["mine", "theirs"]);
    reply(page.act("submit", ["note", "title", "day"]), { note: "MINE" });
    expect(shows("note")).toBe("MINE");
  });

  it("does not get back a letter that the user deleted while a save was open", () => {
    user("note", "ab");
    const n = page.act("automatic", ["note"]);
    user("note", "a");
    reply(n, { note: "ab" });
    expect(shows("note")).toBe("a");
    page.enter(undefined);
    expect(shows("note")).toBe("a");
  });

  it("takes the answer to its automatic save when the user leaves the field", () => {
    user("note", " mine ");
    reply(page.act("automatic", ["note"]), { note: "mine" });
    expect(shows("note")).toBe(" mine ");
    window.dispatchEvent(new Event("blur")); // to a different window
    el("note").dispatchEvent(new FocusEvent("blur"));
    expect(shows("note")).toBe(" mine ");
    page.enter("title");
    expect(shows("note")).toBe("mine");
  });

  it("does not go when the form locks its fieldset", () => {
    const fieldset = document.createElement("fieldset");
    el("note").replaceWith(fieldset);
    fieldset.append(Object.assign(document.createElement("input"), { name: "locked" }));
    const field = el("locked");
    field.focus();
    field.value = " mine ";
    field.dispatchEvent(new Event("input", { bubbles: true }));
    const { user } = page.client;
    user.saveStarts({ n: 1, automatic: true }, { locked: " mine " }, { element: field, event: "input" });
    field.setAttribute("value", "mine");
    user.decide({ from: { n: 1, automatic: true }, ended: [{ n: 1, automatic: true, over: "socket", data: {}, result: "accepted" }] });
    fieldset.disabled = true;
    field.dispatchEvent(new FocusEvent("blur"));
    expect(field.value).toBe(" mine ");
    fieldset.disabled = false;
    page.enter("title");
    expect(field.value).toBe("mine");
  });

  it("stays through a failed update, and the next one decides", () => {
    user("note", "mine");
    push({ note: "theirs", day: "2024-01-01" }, {}, true);
    expect(shows("note")).toBe("mine");
    page.receive({ from: "full", t: ++t, seq: 0, values: {}, reset: [], result: "accepted" }, false);
    expect([shows("note"), shows("day")]).toEqual(["mine", "2024-01-01"]);
  });

  it("stays when its type changes, and goes when the field becomes a different kind", () => {
    const { client, wrapper } = page;
    client.updateDOM(wrapper, { s: [`<input data-key="n" type="`, `" value="`, `">`], 0: "text", 1: "" });
    const field = wrapper.querySelector("input")!;
    field.value = "mine";
    field.dispatchEvent(new Event("input", { bubbles: true }));
    client.updateDOM(wrapper, { 0: "password", 1: "x" });
    expect(field.value).toBe("mine");
    client.updateDOM(wrapper, { 0: "hidden" });
    expect([field.isConnected, field.type, field.value]).toEqual([true, "hidden", "x"]);
    client.updateDOM(wrapper, { 0: "text", 1: "y" });
    expect(field.value).toBe("y");
  });
});

describe("what the page shows without an event", () => {
  it("stays until the server changes its value", () => {
    for (const focused of [false, true]) {
      if (focused) page.enter("note");
      el("note").value = "by a script";
      push({ title: String(focused) });
      expect(shows("note")).toBe("by a script");
      push({ note: `server ${focused}` });
      expect(shows("note")).toBe(`server ${focused}`);
    }
  });

  it("stays after an edit of the user, when a script gives the text a format", () => {
    user("note", "1234");
    el("note").value = "1,234";
    push({ note: "9" });
    expect(shows("note")).toBe("1,234");
  });
});

it("keeps what the user typed before the script was loaded", async () => {
  page.destroy();
  const { attach } = page.client.user;
  page.client.user.attach = () => {};
  el("note").value = "early";
  page.client.user.attach = attach;
  page.client.user.attach(page.wrapper);
  push({ note: "theirs" });
  expect(shows("note")).toBe("early");
});

describe("a composition", () => {
  it("is not disturbed, and the table decides at its end", () => {
    page.enter("note");
    page.compose("note", "k");
    push({ note: "theirs", title: "b" });
    page.compose("note", "ka");
    expect([shows("note"), shows("title")]).toEqual(["ka", "b"]);
    page.endComposition("note");
    expect(shows("note")).toBe("ka");
  });

  it("takes a value that came during it, if the user made nothing", () => {
    page.enter("title");
    page.compose("title", "a");
    push({ title: "b" });
    expect(shows("title")).toBe("a");
    page.endComposition("title");
    expect(shows("title")).toBe("b");
  });

  it("goes at its end after ctx.ResetField", () => {
    page.enter("note");
    page.compose("note", "k");
    push({}, { reset: ["note"] });
    page.compose("note", "ka");
    expect(shows("note")).toBe("ka");
    page.endComposition("note");
    expect(shows("note")).toBe("");
  });
});

describe("a date that is typed only in part", () => {
  it("stays when its value and min change, and gets them when the user leaves it", () => {
    user("day", "", "1");
    push({ day: "2024-01-01" }, { min: true });
    expect(page.shows("day")).toEqual({ value: "", part: "1" });
    expect([el("day").min, el("day").defaultValue]).toEqual(["2000-01-01", ""]);
    page.enter(undefined);
    expect(page.shows("day")).toEqual({ value: "2024-01-01", part: "" });
    expect(el("day").min).toBe("2001-01-01");
  });

  it("keeps its full value when the user types it to the end", () => {
    user("day", "", "1");
    push({ day: "2024-01-01" }, { min: true });
    user("day", "2020-10-10");
    expect(el("day").min).toBe("2001-01-01");
    push({ title: "b" });
    page.enter(undefined);
    expect(shows("day")).toBe("2020-10-10");
  });
});

describe("the caret", () => {
  it("stays with its word, in the field with the focus", () => {
    user("note", "one two");
    el("note").setSelectionRange(4, 7);
    reply(page.act("submit", ["note", "title", "day"]), { note: "zero one two" });
    expect(document.activeElement).toBe(el("note"));
    expect([shows("note"), el("note").selectionStart, el("note").selectionEnd]).toEqual(["zero one two", 9, 12]);
  });

  it("stays when an update changes only a class", () => {
    user("note", "one two");
    el("note").setSelectionRange(2, 3);
    push({ title: "b" });
    expect([el("note").selectionStart, el("note").selectionEnd]).toEqual([2, 3]);
  });
});

describe("a save that waits for a pause in the typing", () => {
  const wait = (name: string, value: string) => {
    page.client.changeAutoWirer.boundFields.set(name, "value");
    page.client.changeAutoWirer.wireElements();
    user(name, value);
  };

  it("goes out before a click", () => {
    wait("note", "mine");
    page.act("click", []);
    expect(sent()).toEqual([["change", { note: "mine" }], ["other", expect.anything()]]);
  });

  it("does not go out when the submit has the field, so an empty answer is the last one", () => {
    wait("note", "mine");
    const n = page.act("submit", ["note", "title", "day"]);
    expect(sent().map(([action]) => action)).toEqual(["save"]);
    reply(n, { note: "" });
    expect(shows("note")).toBe("mine"); // the server never had a different value
    expect(page.client.changeAutoWirer.waiting.size).toBe(0);
  });

  it("goes out before a submit of a different form", () => {
    wait("note", "mine");
    const form = document.createElement("form");
    form.setAttribute("name", "search");
    page.wrapper.append(form);
    form.dispatchEvent(new SubmitEvent("submit", { bubbles: true, cancelable: true }));
    expect(sent().map(([action]) => action)).toEqual(["change", "search"]);
  });

  it("has no text of a date that is typed only in part", () => {
    wait("day", "2020-10-10");
    user("day", "", "1");
    page.act("click", []);
    expect(sent().map(([action]) => action)).toEqual(["other"]);
  });
});

describe("a chat, whose form is empty after each message", () => {
  beforeEach(async () => {
    page.destroy();
    page = await ClientPage.open(FIRST, false);
  });

  it("empties the sent text", () => {
    user("note", "hello");
    reply(page.act("submit", ["note", "title", "day"]));
    expect(shows("note")).toBe("");
  });

  it("keeps the text that the user typed after the submit", () => {
    user("title", "sent");
    user("note", "hello");
    const n = page.act("submit", ["note", "title", "day"]);
    user("note", "hello again");
    reply(n);
    expect([shows("note"), shows("title")]).toEqual(["hello again", "a"]);
    push({ title: "b" });
    expect(shows("note")).toBe("hello again");
  });

  it("does not bring the text back with a slow answer to an earlier save", () => {
    user("note", "hello");
    const save = page.act("automatic", ["note"]);
    const enter = page.act("submit", ["note", "title", "day"]);
    reply(save, { note: "hello" });
    reply(enter, { note: "" });
    expect(shows("note")).toBe("");
  });
});

describe("ctx.ResetField", () => {
  it("empties a field that is already empty on the server", () => {
    user("note", "mine");
    reply(page.act("click", []), {}, "accepted", ["note"]);
    expect(shows("note")).toBe("");
  });

  it("keeps the text that the user typed after the click", () => {
    user("note", "mine");
    const n = page.act("click", []);
    user("note", "mine, later");
    reply(n, {}, "accepted", ["note"]);
    expect(shows("note")).toBe("mine, later");
  });

  it("replaces an edit in a push, and a text that a script set", () => {
    user("note", "mine");
    el("title").value = "by a script";
    push({}, { reset: ["note", "title"] });
    expect([shows("note"), shows("title")]).toEqual(["", "a"]);
  });

  it("takes both fields with one name, and leaves an unknown and an empty name", () => {
    page.client.updateDOM(page.wrapper, { s: [`<input name="note"><input name="note"><input name="title">`] });
    const [, second] = page.wrapper.querySelectorAll<HTMLInputElement>("input");
    user("note", "mine");
    second.value = "mine too";
    user("title", "stays");
    page.client.user.decide({ from: "push", reset: ["", "nothing"] });
    expect([shows("note"), second.value, shows("title")]).toEqual(["mine", "mine too", "stays"]);
    page.client.user.decide({ from: "push", reset: ["note"] });
    expect([shows("note"), second.value, shows("title")]).toEqual(["", "", "stays"]);
  });
});

describe("a form of a different record", () => {
  const form = (id: string, text: string) => ({ s: [`<form data-key="`, `"><input name="note" value="`, `"></form>`], 0: id, 1: text });

  it("does not have the text for the first record", () => {
    const { client, wrapper } = page;
    client.updateDOM(wrapper, { s: ["", ""], 0: form("1", "") });
    user("note", "for record 1");
    client.updateDOM(wrapper, { 0: { 0: "2" } });
    expect(shows("note")).toBe("");
  });
});

it("a save of lvt-on:input is automatic, and one of lvt-on:change is not", () => {
  const field = el("note");
  field.setAttribute("lvt-on:input", "typed");
  field.setAttribute("lvt-on:change", "chose");
  page.client.eventDelegator.setupEventDelegation();
  user("note", "x");
  field.dispatchEvent(new Event("change", { bubbles: true }));
  const { actions } = page.client;
  expect(sent().map(([action]) => action)).toEqual(["typed", "chose"]);
  expect([actions.isAutomatic(1), actions.isAutomatic(2)]).toEqual([true, false]);
});
