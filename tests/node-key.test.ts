/**
 * Which elements have a key: any element with a data-key, and a row whose list has
 * the id as its key. Core and the client must find the same key.
 */
import { existsSync, readFileSync } from "fs";
import { join } from "path";
import { LiveTemplateClient } from "../livetemplate-client";
import { KEY_ATTRIBUTES, keyAttribute } from "../utils/node-key";

const fixtures = process.env.LIVETEMPLATE_FIXTURES_DIR;
const saved = fixtures && join(fixtures, "..", "key-attributes.json");
const required = process.env.LIVETEMPLATE_FIXTURES_REQUIRED === "1";

(required || (saved && existsSync(saved)) ? it : it.skip)("has the key attributes of core", () => {
  expect(JSON.parse(readFileSync(saved!, "utf8"))).toEqual(KEY_ATTRIBUTES);
});

describe("keyAttribute", () => {
  it.each<[string, string[], string | undefined]>([
    ["data-key", [`<li data-key="`, `">`], "data-key"],
    ["id", [`<li class="`, `" id="row-`, `">`], "id"],
    ["data-key after id", [`<li id="`, `" data-key="`, `">`], "data-key"],
    ["an attribute that ends with id", [`<li data-user-id="`, `">`], undefined],
    ["a fixed id", [`<li id="list" class="`, `">`], undefined],
    ["a fixed id before the key", [`<li id="row" data-key="`, `">`], "data-key"],
    ["single quotes", [`<li data-key='`, `'>`], undefined],
    ["single quotes before the key", [`<li title='a "b" id="' data-key="`, `">`], "data-key"],
    ["a tag in a value", [`<li title="a > b" id="`, `">`], "id"],
    ["a comment before the row", [`<!-- a --> <li id="`, `">`], "id"],
    ["capital letters", [`<LI ID="`, `">`], "id"],
    ["an element in the row", [`<li><b data-key="`, `"></b>`], undefined],
    ["no attribute", [`<li>`, `</li>`], undefined],
  ])("%s", (_, statics, want) => {
    expect(keyAttribute(statics)).toBe(want);
  });
});

describe("rows with an id as their key", () => {
  let wrapper: HTMLElement;
  let client: LiveTemplateClient;

  const input = (id: string) => document.getElementById(id)?.querySelector("input") as HTMLInputElement;
  const show = (tree: any) => client.updateDOM(wrapper, tree);
  const list = (...ids: string[]) => ({
    d: ids.map((id) => ({ 0: id })),
    s: [`<li id="`, `"><input name="note"></li>`],
    m: { idKey: "0" },
  });

  beforeEach(() => {
    document.body.innerHTML = `<div data-lvt-id="w"></div>`;
    wrapper = document.body.firstElementChild as HTMLElement;
    client = new LiveTemplateClient();
    (client as any).wrapperElement = wrapper;
    (client as any).focusManager.attach(wrapper);
  });

  /** What the user typed in row `a`, and the focus, stay with that row. */
  const stays = (before: HTMLInputElement) => {
    expect(input("a")).toBe(before);
    expect(before.value).toBe("typed");
    expect(document.activeElement).toBe(before);
  };
  const type = (): HTMLInputElement => {
    const field = input("a");
    field.focus();
    field.value = "typed";
    return field;
  };

  it("a new row on top changes only the rows", () => {
    show({ s: ["<ul>", "</ul>"], 0: list("a", "b") });
    const field = type();
    const rules = show({ 0: [["p", [{ 0: "new" }]]] });
    expect(rules.y).toEqual([expect.objectContaining({ rule: "y8" })]);
    expect(rules.z).toEqual([expect.objectContaining({ rule: "z7" })]);
    stays(field);
    expect(Array.from(wrapper.querySelectorAll("li"), (li) => li.id)).toEqual(["new", "a", "b"]);
  });

  it("a new row on top keeps the row when the page is compared", () => {
    show({ s: ["<ul>", "</ul>"], 0: list("a", "b") });
    const field = type();
    const rules = show({ 0: list("new", "a", "b") });
    expect(rules.z).toEqual([expect.objectContaining({ rule: "z3" })]);
    stays(field);
  });

  it("the same for a tag with the id in an {{if}}", () => {
    const row = (id: string) => ({ 0: { 0: id, s: [`<li id="`, `"><input name="note"></li>`] }, _k: id });
    const rows = (...ids: string[]) => ({ d: ids.map(row), s: ["", ""], m: { idKey: "_k" } });
    show({ s: ["<ul>", "</ul>"], 0: rows("a", "b") });
    const field = type();
    show({ 0: rows("new", "a", "b") });
    stays(field);
  });

  it("a removed row does not give its element to another one", () => {
    show({ s: ["<ul>", "</ul>"], 0: list("a", "b") });
    const field = type();
    show({ 0: { s: [`<li id="none">none</li>`] } });
    expect(field.isConnected).toBe(false);
  });

  it("a list by data-key with the same values keeps its rows", () => {
    const cards = { d: [{ 0: "a" }, { 0: "b" }], s: [`<li class="card" data-key="`, `"><input name="note"></li>`], m: { idKey: "0" } };
    const nav = { d: [{ 0: "a" }, { 0: "b" }], s: [`<li id="`, `">go</li>`], m: { idKey: "0" } };
    show({ s: ["", "<ul>", "</ul>"], 0: "", 1: cards });
    const field = wrapper.querySelector("input") as HTMLInputElement;
    field.focus();
    field.value = "typed";
    show({ 0: { s: ["<ul>", "</ul>"], 0: nav } });
    expect(wrapper.querySelector(".card input")).toBe(field);
    expect(field.value).toBe("typed");
    expect(wrapper.querySelectorAll("input")).toHaveLength(2);
  });

  it("each row of a list can have its key in another attribute", () => {
    const row = (id: string, name: string) => ({ 0: { 0: id, s: [`<li ${name}="`, `"><input name="note"></li>`] }, _k: id });
    show({ s: ["<ul>", "</ul>"], 0: { d: [row("x", "data-key"), row("b", "id"), row("a", "id")], s: ["", ""], m: { idKey: "_k" } } });
    const field = type();
    show({ 0: [["o", ["x", "a", "b"]]] });
    stays(field);
  });

  describe("beside an element without a key", () => {
    const rows = (...ids: string[]) => ({ ...list(...ids), s: [`<li id="`, `">row</li>`] });
    const add = () => wrapper.querySelector(".add");

    beforeEach(() =>
      show({ s: [`<input list="l" class="search"><datalist id="l"></datalist><ul>`, `<li class="add"><input></li></ul>`, ""], 0: rows("a", "x"), 1: "" })
    );

    it("a row goes in an update that waits", () => {
      const before = add();
      const search = wrapper.querySelector(".search") as HTMLInputElement;
      search.focus();
      expect(show({ 0: rows("a") }).z).toEqual([expect.objectContaining({ rule: "z2" })]);
      search.blur();
      show({ 1: "text" });
      expect(wrapper.querySelectorAll("li")).toHaveLength(2);
      expect(add()).toBe(before);
    });

    it("a row goes while the tab is hidden", () => {
      const before = add();
      (client as any).resetSessionState(true);
      show({ s: [`<input list="l" class="search"><datalist id="l"></datalist><ul>`, `<li class="add"><input></li></ul>`, ""], 0: rows("a"), 1: "" });
      expect(wrapper.querySelectorAll("li")).toHaveLength(2);
      expect(add()).toBe(before);
    });
  });

  it("a wrapper in an element with the id of a row pairs two lists as before", () => {
    document.body.innerHTML = `<div id="a"><div data-lvt-id="w"></div></div>`;
    wrapper = document.body.querySelector("[data-lvt-id]") as HTMLElement;
    const lists = { s: [``, `<ul class="x">`, `</ul><ul class="y">`, `</ul>`], 0: "", 1: list("a", "b"), 2: list("a", "b") };
    show(lists);
    const before = Array.from(wrapper.querySelectorAll("input"));
    show({ 0: { s: [`<ul class="new"><li>new</li></ul>`] } });
    expect(Array.from(wrapper.querySelectorAll("input"), (el) => before.indexOf(el))).toEqual([0, 1, 2, 3]);
  });

  describe("options", () => {
    it.each(["id", "data-key"])("the same %s twice, and one goes", (name) => {
      const options = (...ids: string[]) => ({ d: ids.map((id) => ({ 0: id, 1: id })), s: [`<option ${name}="`, `">`, `</option>`], m: { idKey: "0" } });
      show({ s: ["<select>", "</select>"], 0: options("a", "a") });
      show({ 0: options("a") });
      expect(wrapper.innerHTML).toBe(`<select><option ${name}="a">a</option></select>`);
    });

    it.each(["id", "data-key"])("a new row takes no option with the same %s from another row", (name) => {
      const row = (id: string, ...options: string[]) => ({
        0: id,
        1: { d: options.map((o) => ({ 0: o })), s: [`<option ${name}="`, `">o</option>`], m: { idKey: "0" } },
      });
      const rows = (r: unknown) => ({ d: [r], s: [`<p id="p-`, `"><select name="c">`, `</select></p>`], m: { idKey: "_k" } });
      show({ s: ["<div>", "</div>"], 0: rows({ ...row("q1", "no", "yes"), _k: "p-q1" }) });
      show({ 0: rows({ ...row("q2", "yes", "maybe"), _k: "p-q2" }) });
      expect(wrapper.innerHTML).toBe(
        `<div><p id="p-q2"><select name="c"><option ${name}="yes">o</option><option ${name}="maybe">o</option></select></p></div>`
      );
    });
  });

  it("an id outside a list is no key, also when it was a row's", () => {
    show({ s: ["<ul>", "</ul><p>", "</p>"], 0: list("a", "b"), 1: "" });
    show({ 0: { s: ["none"] }, 1: { 0: "a", s: [`<input id="`, `">`] } });
    show({ 1: { 0: "a", s: [`<input id="`, `">`] } });
    const field = document.getElementById("a") as HTMLInputElement;
    field.focus();
    field.value = "typed";
    show({ 1: { 0: "c" } });
    expect(wrapper.querySelector("p input")).toBe(field);
    expect(field.value).toBe("typed");
    expect(document.activeElement).toBe(field);
  });
});
