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

const html = (el: Element) => el.innerHTML.replace(/>\s+</g, "><").trim();

function open(first: any): Page {
  document.body.innerHTML = `<div data-lvt-id="w"></div>`;
  (window as any).__lvtTargetedHits = 0;
  const wrapper = document.body.firstElementChild as HTMLElement;
  const client = new LiveTemplateClient();
  const state = new TreeRenderer(createLogger({ level: "silent" }));
  const want = document.createElement("div");
  const update = (u: any) => {
    client.updateDOM(wrapper, clone(u));
    state.applyUpdate(clone(u));
    want.innerHTML = state.renderState();
    expect(html(wrapper)).toBe(html(want));
  };
  update(first);
  return { wrapper, update, hits: () => (window as any).__lvtTargetedHits };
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
  delete (window as any).__lvtTargetedHits;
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

  it("renders the page in full when two ranges show the same rows", () => {
    const page = open({
      s: ["<nav>", "</nav><main>", "</main>"],
      "0": range("a", "b"),
      "1": range("a", "b"),
    });
    page.update({ "1": append("c") });
    expect(page.hits()).toBe(0);
    page.update({ "1": append("d") }); // the rows differ now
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

describe("random updates", () => {
  // A small generator with a fixed seed, so a failure repeats.
  function random(seed: number) {
    return (n: number) => {
      seed = (seed * 1103515245 + 12345) % 2147483648;
      return Math.floor((seed / 2147483648) * n);
    };
  }
  const layouts: string[][] = [
    ["<ul>", "</ul><ul>", "</ul><i>", "</i>"],
    ["<main>", "", "<i>", "</i></main>"],
    ["<h1>t</h1>", "<h2>u</h2>", "", ""],
    ["<main>\n x: ", "<hr>", " y </main><b>", "</b>"],
  ];

  it.each(Array.from({ length: 200 }, (_, i) => i))("seed %i", (seed) => {
    const pick = random(seed + 1);
    let next = 0;
    const fresh = () => `k${next++}`;
    const keys = [[fresh(), fresh()], [fresh()]];
    const page = open({
      s: layouts[seed % layouts.length],
      "0": range(...keys[0]),
      "1": range(...keys[1]),
      "2": "0",
    });
    let hits = 0;
    for (let step = 1; step <= 25; step++) {
      const u: any = {};
      // Keys the other range lost in this update: a row can move over.
      const lost: string[][] = [[], []];
      for (const r of pick(2) ? [0, 1] : [1, 0]) {
        const now = keys[r];
        if (now.length === 0 || pick(3) === 0) continue;
        const ops: any[] = [];
        for (let i = pick(3); i >= 0 && now.length > 0; i--) {
          const at = pick(now.length);
          const k = now[at];
          const n = () => lost[1 - r].pop() ?? fresh();
          switch (pick(6)) {
            case 0:
              if (now.length === 1) break; // an empty range gets no more ops here
              ops.push(["r", k]);
              lost[r].push(k);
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
        if (ops.length) u[r] = ops;
      }
      if (pick(2)) u["2"] = String(step);
      if (Object.keys(u).length) page.update(u);
      hits = page.hits();
    }
    expect(hits).toBeGreaterThan(0);
  });
});
