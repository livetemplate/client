/**
 * A changed input never keeps its file, and an input whose row changes does not. The
 * tests with "until M5f" empty more than a user wants, and M5f changes them.
 */

import { parentOf } from "../dom/form-methods";
import { LiveTemplateClient } from "../livetemplate-client";
import { UploadHandler } from "../upload/upload-handler";
import { choose, chosen } from "./helpers/choose-file";

let client: LiveTemplateClient;
let wrapper: HTMLElement;

beforeEach(() => {
  jest.spyOn(UploadHandler.prototype, "startUpload").mockResolvedValue(); // it has no connection
  wrapper = document.createElement("div");
  wrapper.setAttribute("data-lvt-id", "records");
  document.body.replaceChildren(wrapper);
  client = new LiveTemplateClient();
});
afterEach(() => jest.restoreAllMocks());

const update = (tree: unknown) => {
  const result = client.updateDOM(wrapper, tree as any) as any;
  if (result?.ok === false) throw new Error(`the update failed: ${JSON.stringify(result.failed)}`);
};
const inputs = () => Array.from(wrapper.querySelectorAll<HTMLInputElement>("[type=file]"));
const files = () => inputs().map(chosen);

/** A list with the statics of a row. Slot 0 is the key. */
const list = (statics: string[], ...rows: unknown[][]) => ({
  d: rows.map((slots) => ({ ...slots })),
  s: statics,
  m: { idKey: "0" },
});

describe.each([
  ["with a name", `name="photo"`],
  ["with lvt-upload and no name", `lvt-upload="photo"`],
])("a file input %s", (_, attrs) => {
  const field = [`<li data-key="`, `"><input type="file" ${attrs} class="`, `"></li>`];

  describe("is empty after an update to a different record", () => {
    afterEach(() => {
      expect(inputs()[0].className).toBe("bad");
      expect(files().join("")).toBe("");
    });
    const first = (tree: unknown) => {
      update(tree);
      choose(inputs()[0], "one.txt");
    };

    it("that comes from the form before", () => {
      const id = `<form><input type="hidden" name="id" value="`;
      first({ s: [id, `"><ul>`, `</ul></form>${id}`, `"><ul>`, `</ul></form>`], 0: "1", 1: list(field, ["photo", ""]), 2: "2", 3: list(field, ["photo", ""]) });
      update({ 0: "0", 1: [["u", "photo", { 1: "bad" }]], 2: "1" });
    });

    it.each([
      ["a hidden field in a keyed element", [`<form><div data-key="x"><input type="hidden" name="id" value="`, `"></div><input type="file" ${attrs} class="`, `"></form>`]],
      ["the formaction of a button", [`<form><button formaction="/photos/`, `">Save</button><input type="file" ${attrs} class="`, `"></form>`]],
      ["the value of an image button", [`<form><input type="image" value="`, `"><input type="file" ${attrs} class="`, `"></form>`]],
      ["a hidden field of a form in a table", [`<table><tbody><tr><form><td><input type="hidden" name="id" value="`, `"><input type="file" ${attrs} class="`, `"></td></form></tr></tbody></table>`]],
      ["the key of the outer row", [`<div data-key="`, `"><form><div data-key="photo"><input type="file" ${attrs} class="`, `"></div></form></div>`]],
      ["a hidden field beside an input without a form", [`<input type="hidden" name="id" value="`, `"><input type="file" ${attrs} class="`, `">`]],
    ])("that shows in %s", (_, statics) => {
      first({ s: statics, 0: "1", 1: "" });
      update({ 0: "2", 1: "bad" });
    });

    it("that shows in the key of a row with a changed list in it", () => {
      first({ s: [`<div data-key="`, `"><form><ul>`, `</ul></form></div>`], 0: "ann", 1: list(field, ["photo", ""]) });
      update({ 0: "bob", 1: [["u", "photo", { 1: "bad" }]] });
    });

    it("that shows in the row around a new list", () => {
      const row = (key: string, tag: string, look: string) =>
        list([`<div data-key="`, `"><${tag}>x</${tag}><ul>`, `</ul></div>`], [key, list(field, ["photo", look])]);
      first({ s: [`<main>`, `</main>`], 0: row("ann", "b", "") });
      update({ 0: row("bob", "i", "bad") });
    });
  });

  describe("is empty when the row around it changes, also if the input does not", () => {
    const photo = `<form><div data-key="photo"><input type="file" ${attrs}></div></form>`;

    it.each([
      ["by its key", `<div data-key="ann">${photo}</div>`, `<div data-key="bob">${photo}</div>`],
      ["because its field moves", `<div data-key="ann">${photo}</div><div data-key="bob"></div>`, `<div data-key="ann"></div><div data-key="bob">${photo}</div>`],
      ["because it goes out of the row", `<div data-key="ann">${photo}</div>`, `<div>${photo}</div>`],
    ])("%s", (_, one, two) => {
      update({ s: [`<main>`, `</main>`], 0: one });
      choose(inputs()[0], "ann.txt");
      update({ 0: two });
      expect(files()).toEqual([""]);
    });

    it("and the user chose the file before the script of the client ran", () => {
      wrapper.innerHTML = `<main><div data-key="ann">${photo}</div></main>`;
      choose(inputs()[0], "ann.txt");
      update({ s: [`<main>`, `</main>`], 0: `<div data-key="bob">${photo}</div>` });
      expect(files()).toEqual([""]);
    });
  });

  it("does not empty the hidden field that takes its place in a different row", () => {
    const page = (row: string, fields: string) => `<div data-key="${row}"><div data-key="photo">${fields}</div></div>`;
    update({ s: [`<main>`, `</main>`], 0: page("ann", `<input type="file" ${attrs}>`) });
    choose(inputs()[0], "ann.txt");
    update({ 0: page("bob", `<input type="hidden" value="7">`) });
    expect(wrapper.querySelector<HTMLInputElement>("[type=hidden]")!.value).toBe("7");
  });

  it("is empty after its form, which is the root, gets a different record", () => {
    wrapper.removeAttribute("data-lvt-id");
    wrapper.innerHTML = `<form id="f"></form>`;
    const form = wrapper.firstElementChild!;
    client.updateDOM(form, { s: [`<input type="hidden" name="id" value="`, `"><input type="file" form="f" ${attrs} class="`, `">`], 0: "1", 1: "" });
    choose(inputs()[0], "one.txt");
    client.updateDOM(form, { 0: "2", 1: "bad" });
    expect([inputs()[0].className, chosen(inputs()[0])]).toEqual(["bad", ""]);
  });

  describe("is empty when its class changes, until M5f,", () => {
    it("in a row without a form", () => {
      update({ s: [`<ul>`, `</ul>`], 0: list(field, ["r1", ""], ["r2", ""]) });
      choose(inputs()[0], "one.txt");
      update({ 0: [["u", "r1", { 1: "bad" }]] });
      expect([inputs()[0].className, ...files()]).toEqual(["bad", "", ""]);
    });

    it("in a list in a row", () => {
      update({ s: [`<form id="f">`, `</form>`], 0: list([`<div data-key="`, `"><ul>`, `</ul></div>`], ["ann", list(field, ["photo", ""])]) });
      choose(inputs()[0], "one.txt");
      update({ 0: [["u", "ann", { 1: [["u", "photo", { 1: "bad" }]] }]] });
      expect([inputs()[0].className, ...files()]).toEqual(["bad", ""]);
    });

    it("in a row with an id as its key", () => {
      update({ s: [`<form id="f"><ul>`, `</ul></form>`], 0: list([`<li id="`, `"><input type="file" ${attrs} class="`, `"></li>`], ["r1", ""]) });
      choose(inputs()[0], "one.txt");
      update({ 0: [["u", "r1", { 1: "bad" }]] });
      expect([inputs()[0].className, ...files()]).toEqual(["bad", ""]);
    });

    it("and the rows get a new order, where the other rows keep their files", () => {
      update({ s: [`<form id="f"><ul>`, `</ul></form>`], 0: list(field, ["r1", ""], ["r2", ""], ["r3", ""]) });
      inputs().forEach((input, i) => choose(input, `r${i + 1}.txt`));
      update({ 0: [["o", ["r3", "r1", "r2"]], ["u", "r1", { 1: "bad" }]] });
      expect(files()).toEqual(["r3.txt", "", "r2.txt"]);
    });

    it("and a row with a button of its form changes", () => {
      const row = [`<li data-key="`, `">`, `<button form="f" name="del" value="1"></button></li>`];
      update({ s: [`<form id="f"><input type="file" ${attrs} class="`, `"></form><ul>`, `</ul>`], 0: "", 1: list(row, ["r1", "x"]) });
      choose(inputs()[0], "one.txt");
      update({ 0: "bad", 1: [["u", "r1", { 1: "y" }]] });
      expect([inputs()[0].className, ...files()]).toEqual(["bad", ""]);
    });

    it.each([`<div class="t" data-key="k"></div>`, `<div data-key="k"><div class="t"></div></div>`])("in a target of updateDOM: %s", (page) => {
      wrapper.removeAttribute("data-lvt-id");
      wrapper.innerHTML = page;
      const target = wrapper.querySelector(".t")!;
      client.updateDOM(target, { s: [`<input type="file" ${attrs} class="`, `">`], 0: "" });
      choose(inputs()[0], "one.txt");
      client.updateDOM(target, { 0: "bad" });
      expect([inputs()[0].className, ...files()]).toEqual(["bad", ""]);
    });
  });
});

describe("an input with lvt-upload and no name", () => {
  const upload = `<input type="file" lvt-upload="doc">`;
  const error = { s: [`<p>no</p>`] };

  it.each([
    ["in a row without a form", [`<li data-key="`, `">`, `${upload}</li>`]],
    ["in one of two forms of a row", [`<li data-key="`, `"><form id="a">`, `${upload}</form><form id="b">${upload}</form></li>`]],
    ["in a row in a form in a row", [`<li data-key="`, `"><form id="f"><ul><li data-key="doc">`, `${upload}</li></ul></form></li>`]],
  ])("is empty when an error text comes %s, until M5f", (_, row) => {
    update({ s: [`<ul>`, `</ul>`], 0: list(row, ["r1", ""]) });
    choose(inputs()[0], "one.txt");
    update({ 0: [["u", "r1", { 1: error }]] });
    expect(wrapper.querySelectorAll("p").length).toBe(1);
    expect(files().join("")).toBe("");
  });

  it("is empty when an error comes in one of two forms whose rows have the same key, until M5f", () => {
    const form = (id: string, text: string) => `<form id="${id}"><div data-key="doc">${text}${upload}</div></form>`;
    update({ s: [`<main>`, `</main>`], 0: form("a", "") + form("b", "") });
    choose(inputs()[0], "one.txt");
    update({ 0: form("a", "<p>no</p>") + form("b", "") });
    expect(files()).toEqual(["", ""]);
  });

  it("is empty when the row gets an image and a different record", () => {
    const row = [`<li data-key="`, `"><form><input type="hidden" name="id" value="`, `">`, `${upload}</form></li>`];
    update({ s: [`<ul>`, `</ul>`], 0: list(row, ["r1", "1", ""]) });
    choose(inputs()[0], "one.txt");
    update({ 0: [["u", "r1", { 1: "2", 2: { s: ["<img>"] } }]] });
    expect(files()).toEqual([""]);
  });

  it("does not go to the form of a different section, also when nothing names the record", () => {
    update({ s: [`<main>`, `</main>`], 0: `<section><h2>Ann</h2><form>${upload}</form></section>` });
    choose(inputs()[0], "ann.txt");
    update({ 0: `<div><h2>Bob</h2><p>x</p><form>${upload}</form></div>` });
    expect(files()).toEqual([""]);
  });
});

describe("an update of the uploads only", () => {
  const receive = (message: object) => (client as any).act({ kind: "page", rule: { rule: "o5" }, update: message }, { overSocket: true });
  const field = (attrs: string) => [`<form>`, `<input type="file" ${attrs} aria-invalid="`, `"><button>Save</button></form>`];
  const error = { s: ["<p>no</p>"] };

  beforeEach(() => ((client as any).wrapperElement = wrapper));

  it.each([`name="doc"`, `lvt-upload="doc"`, `name="doc" lvt-upload="doc" multiple`])("keeps the files of an input with %s", (attrs) => {
    receive({ tree: { s: field(attrs), 0: "", 1: "false" } });
    const input = inputs()[0];
    choose(input, "one.txt");
    for (const change of [{ 0: error, 1: "true" }, { 0: "", 1: "false" }]) {
      receive({ tree: change, uploads: true });
      expect([inputs()[0].getAttribute("aria-invalid"), ...files()]).toEqual([change[1], "one.txt"]);
      expect(inputs()[0]).toBe(input);
    }
    receive({ tree: { 1: "true" } });
    expect(files()).toEqual([""]);
  });

  it("keeps each file in its form and row", () => {
    const row = [`<li data-key="`, `">`, `<form><input type="file" lvt-upload="doc"></form><form><input type="file" lvt-upload="doc"></form></li>`];
    receive({ tree: { s: ["<ul>", "</ul>"], 0: list(row, ["a", ""], ["b", ""]) } });
    choose(inputs()[1], "one.txt");
    choose(inputs()[2], "two.txt");
    receive({ tree: { 0: [["u", "a", { 1: error }], ["u", "b", { 1: error }]] }, uploads: true });
    expect([wrapper.querySelectorAll("p").length, ...files()]).toEqual([2, "", "one.txt", "two.txt", ""]);
  });

  it("puts no file into an input for a different field", () => {
    receive({ tree: { s: ["<div>", "</div>"], 0: `<input type="file" name="a">` } });
    choose(inputs()[0], "one.txt");
    receive({ tree: { 0: `<p>x</p><input type="file" name="b">` }, uploads: true });
    expect(files()).toEqual([""]);
  });
});

describe("random pages", () => {
  interface El {
    tag: string;
    attrs: Record<string, string>;
    children: El[];
  }
  let seed = 0;
  const random = () => {
    seed = (seed * 1103515245 + 12345) & 0x7fffffff;
    return (seed >>> 8) / 0x800000;
  };
  const int = (n: number) => Math.floor(random() * n);
  const pick = <T>(from: T[]): T => from[int(from.length)];
  const el = (tag: string, attrs: Record<string, string> = {}, children: El[] = []): El => ({ tag, attrs, children });

  function make(depth: number, inForm: boolean): El {
    const form: Record<string, string> = random() < 0.4 ? { form: pick(["f", "g"]) } : {};
    const kind = int(13);
    if (kind < 4) {
      const name: Record<string, string> = random() < 0.6 ? { name: pick(["photo", "doc"]) } : { "lvt-upload": "doc" };
      const look: Record<string, string> = random() < 0.4 ? { class: pick(["bad", "ok"]) } : {};
      return el("input", { type: "file", ...name, ...form, ...look });
    }
    if (kind === 4) return el("input", { type: "hidden", name: "id", value: pick(["1", "2", "3"]), ...form });
    if (kind === 5) return el("button", { name: "save", value: pick(["1", "2"]), ...form });
    if (kind === 6) return el("p");
    if (kind === 7) return el("input", { name: pick(["title", "attributes", "id", "children"]) });
    if (depth > 3) return el("i");
    if (kind < 10 && !inForm) return el("form", { ...(random() < 0.5 && { id: pick(["f", "g"]) }), ...(random() < 0.2 && { action: pick(["/1", "/2"]) }) }, makeAll(depth + 1, true));
    return el(pick(["div", "div", "ul", "section"]), random() < 0.6 ? { "data-key": pick(["a", "b", "c", "d"]) } : {}, makeAll(depth + 1, inForm));
  }
  const makeAll = (depth: number, inForm: boolean): El[] => Array.from({ length: 1 + int(4) }, () => make(depth, inForm));
  const all = (els: El[]): El[] => els.flatMap((e) => [e, ...all(e.children)]);
  const lists = (els: El[], inForm = false): [El[], boolean][] => [
    [els, inForm],
    ...els.filter((e) => e.tag !== "input").flatMap((e) => lists(e.children, inForm || e.tag === "form")),
  ];

  function change(page: El[]): El[] {
    const next: El[] = JSON.parse(JSON.stringify(page));
    for (let n = 1 + int(3); n > 0; n--) {
      const [els, inForm] = pick(lists(next));
      const at = int(els.length || 1);
      const inputs = all(next).filter((e) => e.attrs.type === "file");
      const records = all(next).filter((e) => e.attrs.value || e.tag === "form");
      const kind = int(6);
      if (kind === 0) els.splice(at, 1);
      if (kind === 1) els.splice(at, 0, make(2, inForm));
      if (kind === 2) els.reverse();
      if ((kind === 3 || kind === 4) && inputs.length > 0) pick(inputs).attrs.class = pick(["bad", "ok", "new"]);
      if (kind === 5 && records.length > 0) {
        const { attrs } = pick(records);
        if (attrs.value) attrs.value = pick(["1", "2", "3"]);
        else attrs.action = pick(["/1", "/2"]);
      }
    }
    return next;
  }

  const html = (e: El): string =>
    `<${e.tag}${Object.entries(e.attrs).map(([name, value]) => ` ${name}="${value}"`).join("")}>` +
    (e.tag === "input" ? "" : `${e.children.map(html).join("")}</${e.tag}>`);

  /** The keys of all rows around an input. */
  function rowsOf(input: Element): string {
    const keys: string[] = [];
    for (let n = parentOf(input); n instanceof Element; n = parentOf(n)) keys.push(n.getAttribute("data-key") ?? "");
    return keys.filter(Boolean).join();
  }

  it("never keep a file in a changed input or in a different row", () => {
    for (const method of ["warn", "error"] as const) jest.spyOn(console, method).mockImplementation(() => {});
    let kept = 0;
    for (let page = 1; page <= 400; page++) {
      seed = page * 104729;
      const before = makeAll(0, false);
      const [one, two] = [before, change(before)].map((els) => els.map(html).join(""));
      client = new LiveTemplateClient();
      wrapper.replaceChildren();
      update({ s: [`<main>`, `</main>`], 0: one });
      const was = inputs().map((input) => ({ rows: rowsOf(input), look: input.outerHTML }));
      inputs().forEach((input, i) => choose(input, `${i}`));
      update({ 0: two });
      for (const input of inputs().filter((input) => chosen(input))) {
        const { rows, look } = was[Number(chosen(input))];
        if (look !== input.outerHTML || rowsOf(input) !== rows) {
          throw new Error(`page ${page}: ${look} has its file as ${input.outerHTML}\nbefore: ${one}\nafter:  ${two}`);
        }
        kept++;
      }
    }
    expect(kept).toBeGreaterThan(400);
  });
});
