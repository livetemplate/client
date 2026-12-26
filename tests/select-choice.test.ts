/**
 * A full comparison of the page keeps the choice of a select as the updates of
 * rows do: the server's mark wins, and without one the choice of the user stays.
 */
import { LiveTemplateClient } from "../livetemplate-client";

let client: LiveTemplateClient;
let wrapper: HTMLElement;

beforeEach(() => {
  document.body.innerHTML = `<div data-lvt-id="w"></div>`;
  wrapper = document.body.firstElementChild as HTMLElement;
  client = new LiveTemplateClient();
});

const select = () => wrapper.querySelector("select")!;
const marked = () => Array.from(wrapper.querySelectorAll("option[selected]"), (o) => (o as HTMLOptionElement).value);
/** <select> with the options "", a and b. Slots 0 to 2 are their marks, slot 3 is a text beside it. */
const tree = (...marks: string[]) => ({
  s: ["<select><option value=\"\"", ">choose</option><option value=\"a\"", ">a</option><option value=\"b\"", ">b</option></select><p>", "</p>"],
  0: marks[0], 1: marks[1], 2: marks[2], 3: "1",
});

describe("the choice of a select, in a full comparison", () => {
  it("goes to the first option when the server takes the mark away", () => {
    client.updateDOM(wrapper, tree("", "", " selected"));
    expect(select().value).toBe("b");
    client.updateDOM(wrapper, { 2: "" });
    expect(select().selectedIndex).toBe(0);
    expect(marked()).toEqual([]);
  });

  it("leaves no old mark on the first option", () => {
    client.updateDOM(wrapper, tree(" selected", "", ""));
    client.updateDOM(wrapper, { 0: "" });
    expect(marked()).toEqual([]);
    client.updateDOM(wrapper, { 3: "2" });
    expect(marked()).toEqual([]);
    expect(select().selectedIndex).toBe(0);
  });

  it("follows a new mark of the server", () => {
    client.updateDOM(wrapper, tree("", " selected", ""));
    select().value = "";
    client.updateDOM(wrapper, { 1: "", 2: " selected" });
    expect(select().value).toBe("b");
    expect(marked()).toEqual(["b"]);
  });

  it("stays when another option changes", () => {
    client.updateDOM(wrapper, tree("", "", ""));
    select().value = "b";
    client.updateDOM(wrapper, { 1: " disabled" });
    expect(select().value).toBe("b");
    expect(marked()).toEqual([]);
  });

  it.each([[0, "a"], [1, "b"]])("stays without a mark when an option comes first (%d)", (i, want) => {
    client.updateDOM(wrapper, { s: ["<select>", "<option>a</option><option>b</option></select>"], 0: "" });
    select().selectedIndex = i;
    client.updateDOM(wrapper, { 0: { s: ["<option>new</option>"] } });
    expect(select().value).toBe(want);
  });

  it("takes an option that is left when the chosen one goes", () => {
    client.updateDOM(wrapper, {
      s: ["<select>", "</select>"],
      0: { s: ["<optgroup label=\"g\"><option>a</option><option selected>b</option></optgroup>"] },
    });
    client.updateDOM(wrapper, { 0: { s: ["<option disabled>none</option><option>c</option>"] } });
    expect(select().value).toBe("c");
    expect(marked()).toEqual([]);
  });

  it("keeps each choice of a select with several", () => {
    const { s, ...slots } = tree(" selected", "", " selected");
    client.updateDOM(wrapper, { s: [s[0].replace("<select>", "<select multiple>"), ...s.slice(1)], ...slots });
    client.updateDOM(wrapper, { 0: "" });
    expect(Array.from(select().selectedOptions, (o) => o.value)).toEqual(["b"]);
    expect(select().multiple).toBe(true);
  });
});

describe("two options with one value", () => {
  const chosen = () => Array.from(select().selectedOptions, (o) => o.text);
  const tree = (tag: string, first: string, second: string) => ({
    s: [`<${tag}><option value="a"`, '>one</option><option value="a"', ">two</option></select>"],
    0: first,
    1: second,
  });

  it.each(["select", "select multiple"])("in a <%s>: the one with the mark shows", (tag) => {
    client.updateDOM(wrapper, tree(tag, " selected", ""));
    client.updateDOM(wrapper, { 0: "", 1: " selected" });
    expect(chosen()).toEqual(["two"]);
  });
});

describe("the pick of the user goes", () => {
  const list = (s: string[], mark: string, ...ids: string[]) => ({
    s,
    d: ids.map((id) => ({ 0: id, 1: id, 2: id === "a" ? mark : "" })),
    m: { idKey: "0" },
  });

  it.each(["data-key", "title"])("and the select shows the mark of the server (%s)", (key) => {
    const s = [`<option ${key}="`, '" value="', '"', "></option>"];
    client.updateDOM(wrapper, { s: ["<select>", "</select>"], 0: list(s, " selected", "x", "a", "c") });
    select().value = "c";
    client.updateDOM(wrapper, { 0: [["r", "c"]] });
    expect(select().value).toBe("a");
  });

  it.each(["data-key", "title"])("and the group shows the tick of the server (%s)", (key) => {
    const s = [`<label ${key}="`, '"><input type="radio" name="r" value="', '"', "></label>"];
    client.updateDOM(wrapper, { s: ["<form>", "</form>"], 0: list(s, " checked", "x", "a", "c") });
    const radio = (value: string) => wrapper.querySelector<HTMLInputElement>(`[value=${value}]`);
    radio("c")!.checked = true;
    client.updateDOM(wrapper, { 0: [["r", "c"]] });
    expect([radio("x")!.checked, radio("a")!.checked]).toEqual([false, true]);
  });
});

describe("a select in an element that is new", () => {
  const options = (chosen: string[]) => ({
    s: ['<option data-key="', '" value="', '"', ">x</option>"],
    d: ["a", "b", "c"].map((k) => ({ 0: k, 1: k, 2: chosen.includes(k) ? " selected" : "" })),
    m: { idKey: "0" },
  });
  const page = (tag: string, lists: string[][]) => ({
    s: ['<div data-key="', `"><${tag}>`, ...lists.slice(1).map(() => ""), "</select></div>"],
    0: "1",
    ...Object.fromEntries(lists.map((chosen, i) => [i + 1, options(chosen)])),
  });
  const chosen = () => Array.from(select().options).flatMap((o, i) => (o.selected ? [i] : []));

  it.each([
    ["select", [["b"]], [1]],
    ["select", [[]], [0]],
    ["select", [["a"], ["a"]], [3]],
    ["select", [[], ["a"]], [3]],
    ["select", [["c"], []], [2]],
    ["select size=3", [[]], []],
    ["select size=3", [["b"]], [1]],
    ["select multiple", [["a", "c"]], [0, 2]],
    ["select multiple", [[]], []],
    ["select multiple", [["a"], ["b"]], [0, 4]],
  ])("<%s> with the marks %j", (tag, lists, want) => {
    client.updateDOM(wrapper, page(tag, lists));
    expect(chosen()).toEqual(want);
    for (const option of Array.from(select().options)) option.selected = false;
    client.updateDOM(wrapper, { 0: "2" });
    expect(chosen()).toEqual(want);
  });

  it("shows the first option that the user can choose, also after a group that is locked", () => {
    const s = ['<div data-key="', '"><select><optgroup disabled><option>o</option></optgroup>', "</select></div>"];
    client.updateDOM(wrapper, { s, 0: "1", 1: options([]) });
    client.updateDOM(wrapper, { 0: "2" });
    expect(chosen()).toEqual([1]);
  });

  it("with more than one line shows no choice after an option comes", () => {
    client.updateDOM(wrapper, page("select size=3", [[]]));
    client.updateDOM(wrapper, { 1: [["a", [{ 0: "d", 1: "d", 2: "" }]]] });
    expect(chosen()).toEqual([]);
  });
});
