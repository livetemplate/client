import { LiveTemplateClient } from "../livetemplate-client";
import { TreeRenderer } from "../state/tree-renderer";
import { createLogger } from "../utils/logger";

// A keyed range is updated in place, whatever else its container holds. After
// each update the page must look the same as a full render of the state, and
// the rows that stay must be the same elements.

const clone = (x: any) => JSON.parse(JSON.stringify(x));
const item = (k: string) => ({ "0": k, "1": k });
const range = (...keys: string[]) => ({
  d: keys.map(item),
  s: ['<p data-key="', '">', "</p>"],
  m: { idKey: "0" },
});
const append = (k: string) => [["a", [item(k)]]];
const prepend = (k: string) => [["p", [item(k)]]];

interface Case {
  first: any;
  updates: any[];
}

const cases: Record<string, Case> = {
  "alone in its container": {
    first: { s: ["<ul>", "</ul>"], "0": range("a") },
    updates: [{ "0": append("b") }, { "0": prepend("c") }, { "0": [["o", ["b", "a", "c"]]] }],
  },
  "in a container whose attribute changes too": {
    first: { s: ['<ul class="', '">', "</ul>"], "0": "x", "1": range("a") },
    updates: [{ "0": "y", "1": append("b") }],
  },
  "the whole page": {
    first: { s: ["", ""], "0": range("a") },
    updates: [{ "0": append("b") }, { "0": [["r", "a"]] }],
  },
  "in the wrapper, after a heading": {
    first: { s: ["<h1>t</h1>", ""], "0": range("a") },
    updates: [{ "0": append("b") }],
  },
  "after a value that changes too": {
    first: { s: ["<main><i>", "</i>", "</main>"], "0": "x", "1": range("a") },
    updates: [{ "0": "y", "1": append("b") }],
  },
  "after text": {
    first: { s: ["<main>Rows: ", "</main>"], "0": range("a") },
    updates: [{ "0": prepend("b") }],
  },
  "before text": {
    first: { s: ["<main>", " rows</main>"], "0": range("a") },
    updates: [{ "0": append("b") }],
  },
  "after a heading, with a new first row": {
    first: { s: ["<main><h1>t</h1>", "</main>"], "0": range("a") },
    updates: [{ "0": prepend("b") }],
  },
  "before a footer, with a new last row": {
    first: { s: ["<main>", "<i>", "</i></main>"], "0": range("a"), "1": "x" },
    updates: [{ "0": append("b") }, { "0": append("c"), "1": "y" }],
  },
  "between other elements, reordered": {
    first: { s: ["<main><u></u>", "<i>x</i></main>"], "0": range("a", "b") },
    updates: [{ "0": [["o", ["b", "a"]]] }],
  },
  "after a heading that appears and goes": {
    first: { s: ["<main>", "", "</main>"], "0": "", "1": range("a", "b") },
    updates: [
      { "0": { s: ["<h1>new</h1>"] }, "1": append("c") },
      { "0": "", "1": [["r", "a"]] },
    ],
  },
  "in a table, after a head": {
    first: {
      s: ["<table><thead><tr><th>", "</th></tr></thead>", "</table>"],
      "0": "x",
      "1": { ...range("a"), s: ['<tr data-key="', '"><td>', "</td></tr>"] },
    },
    updates: [{ "0": "y", "1": append("b") }, { "1": prepend("c") }],
  },
  "as inputs, which have no closing tag": {
    first: {
      s: ["<main><b>t</b>", "<i>x</i></main>"],
      "0": { ...range("a"), s: ['<input data-key="', '" value="', '">'] },
    },
    updates: [{ "0": append("b") }, { "0": [["o", ["b", "a"]]] }],
  },
  "after a range with the same keys": {
    first: {
      s: ["<main><nav>", "</nav>", "</main>"],
      "0": { ...range("a", "b"), s: ['<button data-key="', '">', "</button>"] },
      "1": range("a", "b", "c"),
    },
    updates: [{ "1": append("d") }, { "1": [["r", "a"]] }],
  },
  "beside a second range": {
    first: { s: ["<main>", "", "</main>"], "0": range("a"), "1": range("x") },
    updates: [{ "0": append("b") }, { "1": prepend("y") }, { "0": [["r", "a"]], "1": append("z") }],
  },
};

interface Page {
  wrapper: HTMLElement;
  /** Send an update, and check the page against a full render. */
  update(u: any): void;
  hits(): number;
}

const html = (el: Element) => el.innerHTML; // whitespace counts too

function open(first: any): Page {
  document.body.innerHTML = `<div data-lvt-id="w"></div>`;
  let hits = 0;
  const wrapper = document.body.firstElementChild as HTMLElement;
  const client = new LiveTemplateClient();
  (client as any).focusManager.attach(wrapper); // connect() does this
  const state = new TreeRenderer(createLogger({ level: "silent" }));
  const want = document.createElement("div");
  const update = (u: any) => {
    const { y, z } = client.updateDOM(wrapper, clone(u));
    if (z.length === 1 && z[0].rule === "z7") hits += y.filter(({ rule }) => rule === "y8").length;
    state.applyUpdate(clone(u));
    want.innerHTML = state.renderState();
    expect(html(wrapper)).toBe(html(want));
  };
  update(first);
  return { wrapper, update, hits: () => hits };
}

const row = (page: Page, key: string) =>
  page.wrapper.querySelector(`[data-key="${key}"]`) as HTMLElement;

beforeEach(() => {
  jest.spyOn(console, "debug").mockImplementation(() => {});
  // Logged when an update falls back to a full render, which is checked too.
  jest.spyOn(console, "warn").mockImplementation(() => {});
});
afterEach(() => {
  jest.restoreAllMocks();
});

describe("a keyed range updated in place", () => {
  it.each(Object.entries(cases))("%s", (_name, { first, updates }) => {
    const page = open(first);
    for (const u of updates) {
      const before = new Set(page.wrapper.querySelectorAll("[data-key]"));
      const removed = JSON.stringify(u).split('["r"').length - 1;
      const hits = page.hits();
      page.update(u);
      const kept = Array.from(page.wrapper.querySelectorAll("[data-key]")).filter(
        (el) => before.has(el)
      );
      expect(kept.length).toBe(before.size - removed);
      const ranges = Object.values(u).filter(
        (v: any) => Array.isArray(v) && Array.isArray(v[0])
      ).length;
      expect(page.hits() - hits).toBe(ranges);
    }
  });

  it("keeps the whitespace between rows and around the range", () => {
    const page = open({
      s: ["<main>\n  <h1>t</h1>\n  ", "\n  <i>f</i>\n</main>"],
      "0": { ...range("a", "b"), s: ['\n    <p data-key="', '">', "</p>\n  "] },
    });
    const before = page.wrapper.innerHTML;
    page.update({ "0": [["u", "a", { "1": "A" }]] });
    expect(page.hits()).toBe(1);
    expect(page.wrapper.innerHTML).toBe(before.replace(">a<", ">A<"));
  });

  it("keeps focus and typed text in a row while a value beside the range changes", () => {
    const page = open({
      s: ["<main><i>", "</i>", "</main>"],
      "0": "1",
      "1": {
        ...range("a", "b"),
        s: ['<p data-key="', '"><input name="', '"></p>'],
      },
    });
    const input = row(page, "b").querySelector("input")!;
    input.focus();
    input.value = "typed";
    const moved = jest.spyOn(page.wrapper.firstElementChild!, "insertBefore");
    page.update({ "0": "2", "1": append("c") });
    expect(page.hits()).toBe(1);
    expect(document.activeElement).toBe(input);
    expect(input.value).toBe("typed");
    expect(moved.mock.calls.map(([n]) => n)).toEqual([row(page, "c")]);
  });

  it("adopts a row the page made beside a footer", () => {
    const page = open({
      s: ["<main>", "<i>f</i></main>"],
      "0": range("a"),
    });
    const local = row(page, "a").cloneNode(true) as HTMLElement;
    local.setAttribute("data-key", "b");
    row(page, "a").after(local);
    page.update({ "0": append("b") });
    expect(page.hits()).toBe(1);
    expect(row(page, "b")).toBe(local);
  });

  it("keeps a row the page made while the range alone gets other updates", () => {
    const page = open({ s: ["<ul>", "</ul>"], "0": range("a") });
    const local = row(page, "a").cloneNode(true) as HTMLElement;
    local.setAttribute("data-key", "local");
    row(page, "a").after(local);
    const client = () => row(page, "local");
    expect(() => page.update({ "0": [["u", "a", { "1": "A" }]] })).toThrow();
    expect(client()).toBe(local); // the only difference from a full render
  });

  it("moves a row between two ranges that share a container", () => {
    const page = open({
      s: ["<main><h2>todo</h2>", "<h2>done</h2>", "</main>"],
      "0": range("a", "b"),
      "1": range("c"),
    });
    page.update({ "0": [["r", "a"]], "1": append("a") });
    page.update({ "0": prepend("c"), "1": [["r", "c"]] });
    expect(page.hits()).toBe(4);
  });

  it("removes the moved row, not its new copy, when the old range shows its else", () => {
    const page = open({
      s: ["<section>", "</section><section>", "</section>"],
      "0": range("a"),
      "1": range("b"),
    });
    page.update({ "0": { s: ["<em>empty</em>"] }, "1": append("a") });
    expect(page.hits()).toBe(1);
  });

  // The element after the row that moves away gets a new neighbour, or none.
  it.each([
    ["nothing", "<main>", "<h2>t</h2>"],
    ["an element", "<main><h1>t</h1>", "<h2>t</h2>"],
    ["an element and spaces", "<main> <h1>t</h1> ", " <h2>t</h2> "],
  ])("moves the only row of a range that has %s before it", (_, before, between) => {
    const page = open({
      s: [before, between, "</main>"],
      "0": range("a"),
      "1": range("b"),
    });
    page.update({ "0": { s: ["<i>none</i>"] }, "1": append("a") });
    expect(page.hits()).toBe(1);
  });

  it("renders the page in full when another list could be the one to update", () => {
    const page = open({
      s: ["<nav>", "</nav><main>", "</main>"],
      "0": range("a", "b"),
      "1": range("a", "b"),
    });
    page.update({ "1": append("c") });
    expect(page.hits()).toBe(1);
    const main = page.wrapper.lastElementChild!;
    main.append(main.firstElementChild!); // the page reorders its own list first
    page.update({ "1": [["o", ["b", "c", "a"]]] });
    expect(page.hits()).toBe(1);
  });

  it("renders the page in full when a row is more than one element", () => {
    const page = open({
      s: ["<dl>", "</dl>"],
      "0": { ...range("a"), s: ['<dt data-key="', '">t</dt><dd>', "</dd>"] },
    });
    page.update({ "0": append("b") });
    page.update({ "0": [["r", "a"]] });
    page.update({ "0": [["r", "b"]] });
    expect(page.hits()).toBe(0);
  });

  it("updates in place after a range that began empty got its first rows", () => {
    const page = open({
      s: ["<main><h1>t</h1>", "</main>"],
      "0": { d: [], s: [""] },
    });
    const { s, m } = range();
    page.update({ "0": [["a", [item("a")], s, m]] });
    page.update({ "0": append("b") });
    expect(page.hits()).toBe(1);
  });

  it("removes every row and adds new ones in one update", () => {
    const page = open({
      s: ["<main><h1>t</h1>", "<i>f</i></main>"],
      "0": range("a", "b"),
    });
    page.update({ "0": [["r", "a"], ["r", "b"], ["a", [item("c"), item("d")]]] });
    page.update({ "0": [["r", "c"], ["r", "d"]] });
    expect(page.hits()).toBe(2);
  });
});

describe("what is beside the rows changes in the same update", () => {
  const rows = (...s: string[]) => ({ ...range("a", "b", "c"), s });
  const P = ['<p data-key="', '">', "</p>\n"];
  const on = (tag: string) => ({ s: [`<${tag}>t</${tag}>`] });

  it("removes a heading before rows with whitespace between them", () => {
    const page = open({
      s: ["<main>\n ", "\n ", "\n <i>f</i>\n</main><b>", "</b>"],
      "0": on("h1"),
      "1": rows('\n <p data-key="', '">', "</p>\n"),
      "2": "0",
    });
    page.update({ "0": "", "1": append("d") });
    page.update({ "2": "1" });
    expect(page.wrapper.querySelector("b")!.textContent).toBe("1");
  });

  it("removes two elements before the rows, with a keyed element after them", () => {
    const page = open({
      s: ["<main> ", "", '<b data-key="x">k</b>', "</main>"],
      "0": { s: ["<h1>t</h1><h2>u</h2>"] },
      "1": rows(...P),
      "2": "items",
    });
    page.update({ "0": "", "1": [["u", "a", { "1": "A" }]] });
    page.update({ "0": { s: ["<h1>t</h1><h2>u</h2>"] }, "1": [["o", ["c", "a", "b"]]] });
    expect(page.hits()).toBe(2);
  });

  it("leaves elements with the same keys elsewhere alone", () => {
    const page = open({
      s: ["<nav>", "</nav><main>", "", "", "<i>f</i></main>"],
      "0": { ...range("a", "z", "b"), s: ['<button data-key="', '">', "</button>"] },
      "1": on("h1"),
      "2": on("h2"),
      "3": rows(...P),
    });
    page.update({ "1": "", "2": "", "3": [["u", "a", { "1": "A" }]] });
    expect(page.hits()).toBe(1);
  });

  it("does not move the rows, so focus in them stays", () => {
    const page = open({
      s: ["<main>", "", "", "<div>f</div></main>"],
      "0": "",
      "1": "",
      "2": rows('<p data-key="', '">', "<button>x</button></p>"),
    });
    const button = row(page, "b").querySelector("button")!;
    button.focus();
    page.update({ "0": on("div"), "1": on("div"), "2": append("d") });
    expect(document.activeElement).toBe(button);
    page.update({ "0": "", "1": "", "2": [["r", "a"]] });
    expect(document.activeElement).toBe(button);
    expect(page.hits()).toBe(2);
  });

  it.each([[["b", "a", "c"]], [["c", "b", "a"]], [["a", "c", "b"]]])(
    "does not move the row with focus in a new order: %s",
    (order) => {
      const page = open({
        s: ["<main><h1>t</h1>", "<i>f</i></main>"],
        "0": rows('<p data-key="', '">', "<button>x</button></p>"),
      });
      const button = row(page, "b").querySelector("button")!;
      button.focus();
      page.update({ "0": [["o", order]] });
      expect(document.activeElement).toBe(button);
      expect(page.hits()).toBe(1);
    }
  );

  it("does not move the rows when they are deeper in the changed part", () => {
    const page = open({
      s: ["", "<section><ul>", "</ul></section>", "<hr>"],
      "0": "",
      "1": rows('<li data-key="', '">', "<button>x</button></li>"),
      "2": range("k"),
    });
    const button = row(page, "b").querySelector("button")!;
    button.focus();
    page.update({ "0": on("section"), "1": append("d"), "2": append("l") });
    expect(document.activeElement).toBe(button);
    expect(page.hits()).toBe(2);
  });

  it("does not take a field out of a row for a panel with the same key", () => {
    const page = open({
      s: ["<main><ul>", "</ul>", "</main>"],
      "0": rows('<li data-key="', '"><input name="title" value="', '"></li>'),
      "1": "",
    });
    page.update({
      "0": [["u", "a", { "1": "A" }]],
      "1": { s: ['<section data-key="a"><input name="title"></section>'] },
    });
    expect(row(page, "a").querySelector("input")).not.toBe(null);
  });

  it("runs the hooks of elements that come and go beside the rows", () => {
    const g = window as any;
    g.seen = [];
    const page = open({
      s: ["<main>", "", "</main>"],
      "0": "",
      "1": range("a"),
    });
    const hook = (n: string) => `lvt-${n}="window.seen.push('${n}')"`;
    page.update({
      "0": { s: [`<h1 ${hook("mounted")} ${hook("destroyed")}><b ${hook("mounted")}>t</b></h1>`] },
      "1": append("b"),
    });
    page.update({ "0": "", "1": append("c") });
    expect(g.seen).toEqual(["mounted", "mounted", "destroyed"]);
    delete g.seen;
  });
});

describe("keyed elements and fields that move", () => {
  const field = { s: ['<input name="title" lvt-destroyed="window.gone.push(1)">'] };
  const wrapped = { s: ['<div class="err"><input name="title"><em>bad</em></div>'] };
  const bold = { s: ['<b data-key="K">k</b>'] };
  const buttons = (...keys: string[]) => ({
    ...range(...keys),
    s: ['<p data-key="', '">', "<button>x</button></p>"],
  });

  beforeEach(() => ((window as any).gone = []));
  afterEach(() => delete (window as any).gone);

  it("keeps the text of a field that gets a wrapper", () => {
    const page = open({ s: ["<main>", "", "</main>"], "0": field, "1": range("a") });
    page.wrapper.querySelector("input")!.value = "typed";
    page.update({ "0": wrapped, "1": append("b") });
    expect(page.wrapper.querySelector("input")!.value).toBe("typed");
  });

  it("does not run the destroy hook of a field that moves elsewhere", () => {
    const page = open({
      s: ["<main>", "", "</main><footer>", "</footer>"],
      "0": field,
      "1": range("a"),
      "2": "",
    });
    page.update({ "0": "", "1": append("b"), "2": field });
    expect((window as any).gone).toEqual([]);
  });

  it("moves a keyed element into the container", () => {
    const page = open({
      s: ["<main>", "", "</main>", ""],
      "0": "",
      "1": range("a"),
      "2": { s: ['<div></div><input name="f"><b data-key="K">k</b>'] },
    });
    page.update({
      "0": bold,
      "1": append("b"),
      "2": { s: ['<div><input name="f"></div>'] },
    });
  });

  it("finishes the update when morphdom loses its place", () => {
    const page = open({
      s: ["<main><h1>t</h1>", "<section>", "", "</section>", "</main>"],
      "0": range("a", "b"),
      "1": { s: [""] },
      "2": range("x"),
      "3": bold,
    });
    page.update({
      "0": [["o", ["b", "a"]]],
      "1": { s: ['<i>x</i><b data-key="K">k</b><div></div>'] },
      "2": append("y"),
      "3": { s: ['<b data-key="K2">2</b>'] },
    });
  });

  it("keeps focus in a row when a keyed sibling goes past the rows", () => {
    const page = open({
      s: ["<main>", "", "", "</main>"],
      "0": bold,
      "1": buttons("a", "b"),
      "2": "",
    });
    const button = row(page, "b").querySelector("button")!;
    button.focus();
    page.update({ "0": "", "1": append("c"), "2": bold });
    expect(document.activeElement).toBe(button);
  });

  it("runs the destroy hook of a keyed element inside a removed sibling", () => {
    const page = open({
      s: ["<main>", "", "</main>"],
      "0": { s: ['<section><b data-key="K" lvt-destroyed="window.gone.push(2)">k</b></section>'] },
      "1": range("a"),
    });
    page.update({ "0": "", "1": append("b") });
    expect((window as any).gone).toEqual([2]);
    expect(page.hits()).toBe(1);
  });

  it.each([
    ["another tag", "<section>", "</section>", "<article>", "</article>"],
    ["a new tag", "", "", '<section class="w">', "</section>"],
    ["no tag", "<section>", "</section>", "", ""],
  ])("shows every row when the rows get %s around them", (_n, o1, c1, o2, c2) => {
    const page = open({
      s: ["", "<ul>", "</ul>", "", ""],
      "0": { s: [o1] },
      "1": range("a"),
      "2": { s: [c1] },
      "3": range("x"),
    });
    page.update({ "0": { s: [o2] }, "1": append("b"), "2": { s: [c2] }, "3": append("y") });
  });
});

describe("rows that need care", () => {
  const O = ['<option data-key="', '" value="', '"', ">x</option>"];
  const option = (k: string, sel = "") => ({ "0": k, "1": k, "2": sel });

  it.each([
    ["alone", "<select>"],
    ["after a prompt", '<select><option value="">pick</option>'],
  ])("keeps the choice in a select: options %s", (_name, open_) => {
    const page = open({
      s: [open_, "</select>"],
      "0": { d: ["a", "b", "c"].map((k) => option(k)), s: O, m: { idKey: "0" } },
    });
    const select = page.wrapper.querySelector("select")!;
    select.value = "b";
    page.update({ "0": [["a", [option("d")]]] });
    expect(select.value).toBe("b");
  });

  it.each([
    ["the value of another option", [["u", "c", { "1": "new" }]], 1],
    ["which option is selected", [["u", "a", { "2": " selected" }], ["u", "b", { "2": "" }]], 0],
    ["the same the other way round", [["u", "b", { "2": "" }], ["u", "a", { "2": " selected" }]], 0],
  ])("selects the right option when the server changes %s", (_name, ops, at) => {
    const page = open({
      s: ["<select>", "</select>"],
      "0": {
        d: [option("a"), option("b", " selected"), option("c")],
        s: O,
        m: { idKey: "0" },
      },
    });
    page.update({ "0": ops });
    expect(page.hits()).toBe(1);
    expect(page.wrapper.querySelector("select")!.selectedIndex).toBe(at);
  });

  it.each([
    ["the server chose", " selected", "b"],
    ["the user chose", "", "b"],
  ])("keeps the option %s when the prompt beside the rows changes", (_name, mark, value) => {
    const page = open({
      s: ['<select><option value="">', "</option>", "</select>"],
      "0": "pick 2",
      "1": { d: [option("a"), option("b", mark)], s: O, m: { idKey: "0" } },
    });
    const select = page.wrapper.querySelector("select")!;
    select.value = value;
    page.update({ "0": "pick 3", "1": [["a", [option("c")]]] });
    expect(select.value).toBe(value);
    expect(page.hits()).toBe(1);
  });

  it("keeps the value the user chose when the options beside the rows shift", () => {
    const plain = (...v: string[]) => ({
      s: [v.map((x) => `<option value="${x[0]}">${x}</option>`).join("")],
    });
    const page = open({
      s: ["<select>", "", "</select>"],
      "0": plain("x", "y", "z 1"),
      "1": { d: [option("a")], s: O, m: { idKey: "0" } },
    });
    const select = page.wrapper.querySelector("select")!;
    select.value = "y";
    page.update({ "0": plain("y", "z 2"), "1": [["a", [option("b")]]] });
    expect(select.value).toBe("y");
  });

  it.each([
    ["beside the rows", { "0": "", "1": [["a", [option("b")]]] }, " selected", ""],
    ["on a row", { "1": [["u", "a", { "2": "" }]] }, "", " selected"],
  ])("goes back to the first option when the server clears its choice %s", (_n, u, me, a) => {
    const page = open({
      s: [
        '<select><option value="">pick</option><option value="me"',
        ">me</option>",
        "</select>",
      ],
      "0": me,
      "1": { d: [option("a", a)], s: O, m: { idKey: "0" } },
    });
    page.update(u);
    expect(page.wrapper.querySelector("select")!.value).toBe("");
  });

  it("keeps unconfirmed rows of an emptied list when another list changed since", () => {
    const li = (k: string) => ({ ...range(k), s: ['<li data-key="', '">', "</li>"] });
    const page = open({
      s: ["<ul>", "</ul><ol>", "</ol>"],
      "0": li("a"),
      "1": li("q"),
    });
    page.update({ "0": [["r", "a"]] });
    page.update({ "1": append("r") });
    const ul = page.wrapper.querySelector("ul")!;
    ul.innerHTML = '<li data-key="x">x</li><li data-key="y">y</li>';
    const y = ul.lastElementChild!;
    expect(() => page.update({ "0": append("x") })).toThrow(); // y is not confirmed yet
    expect(y.isConnected).toBe(true);
  });

  it("leaves what is beside the rows alone in an open popover", () => {
    const page = open({
      s: ["<div popover>", "", "</div>"],
      "0": { s: ["<em>one</em>"] },
      "1": range("a"),
    });
    const pop = page.wrapper.firstElementChild!;
    const matches = pop.matches.bind(pop);
    (pop as any).matches = (s: string) => s.includes("popover-open") || matches(s);
    expect(() =>
      page.update({ "0": { s: ["<b>two</b>"] }, "1": append("b") })
    ).toThrow(); // shown when the popover closes
    expect(pop.textContent).toBe("oneab");
  });

  it("does not put a row in a list that now shows something else", () => {
    const ul = (...keys: string[]) => ({
      ...range(...keys),
      s: ['<li data-key="', '">', "</li>"],
    });
    const page = open({
      s: ["", "<ul>", "</ul><main>", "</main>"],
      "0": "",
      "1": ul("a"),
      "2": range("x"),
    });
    page.update({ "1": [["r", "a"]] });
    page.update({ "0": { s: ["<ul><li>note</li></ul>"] }, "2": append("y") });
    page.update({ "1": append("b") });
  });

  it("looks at each element beside the rows once, however many there are", () => {
    const many = (p: string) => range(...Array.from({ length: 1000 }, (_, i) => p + i));
    const page = open({ s: ["<main>", "<hr>", "</main>"], "0": range("a"), "1": many("o") });
    const read = jest.spyOn(Element.prototype, "getAttribute");
    page.update({ "0": append("b"), "1": many("n") });
    expect(read.mock.calls.length < 100_000).toBe(true);
    expect(page.hits()).toBe(1);
  });

  it("asks lvt-guard before it changes a row", () => {
    const page = open({
      s: ["<main lvt-guard><h1>", "</h1>", "</main>"],
      "0": "1",
      "1": range("a"),
    });
    page.wrapper.addEventListener("lvt:before-update", (e) => e.preventDefault());
    const before = page.wrapper.innerHTML;
    expect(() => page.update({ "0": "2", "1": append("b") })).toThrow();
    expect(page.wrapper.innerHTML).toBe(before);
  });

  it("finds the rows when the key is on an element inside them", () => {
    const page = open({
      s: ['<div class="list">', "</div>"],
      "0": {
        ...range("a"),
        s: ['<div class="card"><button data-key="', '">', "</button></div>"],
      },
    });
    page.update({ "0": append("b") });
  });

  it.each([
    ["removed a row", (ul: Element) => ul.children[1].remove(), [["r", "b"]]],
    ["moved a row", (ul: Element) => ul.prepend(ul.children[1]), [["u", "a", { "1": "A" }]]],
    ["emptied the list", () => {}, [["r", "a"], ["r", "b"]]],
  ])("keeps a row the page made when it also %s", (_name, change, ops) => {
    const page = open({
      s: ["<ul>", "</ul>"],
      "0": { ...range("a", "b"), s: ['<li data-key="', '"><input value="', '"></li>'] },
    });
    const ul = page.wrapper.querySelector("ul")!;
    const add = (k: string) => {
      const li = document.createElement("li");
      li.setAttribute("data-key", k);
      li.innerHTML = "<input>";
      ul.append(li);
      return li;
    };
    const emptied = _name === "emptied the list";
    if (emptied) page.update({ "0": ops });
    const x = add("x");
    const y = add("y");
    y.querySelector("input")!.focus();
    if (!emptied) change(ul);
    const update = { "0": emptied ? append("x") : ops };
    expect(() => page.update(update)).toThrow(); // y is not confirmed yet
    expect(x.isConnected && y.isConnected).toBe(true);
    expect(document.activeElement).toBe(y.querySelector("input"));
  });

  it("adds an svg row as an svg element", () => {
    const page = open({
      s: ["<svg><title>t</title>", "</svg>"],
      "0": { ...range("a"), s: ['<g data-key="', '">', "</g>"] },
    });
    page.update({ "0": append("b") });
    expect(page.hits()).toBe(1);
    expect(row(page, "b").namespaceURI).toBe("http://www.w3.org/2000/svg");
  });

  it("shows an update that was deferred while a datalist input had focus", () => {
    const page = open({
      s: ['<input list="l"><datalist id="l"><option value="q"></datalist><ul>', "</ul>"],
      "0": range("a", "b"),
    });
    const input = page.wrapper.querySelector("input")!;
    input.focus();
    expect(() => page.update({ "0": [["u", "a", { "1": "new" }]] })).toThrow();
    input.blur();
    page.update({ "0": append("c") });
    page.update({ "0": append("d") });
    expect(page.hits()).toBe(1);
  });

  it("does not defer a forced update in a row while a datalist input has focus", () => {
    const page = open({
      s: ['<input list="l"><datalist id="l"><option value="q"></datalist><ul>', "</ul>"],
      "0": { ...range("a", "b"), s: ['<li data-key="', '">', "</li>"] },
    });
    page.wrapper.querySelector("input")!.focus();
    const forced = { s: ["<b data-lvt-force-update>", "</b>"], "0": "new" };
    expect(() => page.update({ "0": [["u", "a", { "1": forced }]] })).toThrow(); // the mark is taken off
    expect(page.hits()).toBe(1);
    expect(row(page, "a").innerHTML).toBe("<b>new</b>");
  });
});

describe("the whitespace between rows", () => {
  const spaced: Record<string, string[]> = {
    "after each row": ['<b data-key="', '">', "</b> "],
    "before each row": [' <b data-key="', '">', "</b>"],
    "on both sides": ['\n  <b data-key="', '">', "</b>\n"],
  };
  const ops: Record<string, any[]> = {
    "adds a row at the end": append("n"),
    "adds a row at the start": prepend("n"),
    "adds two rows in the middle": [["i", "a", [item("n"), item("m")]]],
    "removes the first row": [["r", "a"]],
    "removes a row in the middle": [["r", "b"]],
    "removes the last row": [["r", "c"]],
    "reorders the rows": [["o", ["c", "a", "b"]]],
    "replaces every row": [["r", "a"], ["r", "b"], ["r", "c"], ["a", [item("n"), item("m")]]],
    "empties the list": [["r", "a"], ["r", "b"], ["r", "c"]],
  };
  const around = { alone: ["<div>\n", "\n</div>"], beside: ["<div>\n<i>x</i> ", " <i>y</i>\n</div>"] };
  const all = Object.keys(spaced).flatMap((space) =>
    Object.keys(ops).flatMap((op) => Object.keys(around).map((where) => [space, op, where]))
  );

  it.each(all)("%s: is right when an update %s, %s", (space, op, where) => {
    const page = open({
      s: around[where as keyof typeof around],
      "0": { ...range("a", "b", "c"), s: spaced[space] },
    });
    page.update({ "0": ops[op] });
    expect(page.hits()).toBe(1);
    page.update({ "0": append("z") });
  });
});

describe("the whitespace of rows that end or start in an unusual way", () => {
  const list = (s: string[], slots = {}) => ({
    ...range("a", "b", "c"),
    d: ["a", "b", "c"].map((k) => ({ ...item(k), ...slots })),
    s,
  });
  const add = (op: string, slots = {}) => [[op, [{ ...item("d"), ...slots }]]];
  const kinds: Array<[string, string[], any]> = [
    ["an empty last slot", ['<b data-key="', '">', "</b> ", ""], { "2": "" }],
    ["space on both sides of an empty slot", ['<b data-key="', '">', "</b>\n", "\n"], { "2": "" }],
    ["an entity", ['<b data-key="', '">', "</b>&nbsp;\n"], {}],
    ["Windows line breaks", ['\r\n<b data-key="', '">', "</b>\r\n"], {}],
  ];
  const layouts = [
    ["<main>", "</main>"],
    ["<main><i>x</i>", "<u>y</u></main>"],
  ];
  it.each(kinds.flatMap((kind) => layouts.map((s) => [...kind, s] as const)))(
    "%s",
    (_name, statics, slots, s) => {
      const page = open({ s, "0": list(statics, slots) });
      const updates = [
        add("a", slots),
        [["r", "b"]],
        [["o", ["d", "a", "c"]]],
        [["u", "c", { "1": "new" }]],
        [["r", "d"], ["i", "a", [{ ...item("e"), ...slots }]]],
        [["p", [{ ...item("f"), ...slots }]]],
        [["r", "c"]],
      ];
      for (const u of updates) page.update({ "0": u });
      expect(page.hits()).toBe(updates.length);
    }
  );

  it("is right beside a row that the page made", () => {
    const page = open({ s: ["<p>", "</p>"], "0": list(['<b data-key="', '">', "</b> "]) });
    row(page, "a").insertAdjacentHTML("afterend", '<b data-key="n">n</b>');
    page.update({ "0": [["i", "a", [item("n")]]] });
  });

  it("is right when a slot at the end of a row changes to a space", () => {
    const page = open({ s: ["<p>", "</p>"], "0": list(['<b data-key="', '">', "</b>", ""], { "2": "" }) });
    page.update({ "0": [["u", "a", { "2": { s: [" "] } }]] });
  });

  it("leaves the text between rows that stay together as it is", () => {
    const page = open({ s: ["<main>", "</main>"], "0": list(['<b data-key="', '">', "</b>\n"]) });
    const between = row(page, "a").nextSibling;
    page.update({ "0": append("d") });
    page.update({ "0": [["o", ["d", "a", "b", "c"]]] });
    expect(row(page, "a").nextSibling).toBe(between);
  });
});

describe("rows that leave out their closing tag", () => {
  it.each([
    ["list items", ["<ul>", "</ul>"], ['<li data-key="', '">', ""]],
    ["list items on their own lines", ["<ul>", "</ul>"], ['<li data-key="', '"><b>b</b>', ""]],
    ["options", ["<select>", "</select>"], ['<option data-key="', '">', ""]],
    ["table rows", ["<table><tr><th>h</th></tr>", "</table>"], ['<tr data-key="', '"><td>', ""]],
  ])("%s", (_name, s, statics) => {
    const page = open({ s, "0": { ...range("a", "b"), s: statics } });
    page.update({ "0": append("c") });
    page.update({ "0": [["u", "a", { "1": "new" }]] });
    page.update({ "0": [["o", ["c", "a", "b"]]] });
    page.update({ "0": [["r", "a"]] });
    expect(page.hits()).toBe(4);
  });
});

describe("rows with a second element that an if shows", () => {
  const more = { s: ["<hr>"] };
  it.each<[string, any]>([
    ["is removed", [["r", "b"]]],
    ["moves", [["o", ["c", "b", "a"]]]],
    ["loses it", [["u", "b", { "2": "" }]]],
    ["is last and removed", [["o", ["a", "c", "b"]], ["r", "b"]]],
  ])("is right when the row %s", (_name, ops) => {
    const d = ["a", "b", "c"].map((k) => ({ ...item(k), "2": k === "b" ? more : "" }));
    for (const rows of [d, d.slice(0, 2)]) {
      const page = open({ s: ["<main>", "</main>"], "0": { ...range(), d: rows, s: ['<p data-key="', '">', "</p>", ""] } });
      const keys = rows.map((r) => r["0"]);
      page.update({ "0": ops.map((op: any) => (op[0] === "o" ? ["o", op[1].filter((k: string) => keys.includes(k))] : op)) });
    }
  });
});

describe("rows with a second element whose name starts like the row's", () => {
  it.each([
    ["a pre after a p", ['<p data-key="', '">', "</p><pre>x</pre>"]],
    ["an article after an a", ['<a data-key="', '">', "</a> <article>x</article>"]],
  ])("is right with %s", (_name, s) => {
    for (const ops of [[["r", "b"]], [["o", ["c", "b", "a"]]], append("d")]) {
      const page = open({ s: ["<main>", "</main>"], "0": { ...range("a", "b", "c"), s } });
      page.update({ "0": ops });
    }
    for (const ops of [[["r", "a"]], [["u", "a", { "1": "new" }]], append("b")]) {
      const page = open({ s: ["<main>", "</main>"], "0": { ...range("a"), s } });
      page.update({ "0": ops });
    }
  });
});

describe("a reorder of one of two lists with the same keys", () => {
  // The heading makes the second case compare the whole page.
  it.each([["in place", {}], ["with a full comparison", { "0": { s: ["<h1>t</h1>"] } }]])(
    "keeps the field the user types in, %s",
    (_name, beside) => {
      const s = ['<p data-key="', '">', '<input name="t"></p>'];
      const list = () => ({ ...range("a", "b", "c"), s });
      const page = open({ s: ["<main>", "<nav>", "</nav><div>", "</div></main>"], "0": "", "1": list(), "2": list() });
      const field = page.wrapper.querySelector<HTMLInputElement>('div [data-key="b"] input')!;
      field.focus();
      field.value = "typed";
      page.update({ ...beside, "2": [["o", ["c", "b", "a"]]] });
      expect(document.activeElement).toBe(field);
      expect(page.wrapper.querySelector<HTMLInputElement>('div [data-key="b"] input')!.value).toBe("typed");
    }
  );
});

describe("keys with a character that HTML escapes", () => {
  it("are told apart in two lists with the same keys", () => {
    const list = () => ({ ...range(), d: ["a&amp;b", "c&amp;d"].map(item) });
    const page = open({ s: ["<nav>", "</nav><main>", "</main>"], "0": list(), "1": list() });
    page.update({ "1": [["u", "a&amp;b", { "1": "new" }]] });
    page.update({ "0": [["r", "c&amp;d"]] });
    expect(page.wrapper.querySelector("nav")!.textContent).toBe("a&b");
    expect(page.wrapper.querySelector("main")!.textContent).toBe("newc&d");
    expect(page.hits()).toBe(2);
  });

  it.each([[["<p data-key=\"", "\">", "</p>"]], [["<dt data-key=\"", "\">", "</dt><dd>x</dd>"]]])(
    "are found by every operation, %j",
    (s) => {
      const of = (k: string) => item(k.replace(/&/g, "&amp;").replace(/"/g, "&#34;"));
      const page = open({
        s: ["<main>", "</main>"],
        "0": { ...range(), d: ["a&b", "c", "d"].map(of), s },
      });
      const keys = () =>
        Array.from(page.wrapper.querySelectorAll("[data-key]"), (el) => el.getAttribute("data-key"));
      page.update({ "0": [["r", "c"], ["o", ["d", "a&amp;b"]]] });
      expect(keys()).toEqual(["d", "a&b"]);
      page.update({ "0": [["u", "a&amp;b", { "1": "new" }], ["i", "a&amp;b", [of('e"f')]]] });
      expect(page.wrapper.textContent).toContain("new");
      page.update({ "0": [["r", "a&amp;b"]] });
      expect(keys()).toEqual(["d", 'e"f']);
    }
  );

  // data-key="row-{{.ID}}": the key is text and a value, and stands in _k.
  const composite = (k: string) => ({ "0": k, "1": k, _k: `row-${k}` });
  const pageKeys = (page: Page) =>
    Array.from(page.wrapper.querySelectorAll("[data-key]"), (el) => el.getAttribute("data-key"));

  it("are found when the key is text and a value", () => {
    const page = open({
      s: ["<ul>", "</ul>"],
      "0": {
        d: ["c", "a&amp;b", "d"].map(composite),
        s: ['<li data-key="row-', '">', "</li>"],
        m: { idKey: "_k" },
      },
    });
    const kept = row(page, "row-a&b");
    page.update({ "0": [["o", ["row-a&amp;b", "row-d", "row-c"]]] });
    expect(pageKeys(page)).toEqual(["row-a&b", "row-d", "row-c"]);
    page.update({ "0": [["u", "row-a&amp;b", { "1": "new" }]] });
    page.update({ "0": [["i", "row-a&amp;b", composite("e&#34;f")]] });
    expect(pageKeys(page)).toEqual(["row-a&b", 'row-e"f', "row-d", "row-c"]);
    expect(kept.textContent).toBe("new");
    expect(kept.isConnected).toBe(true);
    page.update({ "0": [["r", "row-a&amp;b"]] });
    expect(pageKeys(page)).toEqual(['row-e"f', "row-d", "row-c"]);
    expect(page.hits()).toBe(4);
  });

  it("name a row that the page made, also when the text looks like an entity", () => {
    const page = open({ s: ["<main>", "</main>"], "0": range("a") });
    const made = document.createElement("p");
    made.dataset.key = made.textContent = "x&amp;y";
    page.wrapper.querySelector("main")!.append(made);
    page.update({ "0": append("x&amp;amp;y") });
    expect(pageKeys(page)).toEqual(["a", "x&amp;y"]);
    expect(row(page, "x&amp;y")).toBe(made);
    expect(page.hits()).toBe(1);
  });

  it("find the space at the end of a row, which can differ by row", () => {
    const spaced = (k: string, end: string) => ({ ...item(k), "2": end });
    const page = open({
      s: ["<main>", "</main>"],
      "0": {
        ...range(),
        d: [spaced("a&amp;b", " "), spaced("c", ""), spaced("d", "\n")],
        s: ['<p data-key="', '">', "</p>", ""],
      },
    });
    // c moves away, so the gap after a&b is a new one.
    page.update({ "0": [["o", ["c", "a&amp;b", "d"]]] });
    expect(page.wrapper.querySelector("main")!.innerHTML).toContain("a&amp;b</p> <p");
    expect(page.hits()).toBe(1);
  });

  it("find the space of each row in a long list", () => {
    const keys = Array.from({ length: 24 }, (_, i) => `k&amp;${i}`);
    const page = open({
      s: ["<main>", "</main>"],
      "0": {
        ...range(),
        d: keys.map((k, i) => ({ ...item(k), "2": i % 2 ? " " : "" })),
        s: ['<p data-key="', '">', "</p>", ""],
      },
    });
    page.update({ "0": [["o", [...keys].reverse()]] });
    expect(page.hits()).toBe(1);
  });

  it("find the rows that the page itself moved", () => {
    const page = open({ s: ["<main>", "</main>"], "0": range("a&amp;b", "c&amp;d") });
    const main = page.wrapper.querySelector("main")!;
    main.append(main.firstElementChild!);
    page.update({ "0": [["o", ["c&amp;d", "a&amp;b"]], ["u", "a&amp;b", { "1": "new" }]] });
    expect(page.hits()).toBe(1);
  });

  it("compare the whole page when two keys are one on the page", () => {
    const first = { s: ["<main>", "</main>"], "0": range("a", "x\ny", "x\ry") };
    open(first).update({ "0": [["r", "x\ry"]] });
    open(first).update({ "0": [["o", ["x\ry", "x\ny", "a"]]] });
    const page = open({ s: ["<main>", "</main>"], "0": range("a", "x\ny") });
    page.update({ "0": append("x\ry") });
    expect(page.wrapper.querySelectorAll("p").length).toBe(3);
  });

  it("can be empty, for a row that is not saved", () => {
    const rows = (idKey: string, make: (k: string) => any) => ({
      s: ["<main>", "</main>"],
      "0": { d: ["", "a", "b"].map(make), s: ['<p data-key="', '">', "</p>"], m: { idKey } },
    });
    for (const first of [
      rows("0", item),
      rows("_k", (k) => (k ? { ...item(k), _k: k } : item(k))), // the server leaves out an empty _k
    ]) {
      const page = open(first);
      page.update({ "0": [["o", ["b", "a", ""]]] });
      page.update({ "0": [["u", "", { "1": "draft" }]] });
      expect(pageKeys(page)).toEqual(["b", "a", ""]);
      expect(page.wrapper.textContent).toBe("badraft");
      expect(page.hits()).toBe(2);
    }
  });
});

it("learns the key's slot again when an inner list changes its template", () => {
  const inner = (v: any) => ({ "0": [["u", "s1", { "1": v }]] });
  const page = open({
    s: ["<div>", "</div>"],
    "0": {
      m: { idKey: "0" },
      s: ['<section data-key="', '">', "</section>"],
      d: [
        {
          "0": "s1",
          "1": {
            s: ["<ol>", "</ol>"],
            "0": { m: { idKey: "1" }, s: ['<li class="', '" data-key="', '">x</li>'], d: [{ "0": "t", "1": "a" }] },
          },
        },
      ],
    },
  });
  page.update(inner({ "0": { d: [], s: [""] }, s: ["<ul>", "</ul>"] }));
  const items = ["a", "b", "c"].map((k) => ({ "0": k, "1": `t${k}` }));
  page.update(inner({ "0": [["a", items, ['<li data-key="', '">', "</li>"], { idKey: "0" }]] }));
  page.update(inner({ "0": [["r", "b"], ["o", ["c", "a"]]] }));
  expect(page.wrapper.textContent).toBe("tcta");
});

it("removes what stood after a row that moves into the element before it", () => {
  const text = (html: string) => ({ s: [html] });
  const page = open({
    s: ["<main>", "</main>"],
    "0": text('<ul></ul><p data-key="a">a</p><i>old</i><u>old</u>'),
  });
  const moved = row(page, "a");
  page.update({ "0": text('<ul><p data-key="a">a</p></ul>') });
  expect(page.wrapper.querySelector("main")!.children.length).toBe(1);
  expect(row(page, "a")).toBe(moved);
});

describe("lists with the same keys", () => {
  it("keep the text after them when a list in between has the key too", () => {
    const none = "<p>none</p>";
    const text = (html: string) => ({ s: [html] });
    const page = open({
      s: ["<main>", "<nav>", "</nav>", none + "</main>"],
      "0": text(none),
      "1": range("a"),
      "2": range("a"),
    });
    const [inNav, below] = Array.from(page.wrapper.querySelectorAll('[data-key="a"]'));
    page.update({ "0": range("a") });
    expect(page.wrapper.querySelectorAll("main > p").length).toBe(3);
    expect(inNav.isConnected).toBe(true);
    expect(inNav.parentElement!.localName).toBe("nav");
    expect(below.isConnected).toBe(true);
  });

  it("keep their rows when one of them gets its first row", () => {
    const empty = { d: [], s: [""] };
    const first = (k: string) => [["a", [item(k)], range().s, { idKey: "0" }]];
    for (const [filled, statics] of [
      ["1", ["<main><nav>", "</nav>", "</main>"]],
      ["0", ["<main>", "<nav>", "</nav></main>"]],
    ] as const) {
      const other = filled === "0" ? "1" : "0";
      const page = open({ s: [...statics], [filled]: range("a", "b"), [other]: empty });
      const kept = row(page, "a");
      page.update({ [other]: first("a") });
      expect(page.wrapper.querySelectorAll('[data-key="a"]').length).toBe(2);
      expect(kept.isConnected).toBe(true);
      expect(kept.parentElement!.localName).toBe(page.wrapper.querySelector('[data-key="b"]')!.parentElement!.localName);
    }
  });

  const twins = (s: string[]) => ({ s, "0": range("a", "b"), "1": range("a", "b") });
  const keysOf = (els: ArrayLike<Element>) => Array.from(els, (el) => el.getAttribute("data-key"));

  it.each([
    ["in two containers", ["<nav>", "</nav><main>", "</main>"]],
    ["in one container", ["<main>", "<hr>", "</main>"]],
    ["next to each other", ["<main>", "", "</main>"]],
  ])("updates only the one the server names, %s", (_name, statics) => {
    for (const slot of ["0", "1"]) {
      const page = open(twins(statics));
      const before = Array.from(page.wrapper.querySelectorAll("p"));
      page.update({ [slot]: [["u", "b", { "1": "new" }]] });
      page.update({ [slot]: append("c") });
      page.update({ [slot]: [["r", "a"]] });
      expect(page.hits()).toBe(3);
      const gone = before[slot === "0" ? 0 : 2];
      expect(before.filter((el) => !el.isConnected)).toEqual([gone]);
    }
  });

  it("updates both in one update", () => {
    const page = open(twins(["<nav>", "</nav><main>", "</main>"]));
    page.update({ "0": append("c"), "1": [["o", ["b", "a"]]] });
    expect(page.hits()).toBe(2);
    expect(keysOf(page.wrapper.lastElementChild!.children)).toEqual(["b", "a"]);
  });

  it("counts a list inside a row and one that shows in an else", () => {
    const page = open({
      s: ["", "", "<main>", "</main>"],
      "0": { s: ['<div data-key="', '">', "</div>"], d: [{ "0": "r", "1": range("a", "b") }], m: { idKey: "0" } },
      "1": { ...range(), else: { s: ["<nav>", "</nav>"], "0": range("a", "b") } },
      "2": range("a", "b"),
    });
    page.update({ "2": append("c") });
    expect(page.hits()).toBe(1);
  });

  it("leaves no old row behind when something before both lists goes", () => {
    const page = open({
      s: ["<main>", "", "<hr>", "</main>"],
      "0": { s: ["<section><p>s</p></section>"] },
      "1": range("a", "b"),
      "2": range("a", "b"),
    });
    const before = Array.from(page.wrapper.querySelectorAll("[data-key]"));
    page.update({ "0": { s: ["<i>x</i>"] } });
    expect(Array.from(page.wrapper.querySelectorAll("[data-key]"))).toEqual(before);
  });

  it("keeps a button that has its row's key in its row when another row goes", () => {
    const page = open({
      s: ["<i>", "</i><main>", "</main>"],
      "0": "1",
      "1": {
        ...range("a", "b", "c"),
        s: ['<div data-key="', '"><button data-key="', '">x</button></div>'],
      },
    });
    const button = page.wrapper.querySelectorAll("button")[1];
    const div = button.parentElement;
    // Two keyed elements per row, so this one is compared in full.
    page.update({ s: ["<i>", "</i><main>", "</main>"], "0": "2", "1": {
      ...range("b", "c"),
      s: ['<div data-key="', '"><button data-key="', '">x</button></div>'],
    } });
    expect(button.parentElement).toBe(div);
    expect(button.isConnected).toBe(true);
  });

  it("updates the others in place when one shows its else", () => {
    const page = open({
      s: ["<ul>", "</ul><ul>", "</ul><ol>", "</ol>"],
      "0": { ...range("d"), else: { s: ["<i>none</i>"] } },
      "1": range("b", "f"),
      "2": range("a", "d"),
    });
    page.update({ "0": [["r", "d"]], "2": append("f") });
    expect(page.hits()).toBe(1);
    const all = { "0": { ...range("d"), else: { s: ["<i>none</i>"] } }, "1": range("f"), "2": range("a", "d") };
    page.update(all);
    page.update({ ...all, "0": { ...range(), else: { s: ["<i>none</i>"] } } });
  });

  it.each([
    ["after the first", ["<ul>", "</ul>", ""], "0", "1"],
    ["before the first", ["", "<ul>", "</ul>"], "1", "0"],
  ])("keeps the rows of a list when a second one shows %s", (_name, s, list, second) => {
    const page = open({ s, [list]: range("a", "b"), [second]: "" });
    page.update({ [second]: { s: ["<ol>", "</ol>"], "0": range("a", "b") } });
    page.update({ [second]: "" });
    page.update({ [second]: { s: ["<ol>", "</ol>"], "0": range("b") } });
  });

  it("keeps what the user typed in its list when something comes before both", () => {
    const fields = { ...range("a", "b"), s: ['<li data-key="', '"><input name="qty"><i>', "</i></li>"] };
    const page = open({
      s: ["<main>", "<section><h2>1</h2>", "</section><section><h2>2</h2>", "</section></main>"],
      "0": "",
      "1": fields,
      "2": fields,
    });
    const input = page.wrapper.querySelectorAll("input")[3];
    input.value = "typed";
    input.focus();
    page.update({ "0": { s: ["<section>notice</section>"] } });
    expect(page.wrapper.querySelectorAll("input")[3]).toBe(input);
    expect(input.value).toBe("typed");
    expect(document.activeElement).toBe(input);
  });

  it("updates a row that holds an element with the row's key", () => {
    const button = { s: ['<button data-key="', '">x</button>'], "0": "a" };
    const page = open({
      s: ["<ul>", "</ul>"],
      "0": { ...range(), s: ['<li data-key="', '">', "", "</li>"], d: [{ "0": "a", "1": "", "2": button }] },
    });
    page.update({ "0": [["u", "a", { "1": { s: ["<b>n</b>"] } }]] });
    page.update({ "0": [["u", "a", { "2": "" }]] });
  });

  it("compares in full when an element that is in no list has the key", () => {
    const page = open(twins(['<p data-key="a">other</p><nav>', "</nav><main>", "</main>"]));
    page.update({ "1": append("c") });
    expect(page.hits()).toBe(0);
  });
});

describe("focus after an update", () => {
  const fields = (...keys: string[]) => ({
    ...range(...keys),
    s: ['<p data-key="', '"><input name="qty"><button>', "</button><em contenteditable>text</em></p>"],
  });
  // A keyed element that changes parents needs the full comparison, which can
  // move the rows.
  const moves = {
    first: { s: ['<section><b data-key="K">1</b></section>'] },
    then: { s: ['<b data-key="K">1</b>'] },
  };

  it.each(["input", "button"])("stays on the same %s when its row moves", (tag) => {
    const page = open({
      s: ["<main>", "", "</main>"],
      "0": moves.first,
      "1": fields("a", "b", "c"),
    });
    const el = row(page, "b").querySelector(tag) as HTMLElement;
    el.focus();
    page.update({ "0": moves.then, "1": [["r", "a"]] });
    page.update({ "0": moves.first, "1": [["o", ["c", "b"]]] });
    expect(el.isConnected).toBe(true);
    expect(document.activeElement).toBe(el);
  });

  it("stays in the row where it was when every row has a field with the same name", () => {
    const page = open({ s: ["<i>", "</i><main>", "</main>"], "0": "1", "1": fields("a", "b") });
    const input = row(page, "b").querySelector("input")!;
    input.value = "typed";
    input.focus();
    input.setSelectionRange(2, 3);
    page.update({ "0": "2" });
    page.update({ "1": append("c") });
    expect(document.activeElement).toBe(input);
    expect([input.selectionStart, input.selectionEnd]).toEqual([2, 3]);
  });

  it("goes back to the field that was used before a button", () => {
    const page = open({ s: ["<i>", "</i><main>", "</main>"], "0": "1", "1": fields("a", "b") });
    const input = row(page, "b").querySelector("input")!;
    input.focus();
    row(page, "a").querySelector("button")!.focus();
    page.update({ "0": "2" });
    expect(document.activeElement).toBe(input);
  });

  it("stays on a button when the field used before it is gone", () => {
    const page = open({
      s: ["<main>", "", "", "</main>"],
      "0": moves.first,
      "1": { s: ['<input name="gone">'] },
      "2": fields("a", "b", "c"),
    });
    page.wrapper.querySelector("input")!.focus();
    const button = row(page, "b").querySelector("button")!;
    button.focus();
    page.update({ "1": "" });
    button.focus();
    page.update({ "0": moves.then, "2": [["r", "a"]] });
    page.update({ "0": moves.first, "2": [["o", ["c", "b"]]] });
    expect(document.activeElement).toBe(button);
  });

  it("stays where a hook put it during the update", () => {
    const page = open({ s: ["<main>", "", "</main>"], "0": fields("a"), "1": "" });
    row(page, "a").querySelector("button")!.focus();
    page.update({ "1": { s: ['<button id="new" lvt-mounted="this.focus()">n</button>'] } });
    expect(document.activeElement!.id).toBe("new");
  });
});

describe("random updates", () => {
  // A generator with a fixed seed (mulberry32), so a failure repeats.
  function random(seed: number) {
    return (n: number) => {
      seed = (seed + 0x6d2b79f5) | 0;
      let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return Math.floor((((t ^ (t >>> 14)) >>> 0) / 4294967296) * n);
    };
  }
  const rows = [
    ['<p tabindex="-1" data-key="', '">', "</p>"],
    ['\n  <p tabindex="-1" data-key="', '">', "</p>\n"],
    ['<p tabindex="-1" data-key="', '">', "</p> "],
    ['<p tabindex="-1" data-key="', '">', "</p> ", ""], // ends with an empty slot
    ['<p tabindex="-1" data-key="', '">', "</p>\n", "\n"],
    ['\r\n<p tabindex="-1" data-key="', '">', "</p>&nbsp;\r\n"],
  ];
  const none = { s: ["<em>none</em>"] };
  const layouts: string[][] = [
    ["<ul>", "</ul><ul>", "</ul><i>", "</i>", ""],
    ["<main>", "", "<i>", "</i>", "</main>"],
    ["<h1>t</h1>", "<h2>u</h2>", "", "", ""],
    ["<main>\n x: ", "<hr>", " y </main><b>", "</b>", ""],
    // Slots 0 and 1 are the ranges; `order` puts the others before them.
    ["<main>", "", "", "", "</main>"],
    ["", "<section><p>n</p>", "", "</section>", "<div>f</div>"],
    ["<main> ", " <div>", " ", "</div> ", "\n</main>"],
  ];
  // What slots 2 and 3 show: nothing, text, or elements of changing number and
  // kind, some of the rows' kind and some with a key.
  const beside = [
    "",
    "x",
    "<i>x</i>",
    "<h3>x</h3><i>y</i>",
    "<p>x</p><p>y</p>\n<u>z</u>",
    '<p data-key="x1">x</p><p data-key="x2">y</p>',
    '<p data-key="x2">z</p><div data-key="x3"><p data-key="x1">x</p></div>',
    "<section><p>s</p></section>",
  ];
  const orders = [
    ["0", "1", "2", "3"],
    ["2", "0", "1", "3"],
    ["2", "0", "3", "1"],
  ];

  it.each(Array.from({ length: 400 }, (_, i) => i))("seed %i", (seed) => {
    const pick = random(seed + 1);
    let next = 0;
    // Keys as the server writes them, with and without a special character.
    const special = pick(3) === 0;
    const fresh = () => `k${special && pick(2) ? "&amp;" : ""}${next++}`;
    // In some pages both lists have the same keys, so far as they stay the same.
    const twins = pick(4) === 0;
    const keys = [[fresh(), fresh()], [fresh()]];
    if (twins) keys[1] = [...keys[0]];
    const list = (r: number) => ({
      d: keys[r].map(item),
      s: rows[pick(rows.length)],
      m: { idKey: "0" },
      ...(pick(2) && { else: none }),
    });
    const order = orders[pick(orders.length)];
    // Each slot has its own keys: a key is on the page once.
    const other = (name: string) => ({
      s: [beside[pick(beside.length)].replace(/"x/g, `"x${name}`)],
    });
    const parts: any = {
      "0": list(0),
      "1": list(1),
      "2": other("2"),
      "3": other("3"),
    };
    const slot = (name: string) => String(order.indexOf(name));
    const first: any = { s: layouts[seed % layouts.length] };
    for (const name of order) first[slot(name)] = parts[name];
    const page = open(first);
    let hits = 0;
    for (let step = 1; step <= 25; step++) {
      const u: any = {};
      // Keys the other range lost in this update: a row can move over.
      const lost: string[][] = [[], []];
      for (const r of pick(2) ? [0, 1] : [1, 0]) {
        const now = keys[r];
        if (pick(3) === 0) continue;
        const ops: any[] = [];
        if (now.length === 0) {
          now.push(fresh());
          ops.push(["a", now.map(item), parts[r].s, { idKey: "0" }]);
        } else if (pick(8) === 0) {
          for (const k of now.splice(0)) ops.push(["r", k]);
        }
        for (let i = ops.length ? -1 : pick(3); i >= 0; i--) {
          const at = pick(now.length);
          const k = now[at];
          const n = () => lost[1 - r].pop() ?? fresh();
          switch (pick(6)) {
            case 0:
              if (now.length === 1) break;
              ops.push(["r", k]);
              if (!twins) lost[r].push(k);
              now.splice(at, 1);
              break;
            case 1:
              ops.push(["u", k, { "1": `v${step}` }]);
              break;
            case 2:
              now.splice(at + 1, 0, n());
              ops.push(["i", k, item(now[at + 1])]);
              break;
            case 3:
              now.push(n());
              ops.push(["a", [item(now[now.length - 1])]]);
              break;
            case 4:
              now.unshift(n());
              ops.push(["p", [item(now[0])]]);
              break;
            default:
              now.push(...now.splice(0, at));
              ops.push(["o", [...now]]);
          }
        }
        if (ops.length) u[slot(String(r))] = ops;
      }
      for (const name of ["2", "3"]) {
        if (pick(3) === 0) u[slot(name)] = other(name);
      }
      // Now and then the server sends everything, which is compared in full.
      if (pick(12) === 0) {
        for (const r of [0, 1]) {
          const { d: _rows, ...rest } = parts[r];
          u[slot(String(r))] = { ...rest, d: keys[r].map(item) };
        }
      }
      const focusable = page.wrapper.querySelectorAll<HTMLElement>("[tabindex]");
      const focused = focusable[pick(focusable.length)];
      focused?.focus();
      if (Object.keys(u).length) page.update(u);
      if (focused?.isConnected) expect(document.activeElement).toBe(focused);
      hits = page.hits();
    }
    expect(hits).toBeGreaterThan(0);
  });
});
