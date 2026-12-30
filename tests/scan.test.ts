/**
 * After an update, the client looks for lvt-* attributes only in the elements that
 * came since the last look, and in those that the update gave a new lvt-* attribute.
 */
import { LiveTemplateClient } from "../livetemplate-client";
import { __resetRegistryForTesting, registerAttribute } from "../attribute-registry";
import { DEFAULT_CHANGE_DEBOUNCE_MS } from "../constants";
import { installFetchStub, installMockWebSocket, mockSockets } from "./helpers/mock-connect";

const HOVER = 'lvt-el:addClass:on:mouseenter="on"';
const COPY = 'lvt-x:copy="x"';
const list = (item: string[], ...rows: object[]) => ({
  s: ["<ul>", "</ul><i>", "</i>"],
  0: { s: item, d: rows, m: { idKey: "0" } },
  1: "1",
});
const ROW = [`<li data-key="`, `" ${HOVER} ${COPY}>`, "</li>"];

let clients: any[];

beforeEach(() => {
  installMockWebSocket();
  installFetchStub();
  history.replaceState(null, "", "/test");
  __resetRegistryForTesting();
  document.body.replaceChildren();
  clients = [];
});
afterEach(() => {
  clients.forEach((client) => client.disconnect());
  jest.restoreAllMocks();
});

function newWrapper(html: string): HTMLElement {
  const wrapper = document.createElement("div");
  wrapper.setAttribute("data-lvt-id", `scan-${clients.length}`);
  wrapper.innerHTML = html;
  document.body.append(wrapper);
  return wrapper;
}
async function open(): Promise<void> {
  const tick = () => new Promise((done) => setTimeout(done));
  await tick();
  mockSockets[mockSockets.length - 1].simulateOpen();
  await tick();
}
/** A client as an app has it: the server sent the page, then the socket opened. */
async function connected(html = "") {
  const wrapper = newWrapper(html);
  const client: any = new LiveTemplateClient({ logLevel: "silent" } as any);
  clients.push(client);
  const connecting = client.connect(`[data-lvt-id="${wrapper.dataset.lvtId}"]`);
  await open();
  await connecting;
  return { client, wrapper, update: (tree: object) => client.updateDOM(wrapper, tree) };
}
/** Whether the element has its listener for mouseenter. */
function wired(el: Element | null): boolean {
  el!.classList.remove("on");
  el!.dispatchEvent(new MouseEvent("mouseenter"));
  return el!.classList.contains("on");
}
/** The ids of the elements that a handler got, one string for each update. */
function handler(attribute = "lvt-x:copy") {
  const added: string[] = [];
  const seen: string[] = [];
  const id = (el: Element) => el.getAttribute("data-key") ?? el.id;
  registerAttribute({
    attribute,
    onElementAdded: (el) => added.push(id(el)),
    onElement: (el) => seen.push(id(el)),
  });
  const take = (from: string[]) => from.splice(0).sort().join(" ");
  return { added: () => take(added), seen: () => take(seen) };
}

it("reads only the changed row, and not the other 999", async () => {
  const { client, update } = await connected();
  const badge = (html: string) => ({ s: [html] });
  const item = [`<li data-key="`, `"><form ${HOVER}><b lvt-on:click="x">`, "</b></form>", "</li>"];
  const rows = Array.from({ length: 1000 }, (_, i) => ({ 0: `r${i}`, 1: "a", 2: "" }));
  update(list(item, ...rows));

  const read = new Set<Element>();
  const attributes = Object.getOwnPropertyDescriptor(Element.prototype, "attributes")!;
  const afterChange = client.afterChange.bind(client);
  client.afterChange = (element: Element) => {
    Object.defineProperty(Element.prototype, "attributes", {
      ...attributes,
      get() {
        read.add(this);
        return attributes.get!.call(this);
      },
    });
    try {
      afterChange(element);
    } finally {
      Object.defineProperty(Element.prototype, "attributes", attributes);
    }
  };
  update({ 0: [["u", "r500", { 2: badge("<em><u>new</u></em>") }]] });
  expect(Array.from(read, (el) => el.tagName).sort()).toEqual(["EM", "U"]);

  read.clear();
  update({ 0: [["u", "r500", { 1: "b" }]] });
  expect(read.size).toBe(0);
});

it("wires a row that the page made first, in the update that confirms it", async () => {
  const { added } = handler();
  const { wrapper, update } = await connected();
  update(list(ROW, { 0: "a", 1: "a" }));
  const mine = wrapper.querySelector("li")!.cloneNode(true) as Element;
  mine.setAttribute("data-key", "b");
  wrapper.querySelector("ul")!.append(mine);
  added();
  update({ 0: [["a", [{ 0: "b", 1: "b" }]]] });
  expect(wrapper.querySelector("[data-key=b]")).toBe(mine);
  expect(added()).toBe("b");
  expect(wired(mine)).toBe(true);
});

it("wires added elements, also inside a row, beside a row that the page made first", async () => {
  const { added } = handler();
  const { wrapper, update } = await connected();
  update(list(ROW, { 0: "a", 1: "a" }));
  const mine = wrapper.querySelector("li")!.cloneNode(true) as Element;
  mine.setAttribute("data-key", "b");
  wrapper.querySelector("ul")!.append(mine);
  added();
  update({ 0: [["a", [{ 0: "b", 1: "b" }, { 0: "c", 1: { s: [`<b id="in" ${HOVER} ${COPY}>x</b>`] } }]]] });
  expect(added()).toBe("b c in");
  expect(Array.from(wrapper.querySelectorAll("li, b"), wired)).toEqual([true, true, true, true]);
  expect(wrapper.querySelector("[data-key=b]")).toBe(mine);
});

it("wires an element that gets a new lvt-* attribute, and reads nothing inside it", async () => {
  const { added } = handler();
  const { client, wrapper, update } = await connected();
  update({ s: ["<p id=p ", ">x<b id=b></b></p>"], 0: "" });
  const b = wrapper.querySelector("b")!;
  const read = jest.spyOn(client.eventDelegator, "setupDOMEventTriggerDelegation");
  const inside = jest.spyOn(b, "attributes", "get");
  update({ 0: { s: [`${HOVER} ${COPY}`] } });
  expect(read).toHaveBeenCalledTimes(1);
  expect(added()).toBe("p");
  expect(wired(wrapper.querySelector("p"))).toBe(true);
  expect(inside.mock.calls.length).toBeLessThanOrEqual(1); // the comparison of the page
});

it("wires an element whose empty lvt-* attribute gets a value", async () => {
  const { added } = handler();
  const { update } = await connected();
  update({ s: ['<p id=p lvt-x:copy="', '">x</p>'], 0: "" });
  expect(added()).toBe("");
  update({ 0: "a" });
  expect(added()).toBe("p");
  update({ 0: "" });
  update({ 0: "b" });
  expect(added()).toBe("p");
});

it("runs onElement for each element at each update, for its own client only", async () => {
  const { seen } = handler();
  const one = await connected();
  const two = await connected();
  one.update(list(ROW, { 0: "a", 1: "a" }, { 0: "b", 1: "b" }));
  expect(seen()).toBe("a b");
  two.update({ s: [`<p id="p" ${COPY}>`, "</p>"], 0: "1" });
  expect(seen()).toBe("p");
  one.update({ 1: "2" });
  expect(seen()).toBe("a b");
  one.update({ 0: [["a", [{ 0: "c", 1: "c" }]]] });
  expect(seen()).toBe("a b c");
  one.update({ 0: [["r", "a"]] });
  expect(seen()).toBe("b c");
  two.update({ 0: "2" });
  expect(seen()).toBe("p");
});

it("sees a new attribute without the prefix lvt-, for a handler that has such a name", async () => {
  const { added } = handler("data-tip");
  const { update } = await connected();
  update({ s: ["<p id=p ", ">x</p>"], 0: "" });
  update({ 0: { s: ['data-tip="a"'] } });
  expect(added()).toBe("p");
});

it("wires a row whose operation stopped after the row was in the page", async () => {
  const { added } = handler();
  const { client, wrapper, update } = await connected();
  update(list(ROW, { 0: "a", 1: "a" }));
  added();
  jest.spyOn(client.memory, "noteRows").mockImplementationOnce(() => {
    throw new Error("boom");
  });
  expect(update({ 0: [["a", [{ 0: "b", 1: "b" }]]] }).z.map(({ rule }: any) => rule)).toEqual(["z7", "z8"]);
  expect(added()).toBe("b");
  expect(wired(wrapper.querySelector("[data-key=b]"))).toBe(true);
});

it("looks at the full page after a failed update", async () => {
  const { added } = handler();
  const { client, wrapper, update } = await connected();
  update(list(ROW, { 0: "a", 1: "a" }));
  added();
  jest.spyOn(client.treeRenderer, "keep").mockImplementationOnce(() => {
    throw new Error("boom");
  });
  expect(update({ 0: [["a", [{ 0: "b", 1: "b" }]]] }).ok).toBe(false);
  const b = wrapper.querySelector("[data-key=b]")!;
  expect(added()).toBe("");
  const queries = jest.spyOn(wrapper, "querySelectorAll");
  expect(update(list(ROW, { 0: "a", 1: "a" }, { 0: "b", 1: "b" })).ok).toBe(true);
  expect(queries.mock.calls.flat()).toContainEqual(expect.stringContaining("copy"));
  expect(wrapper.querySelector("[data-key=b]")).toBe(b);
  expect(added()).toBe("b");
  expect(wired(b)).toBe(true);
});

it("looks at the full page in the first update of a client that did not connect", () => {
  const { added } = handler();
  const html = `<p id="p" ${COPY}>x</p>`;
  const wrapper = newWrapper(html);
  const client = new LiveTemplateClient({ logLevel: "silent" } as any);
  clients.push(client);
  client.updateDOM(wrapper, { s: [html, ""], 0: { s: ["<i>new</i>"] } } as any);
  expect(added()).toBe("p");
});

it("looks at the full page after a link to another page of the app", async () => {
  const { added } = handler();
  const { client, wrapper, update } = await connected();
  jest.spyOn(window, "scrollTo").mockImplementation(() => {});
  client.handleNavigationResponse(
    `<body><div data-lvt-id="next"><p id="p" ${HOVER} ${COPY}>x</p></div></body>`,
    location.href
  );
  await open();
  expect(added()).toBe("p");
  update({ s: [`<p id="p" ${HOVER} ${COPY}>x</p>`, ""], 0: { s: [`<i id="i" ${COPY}>new</i>`] } });
  expect(added()).toBe("i");
  expect(wired(wrapper.querySelector("p"))).toBe(true);
});

it("looks at the full page after a tab that was hidden connects again", async () => {
  const { added } = handler();
  const { client, wrapper, update } = await connected();
  update({ s: ["<div id=g lvt-ignore></div>"] });
  wrapper.querySelector("#g")!.innerHTML = `<b id="b" ${HOVER} ${COPY}>x</b>`;
  const connecting = client.performVisibilityReconnect();
  await open();
  await connecting;
  expect(added()).toBe("");
  update({ s: ["<div id=g lvt-ignore></div>"] });
  expect(added()).toBe("b");
  expect(wired(wrapper.querySelector("b"))).toBe(true);
});

it("wires an element that a page script added, in the next update", async () => {
  const { added } = handler();
  const { client, wrapper, update } = await connected();
  update({ s: ["<div id=g lvt-ignore></div><i>", "</i>"], 0: "1" });
  wrapper.querySelector("#g")!.innerHTML =
    `<b id="b" ${HOVER} ${COPY}><input type="file" lvt-upload="pic"></b>`;
  await new Promise((done) => setTimeout(done));
  const queries = jest.spyOn(wrapper, "querySelectorAll");
  update({ 0: "2" });
  expect(added()).toBe("b");
  expect(queries.mock.calls.flat()).not.toContainEqual(expect.stringContaining("copy"));
  expect(wired(wrapper.querySelector("b"))).toBe(true);
  expect(client.uploadHandler.inputHandlers.has(wrapper.querySelector("input"))).toBe(true);
});

it.each([
  ["the first row of a list that was empty", "", ["a"]],
  ["a row of a list that comes in full", { s: ROW, d: [{ 0: "a", 1: "a" }], m: { idKey: "0" } }, ["a", "b"]],
])("wires %s, when the page made it and the server confirms it", async (_, before, keys) => {
  const { added } = handler();
  const { wrapper, update } = await connected();
  update({ s: ["<ul>", "</ul>"], 0: before });
  const key = keys[keys.length - 1];
  wrapper.querySelector("ul")!.insertAdjacentHTML("beforeend", `<li data-key="${key}" ${HOVER} ${COPY}>${key}</li>`);
  const mine = wrapper.querySelector("ul")!.lastElementChild;
  added();
  update({ 0: { s: ROW, d: keys.map((k) => ({ 0: k, 1: k })), m: { idKey: "0" } } });
  expect(wrapper.querySelector("ul")!.lastElementChild).toBe(mine);
  expect(added()).toBe(key);
  expect(wired(mine)).toBe(true);
});

it("wires an element again that a script took out during an update and put back", async () => {
  const { added } = handler();
  const { wrapper, update } = await connected();
  update({ s: [`<section lvt-ignore><p id="p" ${COPY}>x</p></section><i>`, "</i>"], 0: "1" });
  expect(added()).toBe("p");
  const p = wrapper.querySelector("p")!;
  const home = p.parentElement!;
  p.remove();
  update({ 0: "2" });
  home.append(p);
  update({ 0: "3" });
  expect(added()).toBe("p");
});

it("wires a field that the update moves out of an element that a script added", async () => {
  const { added } = handler();
  const { wrapper, update } = await connected();
  const field = `<input name="title" id="f" ${COPY}>`;
  update({ s: ["<form><p>x</p>", "</form>"], 0: "" });
  wrapper.querySelector("form")!.insertAdjacentHTML("beforeend", `<div>${field}</div>`);
  const mine = wrapper.querySelector("input");
  update({ 0: { s: [field] } });
  expect(wrapper.querySelector("input")).toBe(mine);
  expect(added()).toBe("f");
});

it("finds an element that a handler adds beside its own, for a handler that runs later", async () => {
  registerAttribute({
    attribute: "lvt-x:menu",
    onElementAdded: (el) => el.insertAdjacentHTML("afterend", `<b id="made" ${COPY} ${HOVER}></b>`),
  });
  const { added } = handler();
  const { wrapper, update } = await connected();
  update({ s: ["<div>", "</div>"], 0: "" });
  update({ 0: { s: ['<p lvt-x:menu="1">x</p>'] } });
  expect(added()).toBe("made");
  expect(wired(wrapper.querySelector("#made"))).toBe(true);
});

it("gives the new elements to a handler in the sequence of the page", async () => {
  const { update } = await connected();
  const added: string[] = [];
  registerAttribute({ attribute: "lvt-x:copy", onElementAdded: (el) => added.push(el.id) });
  update({ s: ["<ul><li></li><li></li><li></li><li></li><li></li>", "</ul>"], 0: "" });
  update({ 0: { s: [`<li id=a ${COPY}><b id=a1 ${COPY}></b></li><li id=b ${COPY}><b id=b1 ${COPY}></b></li>`] } });
  expect(added).toEqual(["a", "a1", "b", "b1"]);
});

it("keeps the sequence of the page when new elements of two parents come in turns", async () => {
  const { wrapper, update } = await connected();
  const added: string[] = [];
  registerAttribute({ attribute: "lvt-x:copy", onElementAdded: (el) => added.push(el.id) });
  const old = "<i></i>".repeat(9);
  const slot = (id: string) => ({ s: [`<b id="${id}" ${COPY} ${HOVER}></b>`] });
  // The section is in the div, between the places of a and c.
  update({ s: [`<div>${old}`, `<section data-key="s">${old}`, "</section>", "</div>"], 0: "", 1: "", 2: "" });
  update({ 0: slot("a"), 1: slot("b"), 2: slot("c") });
  expect(added).toEqual(["a", "b", "c"]);
  expect(Array.from(wrapper.querySelectorAll("b"), wired)).toEqual([true, true, true]);
});

it("wires each element one time when a crowded parent is new too", async () => {
  const { added } = handler();
  const { client, wrapper, update } = await connected();
  const toggle = 'lvt-el:toggleClass:on:mouseenter="on"';
  update({ s: ["<div id=g lvt-ignore><p id=p></p></div><i>", "</i>"], 0: "1" });
  const p = wrapper.querySelector("#p")!;
  p.innerHTML = `<b id="a" ${COPY} ${toggle}></b><b id="b" ${COPY} ${toggle}></b>`;
  p.remove();
  wrapper.querySelector("#g")!.append(p);
  expect(client.changes.any).toBe(true);
  expect(Array.from(client.changes.roots, (el: any) => el.id)).toEqual(["a", "b", "p"]);
  update({ 0: "2" });
  expect(added()).toBe("a b");
  expect(Array.from(wrapper.querySelectorAll("b"), wired)).toEqual([true, true]);
});

it("does not look again at rows that only moved", async () => {
  handler();
  const { wrapper, update } = await connected();
  const rows = ["a", "b", "c", "d"].map((k) => ({ 0: k, 1: k }));
  update(list(ROW, ...rows));
  const queries = jest.spyOn(Element.prototype, "querySelectorAll");
  update({ 0: [["o", ["d", "c", "b", "a"]]] });
  expect(wrapper.querySelector("li")!.textContent).toBe("d");
  expect(queries.mock.calls.flat()).not.toContainEqual(expect.stringContaining("copy"));
});

it("looks one time in a list, and not one time in each of its 1,000 new rows", async () => {
  const { added } = handler();
  const { client, update } = await connected();
  client.hasChange = true;
  update(list(ROW, { 0: "a", 1: "a" }));
  added();
  const queries = jest.spyOn(Element.prototype, "querySelectorAll");
  const xpath = jest.spyOn(XPathExpression.prototype, "evaluate");
  const matches = jest.spyOn(Element.prototype, "matches");
  update({ 0: [["a", Array.from({ length: 1000 }, (_, i) => ({ 0: `r${i}`, 1: "b" }))]] });
  const calls = [queries, xpath, matches].map((spy) => spy.mock.calls.length);
  jest.restoreAllMocks();
  expect(Math.max(...calls)).toBeLessThan(30);
  expect(added().split(" ").length).toBe(1000);
});

it("looks at the full page of each element that one client updates", () => {
  const { added } = handler();
  const client = new LiveTemplateClient({ logLevel: "silent" } as any);
  clients.push(client);
  for (const id of ["a", "b"]) {
    const html = `<p id="${id}" ${COPY}>x</p><i>1</i>`;
    client.updateDOM(newWrapper(html), { s: [html, ""], 0: { s: ["<u></u>"] } } as any);
  }
  expect(added()).toBe("a b");
});

it("looks at the full page after an update that a handler started and that failed", async () => {
  const added: string[] = [];
  const { client, wrapper, update } = await connected();
  const page = (one: string, late: string) => ({ s: ["<div>", "</div><p>", "</p>"], 0: { s: [one] }, 1: { s: [late] } });
  const [one, late] = ["one", "late"].map((id) => `<b id="${id}" ${COPY}></b>`);
  update(page("", ""));
  registerAttribute({
    attribute: "lvt-x:copy",
    onElementAdded: (el) => {
      if (added.push(el.id) > 1) return;
      jest.spyOn(client.treeRenderer, "keep").mockImplementationOnce(() => {
        throw new Error("boom");
      });
      expect(update({ 1: { s: [late] } }).ok).toBe(false);
    },
  });
  update({ 0: { s: [one] } });
  update(page(one, late));
  expect(wrapper.querySelector("#late")).not.toBeNull();
  expect(added).toEqual(["one", "late"]);
});

it("applies an update that removes lvt-on:click from an element with lvt-ignore-attrs", async () => {
  const { wrapper, update } = await connected();
  update({ s: ["<details lvt-ignore-attrs ", "></details><i>", "</i>"], 0: { s: ['@click="y" lvt-on:click="x"'] }, 1: "1" });
  expect(update({ 0: { s: [""] }, 1: "2" }).ok).toBe(true);
  expect(wrapper.querySelector("i")!.textContent).toBe("2");
  const details = wrapper.querySelector("details")!;
  expect([details.getAttribute("lvt-on:click"), details.getAttribute("@click")]).toEqual(["x", "y"]);
});

describe("the automatic change action", () => {
  const FIELD = '<input id="f" name="title" value="';
  /** The names that the client sends after the user typed in the element. */
  async function typing(client: any, el: Element | null): Promise<string[]> {
    const sent: string[] = [];
    client.send = ({ data }: any) => sent.push(...Object.keys(data));
    el!.dispatchEvent(new Event(el instanceof HTMLSelectElement ? "change" : "input"));
    await new Promise((done) => setTimeout(done, DEFAULT_CHANGE_DEBOUNCE_MS + 20));
    return sent;
  }
  const receive = (client: any, tree: object, meta?: object) =>
    client.act({ kind: "page", rule: { rule: "o5" }, update: { tree, meta } }, { overSocket: true });
  const change = { success: true, errors: {}, capabilities: ["change"] };

  // The other field makes the name known before the update.
  const page = (html: string) => ({ s: ["<p>", '"></p><p>', "</p>"], 0: { s: ['<input name="title" value="', ""], 0: "a" }, 1: { s: [html] } });
  const field = { 1: { s: [FIELD, '">'], 0: "a" } };
  it.each([
    ["an input that the update added", ""],
    ["an input that gets this name", '<input id="f" name="old">'],
    ["an input that was hidden", '<input type="hidden" id="f" name="title">'],
  ])("has the value of %s", async (_, before) => {
    const { client, wrapper } = await connected();
    receive(client, page(before), change);
    receive(client, field);
    expect(await typing(client, wrapper.querySelector("#f"))).toEqual(["title"]);
  });

  it("has the value of a field whose name is known after its input came", async () => {
    const { client, wrapper } = await connected();
    receive(client, { s: ['<input id="f" name="title"><p>', "</p>"], 0: "" }, change);
    receive(client, { 0: { s: ['<input name="title" value="', '">'], 0: "a" } });
    expect(await typing(client, wrapper.querySelector("#f"))).toEqual(["title"]);
  });

  it("has a select of the page that a link opened, which no update changed", async () => {
    const { client, wrapper } = await connected();
    receive(client, { s: ["<p>", "</p>"], 0: "a" }, change);
    jest.spyOn(window, "scrollTo").mockImplementation(() => {});
    const select = '<select id="f" name="title"><option>x</option></select>';
    client.handleNavigationResponse(`<body><div data-lvt-id="next">${select}</div></body>`, location.href);
    await open();
    receive(client, { s: [select] }, change);
    expect(await typing(client, wrapper.querySelector("#f"))).toEqual(["title"]);
  });

  it.each([['lvt-change="x"'], ["lvt-form:no-intercept"]])("has a field whose form loses %s", async (attribute) => {
    const { client, wrapper } = await connected();
    receive(client, { s: ["<form ", `>${FIELD}`, '"></form>'], 0: { s: [attribute] }, 1: "a" }, change);
    receive(client, { 0: { s: [""] } });
    expect(await typing(client, wrapper.querySelector("#f"))).toEqual(["title"]);
  });

  it("has a field that a script took out during an update and put back", async () => {
    const { client, wrapper } = await connected();
    receive(client, { s: [`<section lvt-ignore>${FIELD}`, '"></section><i>', "</i>"], 0: "a", 1: "1" }, change);
    const field = wrapper.querySelector("#f")!;
    const home = field.parentElement!;
    field.remove();
    receive(client, { 1: "2" });
    home.append(field);
    receive(client, { 1: "3" });
    home.removeAttribute("lvt-ignore"); // a field in it does not go to Change()
    expect(await typing(client, field)).toEqual(["title"]);
  });

  it("looks only at the fields that changed", async () => {
    const { client, wrapper } = await connected();
    receive(client, list([`<li data-key="`, `"><input name="title" value="`, `"></li>`],
      { 0: "a", 1: "x" }, { 0: "b", 1: "x" }), change);
    const queries = jest.spyOn(wrapper, "querySelectorAll");
    receive(client, { 0: [["u", "a", { 1: "y" }]] });
    expect(queries.mock.calls.flat()).not.toContainEqual(expect.stringContaining("select[name]"));
  });
});
