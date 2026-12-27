/**
 * Render leaves out the rows that stay, and Patch finds most of them by their place. So
 * the client must know of each script that moved a row, also of one that ran in the
 * middle of an update. After it, a change of one row changes this row, and the order of
 * the script stays. A new row brings the order of the server back.
 */
import { LiveTemplateClient } from "../livetemplate-client";
import { fullHTML } from "../state/render";
import { parse } from "./helpers/patch-page";

let client: any;
let wrapper: HTMLElement;
const list = () => wrapper.querySelector("ul")!;
/** The list has the same number of rows after it. */
const reorder = () => list().append(list().firstElementChild!);
const keys = () => Array.from(list().children, (row) => row.getAttribute("data-key")).join("");

/** An element whose code runs when it comes into the page. */
let onConnected = (): void => {};
customElements.define(
  "x-code",
  class extends HTMLElement {
    connectedCallback(): void {
      onConnected();
    }
  }
);

const rows = (...of: string[]) => ({ s: ['<li data-key="', '">', "</li>"], d: of.map((k) => ({ 0: k, 1: k })), m: { idKey: "0" } });

beforeEach(() => {
  document.body.innerHTML = `<div data-lvt-id="w"></div>`;
  wrapper = document.body.firstElementChild as HTMLElement;
  client = new LiveTemplateClient({ logLevel: "silent" } as any);
  client.wrapperElement = wrapper;
  client.user.attach(wrapper);
  onConnected = () => {};
});
afterEach(() => {
  client.disconnect();
  jest.restoreAllMocks();
});

const first = (beside: any = "", more: any = "") =>
  client.updateDOM(wrapper, { s: ["<main>", '<input id="f"><ol>', "</ol><ul>", "</ul></main>"], 0: beside, 1: more, 2: rows("a", "b", "c", "d") });
/** The page before the script connects. */
const PAGE = `<main><input id="f"><ol></ol><ul>${fullHTML(rows("a", "b", "c", "d"))}</ul></main>`;
const CODE = { s: ["<x-code></x-code>"] };
const items = (n: number) => ({
  s: ["<li>", "</li>"], d: Array.from({ length: n }, (_, i) => ({ 0: `${i}`, _k: `${i}` })), m: { idKey: "_k" },
});

const isRight = () => {
  const order = keys();
  client.updateDOM(wrapper, { 2: [["u", "d", { 1: "new" }]] });
  if (order.length === 4) expect(list().textContent).toBe(order.replace("d", "new"));
  client.updateDOM(wrapper, { 2: [["a", [{ 0: "e", 1: "e" }]]] });
  expect(wrapper.innerHTML).toBe(parse(fullHTML(client.getTreeState())).innerHTML);
};

it("a script between two updates", () => {
  first();
  reorder();
  isRight();
});

it("a script before the first change of a list: the rows are found by their key, and those that stay are not read", () => {
  first();
  reorder();
  list().querySelector("[data-key=a]")!.textContent = "of a script";
  client.updateDOM(wrapper, { 2: [["u", "d", { 1: "new" }]] });
  expect(keys()).toBe("bcda");
  expect(list().textContent).toBe("bcnewof a script");
});

it("a script before the first change of a list that adds a copy of a row", () => {
  first();
  const copy = list().children[2].cloneNode(true) as Element;
  copy.textContent = "of a script";
  list().prepend(copy);
  isRight();
});

it.each([0, 100])("a script in the first update, with %i more elements that come", (n) => {
  wrapper.innerHTML = PAGE;
  onConnected = reorder;
  first(CODE, items(n));
  expect(keys()).toBe("bcda");
  isRight();
});

it.each([0, 100])("a script in the middle of an update, with %i more elements that come", (n) => {
  first();
  onConnected = reorder;
  client.updateDOM(wrapper, { 0: CODE, 1: items(n) });
  expect(keys()).toBe("bcda");
  isRight();
});

it.each([1, 100])("a script in the second comparison after an error, with %i more elements that come", (n) => {
  first();
  onConnected = reorder;
  jest.spyOn(client.memory, "noteRows").mockImplementationOnce(() => {
    throw new Error("boom");
  });
  expect(client.updateDOM(wrapper, { 0: CODE, 1: items(n) }).ok).toBe(true);
  isRight();
});

it("a script that runs when the field gets the focus back", () => {
  wrapper.innerHTML = PAGE;
  wrapper.querySelector<HTMLInputElement>("#f")!.focus();
  jest.spyOn(client.user.focus, "giveBack").mockImplementationOnce(reorder);
  first();
  expect(keys()).toBe("bcda");
  isRight();
});

it.each([0, 1, 100])("a script that changes the children of an element that the update changes too, with %i more rows", (n) => {
  const more = Array.from({ length: n }, (_, i) => ({ 0: `n${i}`, 1: "" }));
  const spaced = { ...rows("a", "b", "c", "d"), s: [' <li data-key="', '">', "</li>"] };
  client.updateDOM(wrapper, { s: ["<ul>", "", "</ul>"], 0: "", 1: spaced });
  onConnected = () => list().querySelector("[data-key=b]")!.nextSibling!.remove();
  client.updateDOM(wrapper, { 0: CODE, 1: n ? [["a", more]] : [["u", "a", { 1: "new" }]] });
  onConnected = () => {};
  client.updateDOM(wrapper, { 1: [["u", "d", { 1: "new" }]] });
  expect(wrapper.innerHTML).toBe(parse(fullHTML(client.getTreeState())).innerHTML);
});

it("the client does not keep the elements that a script made and removed again on a page without updates", async () => {
  client.updateDOM(wrapper, { s: ["<p>", "</p><div></div>"], 0: "a" });
  const box = wrapper.querySelector("div")!;
  for (let i = 0; i < 60; i++) {
    for (let j = 0; j < 100; j++) {
      const el = document.createElement("div");
      box.replaceChildren(el);
      el.append("text");
    }
    await new Promise((done) => setTimeout(done));
  }
  expect(client.changes.parents.size).toBeLessThan(1200);
  expect(client.changes.parents.has(box)).toBe(true);
});
