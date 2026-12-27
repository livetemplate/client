import type { Values } from "./helpers/edit-world";
import { ClientPage } from "./helpers/edit-page";
import { LiveTemplateClient } from "../livetemplate-client";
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
    user("day", "0002-10-10");
    expect(el("day").min).toBe("2000-01-01"); // a write would start the year again
    push({ day: "2024-02-02" });
    user("day", "2020-10-10");
    push({ title: "b" });
    page.enter(undefined);
    expect([el("day").min, el("day").defaultValue]).toEqual(["2001-01-01", "2024-02-02"]);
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

it("a field does not keep the value of a failed update", () => {
  const n = page.act("submit", ["note", "title", "day"]);
  push({}, { reset: ["note"] });
  push({ note: "never" }, { min: true }, true);
  reply(n, { note: FIRST.note });
  page.receive({ from: "full", t: ++t, seq: n, values: { ...FIRST }, reset: [] }, false);
  expect(shows("note")).toBe(FIRST.note);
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

  it("that Change() reads and does not store leaves the text, until a different person changed it and the user left", () => {
    const answer = (n: number) => page.client.receive(JSON.stringify({ tree: {}, meta: { success: true, errors: {}, action: "change" }, answers: n, read: ["note"] }));
    user("note", "mine");
    push({ note: "theirs" });
    answer(page.act("automatic", ["note"]));
    push({ title: "b" });
    expect(shows("note")).toBe("mine");
    page.enter("title");
    expect(shows("note")).toBe("mine");
    push({ title: "c" });
    expect(shows("note")).toBe("theirs");
  });

  it("goes out again, but only one time, if the socket closes before its answer", () => {
    wait("note", "mine");
    page.act("automatic", ["note"]);
    const again = () => {
      page.close();
      page.connect();
      page.receive({ from: "connect", t: ++t, seq: 0, values: { ...FIRST }, reset: [] }, false);
      return sent().map(([, data]) => data.note);
    };
    expect(again()).toEqual(["mine", "mine"]);
    expect(shows("note")).toBe("mine");
    expect(again()).toEqual(["mine", "mine"]);
  });

  it("goes out over the next socket if it was typed without a connection", async () => {
    const request = jest.spyOn(globalThis, "fetch").mockClear().mockRejectedValue(new TypeError("Failed to fetch"));
    page.close();
    wait("note", "mine");
    page.act("automatic", ["note"]);
    await new Promise((done) => setTimeout(done));
    expect(request).toHaveBeenCalledTimes(1);
    expect(sent()).toEqual([]);
    page.connect();
    page.receive({ from: "connect", t: ++t, seq: 0, values: { ...FIRST }, reset: [] }, false);
    expect(sent()).toEqual([["change", { note: "mine" }]]);
    request.mockRestore();
  });

  it("does not go out again before a click, because a different person can have changed the field", async () => {
    const request = jest.spyOn(globalThis, "fetch").mockClear().mockRejectedValue(new TypeError("Failed to fetch"));
    page.close();
    wait("note", "mine");
    page.act("automatic", ["note"]);
    await new Promise((done) => setTimeout(done));
    page.act("click", []);
    await new Promise((done) => setTimeout(done));
    expect(request.mock.calls.map(([, init]) => JSON.parse(init!.body as string).action)).toEqual(["change", "other"]);
    page.connect();
    page.receive({ from: "connect", t: ++t, seq: 0, values: { ...FIRST, note: "theirs" }, reset: [] }, false);
    expect(sent()).toEqual([]);
    request.mockRestore();
  });

  it("does not go out again if the server has its text", () => {
    wait("note", "mine");
    page.act("automatic", ["note"]);
    page.close();
    page.connect();
    page.receive({ from: "connect", t: ++t, seq: 0, values: { ...FIRST, note: "mine" }, reset: [] }, false);
    expect(sent()).toEqual([["change", { note: "mine" }]]);
  });

  it("does not bring its text back, if it went out when the server had the text already", () => {
    wait("note", "mine");
    push({ note: "mine" }, { reset: ["note"] });
    const n = page.act("automatic", ["note"]);
    user("note", "");
    page.enter(undefined);
    push({ note: "" });
    reply(n, { note: "mine" });
    expect(shows("note")).toBe("");
  });

  it("does not go out again over the newer text of a different person", () => {
    wait("note", "mine");
    page.act("automatic", ["note"]);
    page.close();
    page.connect();
    page.receive({ from: "connect", t: ++t, seq: 0, values: { ...FIRST, note: "theirs" }, reset: [] }, false);
    expect(sent()).toEqual([["change", { note: "mine" }]]);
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

  it("empties a text that was composed when the submit came", () => {
    page.compose("note", "hello");
    const n = page.act("submit", ["note", "title", "day"]);
    page.endComposition("note");
    reply(n);
    expect(shows("note")).toBe("");
  });

  it.each(["alone", "beside a newer text"])("shows the date that the server stored, not the one from before: %s", (how) => {
    user("day", "2020-10-10");
    const n = page.act("submit", ["note", "title", "day"]);
    if (how !== "alone") {
      user("note", "newer");
      page.enter("day");
    }
    reply(n, { day: "2020-10-10" });
    expect([shows("day"), el("day").defaultValue]).toEqual(["2020-10-10", "2020-10-10"]);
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

describe("a checkbox, a radio group and a select", () => {
  const CHOICES: [string, unknown, unknown][] = [
    ["done", true, false],
    ["color", "red", "blue"],
    ["tags", ["x"], ["y"]],
  ];

  it.each([["done", false, true], ...CHOICES.slice(1)])("%s: the choice of the user stays, until the server has it", (name, mine, theirs) => {
    push({ [name]: theirs } as Values);
    expect(shows(name)).toEqual(theirs);
    page.type(name, mine as string);
    push({ [name]: FIRST[name] });
    expect(shows(name)).toEqual(mine);
    reply(page.act("submit", [name]), { [name]: theirs } as Values);
    expect(shows(name)).toEqual(theirs);
  });

  it.each(CHOICES)("%s: goes back with ctx.ResetField", (name, mine) => {
    page.type(name, mine as string);
    reply(page.act("click", []), {}, "accepted", [name]);
    expect(shows(name)).toEqual(FIRST[name]);
  });

  it.each(CHOICES)("%s: goes back after a submit, but not a choice from after it", async (name, mine) => {
    page.destroy();
    page = await ClientPage.open(FIRST, false);
    page.type(name, mine as string);
    reply(page.act("submit", [name]));
    expect(shows(name)).toEqual(FIRST[name]);
    const n = page.act("submit", [name]);
    page.type(name, mine as string);
    reply(n);
    expect(shows(name)).toEqual(mine);
  });

  const select = (...options: string[]) => ({ s: [`<select name="s" lvt-on:change="pick">`, `</select>`], 0: { s: options.map((o) => `<option${o}</option>`) } });
  const show = (tree: unknown) => page.client.updateDOM(page.wrapper, tree);
  const choose = (value: string) => {
    el("s").value = value;
    el("s").dispatchEvent(new Event("change", { bubbles: true }));
  };

  it("a select keeps the choice if the app does not write selected, also when its options change", () => {
    show(select(">a", ">b", ">c"));
    choose("b");
    show(select(">new", ">c", ">b"));
    expect(el("s").value).toBe("b");
    show(select(` value="1">c`, ` value="b">B`));
    expect(el("s").value).toBe("b");
  });

  it("a select keeps the first option that the user chose, also after the server marks it", () => {
    show(select(">a", ">b"));
    choose("b");
    page.client.user.saveStarts({ n: 1, automatic: false }, { s: "b" });
    choose("a");
    show(select(" selected>a", ">b"));
    show(select(">a", " selected>b"));
    expect(el("s").value).toBe("a");
  });

  it("a select keeps the first option that the user chose, also after each mark went", () => {
    show(select(">a", ">b", " selected>c"));
    choose("a");
    show(select(">a", ">b", ">c"));
    show(select(">a", " selected>b", ">c"));
    expect(el("s").value).toBe("a");
  });

  it.each([
    ["ends", false, "b"],
    ["that a script cancels keeps", true, "a"],
  ])("a reset of the form %s the choice of the first option, also after each mark went", (_, cancelled, value) => {
    const form = (...options: string[]) => ({ s: ["<form>", "</form>"], 0: select(...options) });
    show(form(">a", ">b", " selected>c"));
    choose("a");
    show(form(">a", ">b", ">c"));
    const element = page.wrapper.querySelector("form")!;
    if (cancelled) element.addEventListener("reset", (e) => e.preventDefault());
    element.reset();
    show(form(">a", " selected>b", ">c"));
    expect(el("s").value).toBe(value);
  });

  it("a select shows what the server says when the chosen option goes", () => {
    show(select(">a", ">b", ">c"));
    choose("b");
    show(select(">a", " selected>c"));
    expect(el("s").value).toBe("c");
  });

  it("a select goes back to its first option with ctx.ResetField", () => {
    show(select(">a", ">b"));
    choose("b");
    page.client.user.decide({ from: "push", reset: ["s"] });
    expect(el("s").value).toBe("a");
  });

  const radio = (value: string, more = "") => `<input type="radio" name="r" value="${value}"${more}>`;
  const ticked = () => Array.from(page.wrapper.querySelectorAll<HTMLInputElement>("input:checked"), (r) => r.value);
  const click = (value: string, at = 0) => page.wrapper.querySelectorAll<HTMLInputElement>(`[value="${value}"]`)[at].click();

  it("two groups with one name in two forms are two fields", () => {
    const form = (mark: string) => `<form>${radio("a", mark)}${radio("b")}</form>`;
    show({ s: ["", "", ""], 0: { s: [form("")] }, 1: { s: [form("")] } });
    click("b", 0);
    show({ 0: { s: [form(" checked")] }, 1: { s: [form(" checked")] } });
    expect(ticked()).toEqual(["b", "a"]);
  });

  it("a group keeps the choice when an update brings a new button, or takes the first one away", () => {
    show({ s: ["<form>", "</form>"], 0: { s: [radio("a"), radio("b")] } });
    click("b");
    show({ 0: { s: [radio("a"), radio("b"), radio("c", " checked")] } });
    expect(ticked()).toEqual(["b"]);
    show({ 0: { s: [radio("b"), radio("c", " checked"), radio("d")] } });
    expect(ticked()).toEqual(["b"]);
    click("d");
    show({ 0: { s: [radio("b", " checked"), radio("c"), radio("d")] } });
    expect(ticked()).toEqual(["d"]);
  });

  it("a group shows the button of the server when the chosen one goes", () => {
    show({ s: ["<form>", "</form>"], 0: { s: [radio("a", " checked"), radio("b")] } });
    click("b");
    show({ 0: { s: [radio("a", " checked"), radio("c")] } });
    expect(ticked()).toEqual(["a"]);
  });

  it("a button of the group that does not have the choice any more sends no save", () => {
    const { changeAutoWirer } = page.client;
    changeAutoWirer.boundFields.set("color", "attribute");
    changeAutoWirer.wireElements();
    for (const color of ["red", "blue", "red"]) page.type("color", color);
    page.act("click", []);
    expect(sent()).toEqual([["change", { color: "red" }], ["other", expect.anything()]]);
  });
});

describe("lvt-on:click of a checkbox or a radio button", () => {
  const box = (more = "") => ({ s: [`<input type="checkbox" name="c" lvt-on:click="toggle"`, `><p>`, `</p>`], 0: more, 1: "" });
  /** The number of the click. */
  const click = (el: HTMLElement): number => {
    el.click();
    return page.client.actions.newest;
  };
  const answer = (n: number, tree: unknown, success = true) =>
    page.client.receive(JSON.stringify({ tree, answers: n, meta: { success, errors: {}, action: "toggle" } }));

  beforeEach(() => {
    page.client.updateDOM(page.wrapper, box());
    page.client.eventDelegator.setupEventDelegation();
  });

  it("goes back if the server refuses it", () => {
    const n = click(el("c"));
    expect(el("c").checked).toBe(true);
    push({}); // a push during the wait changes nothing
    expect(el("c").checked).toBe(true);
    answer(n, { 1: "refused" }, false);
    expect(el("c").checked).toBe(false);
  });

  it("stays if the server accepts it", () => {
    answer(click(el("c")), { 0: " checked" });
    expect(el("c").checked).toBe(true);
  });

  it("stays if the template never writes the tick, but not after a refusal", () => {
    page.client.updateDOM(page.wrapper, { s: ['<input type="checkbox" name="d" lvt-on:click="toggle"><p>', "</p>"], 0: "" });
    answer(click(el("d")), { 0: "one" }, false);
    expect(el("d").checked).toBe(false);
    answer(click(el("d")), { 0: "two" });
    expect(el("d").checked).toBe(true);
  });

  it("does not go back with the answer to the first of two clicks", () => {
    const first = click(el("c"));
    const second = click(el("c"));
    answer(first, { 0: " checked" });
    expect(el("c").checked).toBe(false);
    answer(second, { 0: "" });
    expect(el("c").checked).toBe(false);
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
  // Core says which fields the app read.
  const asks = mockSockets.flatMap((s) => s.sent.map((m: string) => JSON.parse(m))).filter((m) => !m.action.startsWith("__")).map((m) => m.reads);
  expect(asks).toEqual([true, true]);
});

describe("the caret, before the user typed something", () => {
  const field = (html: string) => {
    page.destroy();
    document.body.innerHTML = `<div data-lvt-id="w"></div>`;
    const wrapper = document.body.firstElementChild as HTMLElement;
    const client: any = new LiveTemplateClient();
    const [before, behind] = html.split("|");
    const show = (value: string) => client.updateDOM(wrapper, { s: [before, behind], 0: value });
    show("one two");
    const el = wrapper.firstElementChild as HTMLInputElement;
    el.focus();
    return { el, show };
  };

  it.each([[`<input value="|">`], [`<textarea>|</textarea>`]])("stays with its words: %s", (html) => {
    const { el, show } = field(html);
    el.setSelectionRange(3, 3);
    show("zero one two three");
    expect([el.value, el.selectionStart, el.selectionEnd]).toEqual(["zero one two three", 8, 8]);
    el.select();
    show("four");
    expect([el.value, el.selectionStart, el.selectionEnd]).toEqual(["four", 0, 4]);
  });

  it("is unknown in a number field, so the new number waits until the user leaves", () => {
    const { el, show } = field(`<input type="number" value="|">`);
    show("12");
    expect([el.value, el.defaultValue]).toEqual(["", "12"]);
    el.blur();
    expect(el.value).toBe("12");
  });

  // A number field shows "1." and its value is "1", so to write the value takes the dot away.
  it.each([["number", "1"], ["email", "a@b.c"], ["url", "a:b"]])("is not touched in a %s field after the first letter", (type, text) => {
    const { el, show } = field(`<input type="${type}" value="|">`);
    el.value = text;
    el.dispatchEvent(new Event("input", { bubbles: true }));
    const write = jest.spyOn(HTMLInputElement.prototype, "value", "set");
    try {
      show("");
      show("7");
      expect(write.mock.contexts.filter((c) => c === el)).toEqual([]);
    } finally {
      write.mockRestore();
    }
    expect(el.value).toBe(text);
  });
});
