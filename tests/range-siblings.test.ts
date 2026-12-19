import { LiveTemplateClient } from "../livetemplate-client";
import { TreeRenderer } from "../state/tree-renderer";
import { createLogger } from "../utils/logger";

// A keyed range is updated in place when its container holds nothing else.
// Beside other content, or directly in the wrapper, the page must look the same
// as a full render of the state.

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
  inPlace?: boolean;
}

const cases: Record<string, Case> = {
  "alone in its container": {
    first: { s: ["<ul>", "</ul>"], "0": range("a") },
    updates: [{ "0": append("b") }, { "0": prepend("c") }, { "0": [["o", ["b", "a", "c"]]] }],
    inPlace: true,
  },
  "in a container whose attribute changes too": {
    first: { s: ['<ul class="', '">', "</ul>"], "0": "x", "1": range("a") },
    updates: [{ "0": "y", "1": append("b") }],
    inPlace: true,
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
  "beside a second range": {
    first: { s: ["<main>", "", "</main>"], "0": range("a"), "1": range("x") },
    updates: [{ "0": append("b") }, { "1": prepend("y") }, { "0": [["r", "a"]], "1": append("z") }],
  },
};

describe("a keyed range beside other content", () => {
  beforeEach(() => {
    jest.spyOn(console, "debug").mockImplementation(() => {});
    document.body.innerHTML = `<div data-lvt-id="w"></div>`;
    (window as any).__lvtTargetedHits = 0;
  });
  afterEach(() => {
    jest.restoreAllMocks();
    delete (window as any).__lvtTargetedHits;
  });

  it.each(Object.entries(cases))("%s", (_name, { first, updates, inPlace }) => {
    const wrapper = document.body.firstElementChild as HTMLElement;
    const client = new LiveTemplateClient();
    const state = new TreeRenderer(createLogger({ level: "error" }));
    const want = document.createElement("div");
    for (const update of [first, ...updates]) {
      client.updateDOM(wrapper, clone(update));
      state.applyUpdate(clone(update));
      want.innerHTML = state.renderState();
      expect(wrapper.innerHTML).toBe(want.innerHTML);
    }
    expect((window as any).__lvtTargetedHits).toBe(inPlace ? updates.length : 0);
  });
});
