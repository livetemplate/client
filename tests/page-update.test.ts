/**
 * updateDOM with Render and Patch: an update in the middle of another one, an update
 * that failed, and what each kind of field keeps.
 */
import { LiveTemplateClient } from "../livetemplate-client";
import { recordClass, recordedIn } from "../dom/client-owned-state";
import { PageHooks } from "../state/page-hooks";
import * as rendering from "../state/render";
import * as parsing from "../utils/parse-page";
import { choose, chosen } from "./helpers/choose-file";
import { trapForms } from "./helpers/trap-forms";

let client: any;
let wrapper: HTMLElement;

beforeEach(() => {
  document.body.innerHTML = `<div data-lvt-id="w"></div>`;
  wrapper = document.body.firstElementChild as HTMLElement;
  client = new LiveTemplateClient({ logLevel: "silent" } as any);
  client.wrapperElement = wrapper;
  client.focusManager.attach(wrapper);
});
afterEach(() => {
  client.disconnect();
  jest.restoreAllMocks();
});

const find = <T extends HTMLElement>(selector: string) => wrapper.querySelector<T>(selector)!;
const ruleOf = ({ z }: any): string => z.map(({ rule }: any) => rule).join(" ");
const html = (text: string) => ({ s: [text] });

describe("an update that comes while another one changes the page", () => {
  /** Runs one time, when the field loses the focus because Patch removes it. */
  const atRemoval = (work: () => void): void => {
    const { removeChild } = Node.prototype;
    let done = false;
    jest.spyOn(Node.prototype, "removeChild").mockImplementation(function (this: Node, n: any) {
      if (!done && n.nodeName === "INPUT") {
        done = true;
        work();
      }
      return removeChild.call(this, n);
    } as any);
  };
  const first = { s: ["<main>", "<p>", "</p></main>"], 0: html("<input>"), 1: "a" };

  it("waits until that one is over", () => {
    client.updateDOM(wrapper, first);
    let during: any;
    atRemoval(() => (during = client.updateDOM(wrapper, { 1: "c" })));
    expect(client.updateDOM(wrapper, { 0: "", 1: "b" }).ok).toBe(true);
    expect(during).toEqual({ ok: true, y: [], z: [] });
    expect(wrapper.innerHTML).toBe("<main><p>c</p></main>");
    expect(client.getTreeState()[1]).toBe("c");
  });

  it("comes after the events of that one, and keeps its own reply", () => {
    const message = (tree: any, action: string) =>
      client.receive(JSON.stringify({ tree, meta: { success: true, errors: {}, action } }));
    message(first, "open");
    const seen: string[] = [];
    wrapper.addEventListener("lvt:updated", (e: any) => seen.push(`${e.detail.action} ${find("p").textContent}`));
    atRemoval(() => {
      message({ 1: "c" }, "second");
      message({ 1: "d" }, "third");
    });
    message({ 0: "", 1: "b" }, "first");
    expect(seen).toEqual(["first b", "second c", "third d"]);
  });

  it("goes through an updateDOM that the page put in the client", () => {
    const { updateDOM } = client;
    const results: string[] = [];
    client.updateDOM = function (...args: any[]) {
      const rules = updateDOM.apply(this, args);
      results.push(`${ruleOf(rules)} ${find("p").textContent}`);
      return rules;
    };
    const message = (tree: any) => client.receive(JSON.stringify({ tree }));
    message(first);
    atRemoval(() => {
      message({ 1: "c" });
      message({ 1: "d" });
    });
    message({ 0: "", 1: "b" });
    expect(results).toEqual(["z3 a", "z7 b", "z7 c", "z7 d"]);
  });

  it("comes before an update that an event of that one starts later", () => {
    client.updateDOM(wrapper, first);
    atRemoval(() => client.updateDOM(wrapper, { 1: "from the change" }));
    const fromEvent = () => client.updateDOM(wrapper, { 1: "from the event" });
    jest.spyOn(client, "afterChange").mockImplementationOnce(fromEvent);
    client.updateDOM(wrapper, { 0: "", 1: "b" });
    expect(find("p").textContent).toBe("from the event");
  });

  it("runs also when one that waits before it throws, and the error goes to the caller", () => {
    client.updateDOM(wrapper, first);
    atRemoval(() => {
      client.updateDOM(wrapper, { 1: "c" });
      client.updateDOM(wrapper, { 1: "d" });
    });
    const { afterChange } = client;
    jest.spyOn(client, "afterChange").mockImplementation((...args) => {
      afterChange.apply(client, args);
      if (find("p").textContent === "c") throw new Error("boom");
    });
    expect(() => client.updateDOM(wrapper, { 0: "", 1: "b" })).toThrow("boom");
    expect(find("p").textContent).toBe("d");
  });

  it("does not block the browser when each update starts another one", () => {
    jest.useFakeTimers();
    try {
      let n = 0;
      const { change } = client.turns;
      jest.spyOn(client.turns, "change").mockImplementation((work: any) =>
        change.call(client.turns, () => {
          if (n < 1000) client.updateDOM(wrapper, { 1: `${++n}` });
          return work();
        })
      );
      client.updateDOM(wrapper, first);
      expect(n).toBeLessThan(1000);
      jest.runAllTimers();
      expect(find("p").textContent).toBe("1000");
    } finally {
      jest.useRealTimers();
    }
  });

  it("runs also when that one fails", () => {
    client.updateDOM(wrapper, first);
    atRemoval(() => {
      client.updateDOM(wrapper, { ...first, 0: "", 1: "c" });
      throw new Error("boom");
    });
    const rules = client.updateDOM(wrapper, { 0: "", 1: "b" });
    expect(rules).toMatchObject({ ok: true, z: [{ rule: "z7", because: "Error: boom" }, { rule: "z8" }] });
    expect(wrapper.innerHTML).toBe("<main><p>c</p></main>");
  });
});

describe("after an error in Patch", () => {
  const list = (...rows: string[]) => ({ s: [`<li data-key="`, `">`, "</li>"], d: rows.map((k) => ({ 0: k, 1: k })), m: { idKey: "0" } });

  it("the client keeps the old tree, and the next update compares the full page", () => {
    client.updateDOM(wrapper, { s: ["<ul>", "</ul><p>", "</p>"], 0: list("a", "b"), 1: "1" });
    find("p").title = "of a script";
    const before = jest.spyOn(PageHooks.prototype, "before").mockImplementation(() => {
      throw new Error("boom");
    });
    const failed = client.updateDOM(wrapper, { 0: { ...list("c", "b"), s: list().s }, 1: "2" });
    before.mockRestore();
    expect(failed).toMatchObject({ ok: false, failed: { stage: "patch" } });
    expect(client.getTreeState()[1]).toBe("1");
    // No value changed, but the page does not show the tree.
    expect(ruleOf(client.updateDOM(wrapper, {}))).toBe("z7");
    expect(wrapper.textContent).toBe("ab1");
    expect(ruleOf(client.updateDOM(wrapper, {}))).toBe("z1");
  });

  it("the next change of a row finds the page as it was", () => {
    client.updateDOM(wrapper, { s: ["<ul>", "</ul>"], 0: list("a", "b") });
    jest.spyOn(client.treeRenderer, "keep").mockImplementationOnce(() => {
      throw new Error("boom");
    });
    expect(client.updateDOM(wrapper, { 0: [["r", "a"]] }).ok).toBe(false);
    expect(client.updateDOM(wrapper, { 0: [["r", "b"]] }).ok).toBe(true);
    expect(wrapper.textContent).toBe("a");
  });
});

it("an element that kept its content gets it when the reason ends, also if no value changed", () => {
  client.updateDOM(wrapper, { s: [`<div lvt-guard>`, "</div>"], 0: "a" });
  const keep = (e: Event) => e.preventDefault();
  wrapper.addEventListener("lvt:before-update", keep);
  client.updateDOM(wrapper, { 0: "b" });
  expect(wrapper.textContent).toBe("a");
  wrapper.removeEventListener("lvt:before-update", keep);
  client.updateDOM(wrapper, {});
  expect(wrapper.textContent).toBe("b");
});

it("compares the page again with all of the HTML when the browser dropped a mark", () => {
  client.updateDOM(wrapper, { s: ["<main>", "<input></main>"], 0: "" });
  const input = find<HTMLInputElement>("input");
  input.value = "typed";
  const { render } = rendering;
  jest.spyOn(rendering, "render").mockImplementationOnce((...args) => {
    const rendered = render(...args);
    return { ...rendered, html: rendered.html.replace(/<!--.*?-->/, "") };
  });
  expect(ruleOf(client.updateDOM(wrapper, { 0: html("<b>new</b>") }))).toBe("z7 z8");
  expect(wrapper.innerHTML).toBe("<main><b>new</b><input></main>");
  expect(find("input")).toBe(input);
});

it("a change waits for the field with suggestions, and Render then starts from what the page shows", () => {
  const fields = `<input list="l"><datalist id="l"></datalist>`;
  client.updateDOM(wrapper, { s: [fields, "", "<input class=q>"], 0: "", 1: html("<i>1</i>") });
  const [first, q] = Array.from(wrapper.querySelectorAll("input"));
  Object.defineProperty(first, "list", { value: find("datalist") }); // jsdom has no list
  first.focus();
  expect(ruleOf(client.updateDOM(wrapper, { 0: html("<b>new</b>") }))).toBe("z2");
  first.blur();
  const render = jest.spyOn(rendering, "render");
  client.updateDOM(wrapper, { 1: html("<u>2</u>") });
  expect(render.mock.calls[0][1]).toMatchObject({ 0: "", 1: html("<i>1</i>") });
  expect(wrapper.innerHTML).toContain("<b>new</b><u>2</u>");
  expect(Array.from(wrapper.querySelectorAll("input"))).toEqual([first, q]);
});

it("tells a listener of a guard all rows of the server", () => {
  const rows = ["a", "b", "c"].map((k) => ({ 0: k, 1: k }));
  const list = { s: [`<li data-key="`, `">`, "</li>"], d: rows, m: { idKey: "0" } };
  client.updateDOM(wrapper, { s: ["<p>", "</p><ul lvt-guard>", "</ul>"], 0: "", 1: list });
  let to: Element | undefined;
  wrapper.addEventListener("lvt:before-update", (e: any) => {
    to = e.detail.to;
    expect(e.detail.to).toBe(to);
  });
  client.updateDOM(wrapper, { 1: [["u", "b", { 1: "new" }]] });
  expect(to!.outerHTML).toBe(`<ul lvt-guard=""><li data-key="a">a</li><li data-key="b">new</li><li data-key="c">c</li></ul>`);
});

describe("rows with a data-key", () => {
  const rows = (html: string[], ...keys: string[]) => ({ s: html, d: keys.map((k) => ({ 0: k })), m: { idKey: "0" } });
  const cards = [`<div data-key="`, `"><input></div>`];
  const inputs = () => Array.from(wrapper.querySelectorAll("input"));

  it.each([
    ["in the message", { 0: [["r", "a"], ["a", [{ 0: "n" }]]] }],
    ["in the full list", { 0: rows(cards, "b", "n") }],
  ])("a new row does not get the text of a row that went, %s", (_name, message) => {
    client.updateDOM(wrapper, { s: ["<main>", "</main>"], 0: rows(cards, "a", "b") });
    inputs().forEach((input, i) => (input.value = `typed ${"ab"[i]}`));
    const [, b] = inputs();
    client.updateDOM(wrapper, message);
    expect(inputs().map((input) => input.value)).toEqual(["typed b", ""]);
    expect(inputs()[0]).toBe(b);
  });

  it("keep their text when another list with the same keys comes before them", () => {
    client.updateDOM(wrapper, { s: ["<main>", "", "</main>"], 0: "", 1: rows(cards, "a", "b") });
    const before = inputs();
    before.forEach((input) => (input.value = "typed"));
    client.updateDOM(wrapper, { 0: { s: ["<nav>", "</nav>"], 0: rows([`<a data-key="`, `">x</a>`], "a", "b") } });
    expect(wrapper.querySelectorAll("a").length).toBe(2);
    expect(inputs().map((input, i) => input === before[i] && input.value)).toEqual(["typed", "typed"]);
  });
});

describe("a field", () => {
  const show = (attrs: string) => client.updateDOM(wrapper, { s: ["<form>", "</form>"], 0: html(attrs) });

  it("shows a new value of the server, also after the user typed", () => {
    show(`<input name="a" value="1">`);
    const input = find<HTMLInputElement>("input");
    input.value = "typed";
    show(`<input name="a" value="1" class="e">`);
    expect(input.value).toBe("typed");
    show(`<input name="a" value="2" class="e">`);
    expect([find("input") === input, input.value]).toEqual([true, "2"]);
  });

  it("with the focus is behind only while something differs", () => {
    show(`<input name="a" value="1">`);
    find("input").focus();
    client.updateDOM(wrapper, { s: ["<form>", "</form>"], 0: html(`<input name="a" value="1">`) });
    expect(client.memory.isBehind()).toBe(false);
    show(`<input name="a" value="2">`);
    expect(client.memory.isBehind()).toBe(true);
    find("input").blur();
    client.focusManager.lastFocusedElement = null;
    client.updateDOM(wrapper, {});
    expect(find<HTMLInputElement>("input").value).toBe("2");
  });

  it("of the kind <select multiple> keeps the choice, except in an option that changes", () => {
    const options = (b: string, c = "") => `<select multiple><option>a</option><option${b}>b</option><option${c}>c</option></select>`;
    show(options(""));
    const select = find<HTMLSelectElement>("select");
    const chosen = () => Array.from(select.selectedOptions, (o) => o.value).join("");
    select.options[0].selected = select.options[2].selected = true;
    show(options(" selected"));
    expect(chosen()).toBe("abc");
    show(options(" selected", ` class="x"`));
    expect(chosen()).toBe("ab");
    expect(select.multiple).toBe(true);
  });

  it("of the kind <select> stays one with one choice", () => {
    show(`<select><option>a</option><option>b</option></select>`);
    const select = find<HTMLSelectElement>("select");
    select.value = "b";
    show(`<select class="x"><option>a</option><option>b</option><option>c</option></select>`);
    expect([select.multiple, select.value, select.outerHTML]).toEqual([
      false, "b", `<select class="x"><option>a</option><option>b</option><option>c</option></select>`,
    ]);
  });
});

it("reads no property of a form, so that Chrome moves the rows quickly", () => {
  const rows = (...keys: string[]) => keys.map((k) => ({ 0: k, 1: "" }));
  const list = {
    s: [`<form data-key="`, `"`, `><input name="id"><p><input type="file"></p><button name="parentNode" lvt-el:toggleClass:on:mouseenter="on">x</button></form>`],
    d: rows("a", "b", "c", "d"),
    m: { idKey: "0" },
  };
  client.updateDOM(wrapper, { s: ["<p>", "</p>", ""], 0: "", 1: list });
  const file = find<HTMLInputElement>("[type=file]");
  choose(file, "a.txt");
  const { parsePage } = parsing;
  jest.spyOn(parsing, "parsePage").mockImplementation((...args) => {
    const wanted = parsePage(...args);
    trapForms(wanted);
    return wanted;
  });
  trapForms(wrapper);
  const forms = Array.from(wrapper.querySelectorAll("form"));
  const full = (...d: any[]) => ({ s: ["<p>", "</p>", ""], 0: "", 1: { ...list, d } });
  const [a, b, c, d] = list.d;
  expect(client.updateDOM(wrapper, full(d, c, b, a)).ok).toBe(true);
  expect(Array.from(wrapper.querySelectorAll("form"), (f) => forms.indexOf(f))).toEqual([3, 2, 1, 0]);
  expect(client.updateDOM(wrapper, full(d, { ...c, 1: ` class="x"` }, a, { 0: "n", 1: "" })).ok).toBe(true);
  expect(wrapper.querySelectorAll("form").length).toBe(4);
  expect(chosen(file)).toBe("a.txt");
});

describe("HTML with a <script>", () => {
  it("is parsed as a page with a doctype, and a <noscript> as in the shown document", () => {
    const page = `<p>a<table></table><script>1</script><noscript><b>x</b></noscript>`;
    const wanted = parsing.parsePage(wrapper, page);
    const shown = document.createElement("div");
    shown.innerHTML = page;
    expect(wanted.isEqualNode(shown)).toBe(true);
    expect(wanted.innerHTML).toContain("</p><table>");
    expect(wanted.ownerDocument).not.toBe(document);
  });
});

it("a page without a doctype is parsed as such a page", () => {
  const mode = () => parsing.parsePage(wrapper, "").ownerDocument.compatMode;
  expect(mode()).toBe("CSS1Compat");
  jest.spyOn(document, "compatMode", "get").mockReturnValue("BackCompat");
  expect(mode()).toBe("BackCompat"); // in jsdom, innerHTML does not look at it
});

describe("when rows of a list change", () => {
  const item = (key: string, text = key) => ({ 0: key, 1: text });
  const listOf = (s: string[], ...keys: string[]) => ({ s, d: keys.map((k) => item(k)), m: { idKey: "0" } });
  const LI = [`<li data-key="`, `">`, "</li>"];
  const FIELD = [`<li data-key="`, `"><input value="`, `"></li>`];
  const page = (beside: any, list: any) => ({ s: ["<main>", "", "</main>"], 0: beside, 1: list });

  it("a message that comes beside them leaves the fields there as they are", () => {
    const fields = `<p>Amount <input></p><p>Discount <input></p>`;
    client.updateDOM(wrapper, { s: ["<main>", fields, "</main>"], 0: "", 1: listOf(LI, "a") });
    const field = find<HTMLInputElement>("input");
    field.value = "100";
    const rules = client.updateDOM(wrapper, { 0: html(`<p>New <input></p>`), 1: [["a", [item("b")]]] });
    expect(Array.from(wrapper.querySelectorAll("p"), (p) => `${p.textContent}${p.querySelector("input")!.value}`)).toEqual([
      "New ", "Amount 100", "Discount ",
    ]);
    expect(wrapper.querySelectorAll("input")[1]).toBe(field);
    expect(rules.y[0].rule).toBe("y3"); // Render still leaves out the row that stays
  });

  it("an element that the client does not own stays when another one goes and one comes", () => {
    client.updateDOM(wrapper, {
      s: ["<main>", "<div lvt-ignore></div>", "", "</main>"], 0: html("<div>Saved</div>"), 1: "", 2: listOf(LI, "a"),
    });
    const editor = find("[lvt-ignore]");
    editor.append("typed");
    client.updateDOM(wrapper, { 0: "", 1: html("<div>Failed</div>"), 2: [["a", [item("b")]]] });
    expect(wrapper.innerHTML).toBe(
      `<main><div lvt-ignore="">typed</div><div>Failed</div><li data-key="a">a</li><li data-key="b">b</li></main>`
    );
    expect(find("[lvt-ignore]")).toBe(editor);
  });

  it("a <template> beside them gets its new content", () => {
    client.updateDOM(wrapper, { s: ["<template><b>", "</b></template><ul>", "</ul>"], 0: "1", 1: listOf(LI, "a") });
    client.updateDOM(wrapper, { 0: "2", 1: [["a", [item("b")]]] });
    expect(find<HTMLTemplateElement>("template").content.textContent).toBe("2");
  });

  it("a row whose field had the focus gets its new value with the next change of another row", () => {
    client.updateDOM(wrapper, page("", listOf(FIELD, "a", "b")));
    const [a] = Array.from(wrapper.querySelectorAll("input"));
    a.focus();
    client.updateDOM(wrapper, { 1: [["u", "a", { 1: "new" }]] });
    expect(a.getAttribute("value")).toBe("a");
    a.blur();
    client.updateDOM(wrapper, { 1: [["u", "b", { 1: "c" }]] });
    expect(find("input")).toBe(a);
    expect([a.getAttribute("value"), a.value]).toEqual(["new", "new"]);
  });

  it("the page can lose rows that the browser does not show as elements", () => {
    const rows = listOf([`<tr data-key="`, `"><td>`, "</td></tr>"], "a", "b");
    const first = { s: ["<div>", "</div><p>", "</p>"], 0: { s: ["", ""], 0: rows }, 1: "1" };
    client.updateDOM(wrapper, first);
    expect(client.updateDOM(wrapper, { 0: { 0: [["r", "a"], ["r", "b"]] }, 1: "2" }).ok).toBe(true);
    expect(wrapper.innerHTML).toBe("<div></div><p>2</p>");
  });

  it("the <tbody> that the browser made for them goes with the last one", () => {
    const rows = listOf([`<tr data-key="`, `"><td>`, "</td></tr>"], "a", "b");
    client.updateDOM(wrapper, { s: ["<table>", "</table>"], 0: rows });
    client.updateDOM(wrapper, { 0: [["r", "a"], ["r", "b"]] });
    expect(wrapper.innerHTML).toBe("<table></table>");
    client.updateDOM(wrapper, { 0: [["a", [item("c")]]] });
    expect(wrapper.innerHTML).toBe(`<table><tbody><tr data-key="c"><td>c</td></tr></tbody></table>`);
  });

  it("those that go together go in one step", () => {
    const keys = Array.from({ length: 50 }, (_, i) => `k${i}`);
    client.updateDOM(wrapper, page("", listOf(LI, ...keys)));
    const read = jest.spyOn(Element.prototype, "getAttribute");
    client.updateDOM(wrapper, { 1: [...keys.slice(1).map((k) => ["r", k]), ["a", [item("new")]]] });
    expect(read.mock.calls.length).toBeLessThan(500); // not for each of them a look at all others
    read.mockRestore();
    expect(wrapper.textContent).toBe("k0new");
  });

  it("a moved row keeps the scroll position of what is in it, where the browser can", () => {
    const moveBefore = jest.fn(function (this: Element, n: Node, before: Node | null) {
      this.insertBefore(n, before);
    });
    (Element.prototype as any).moveBefore = moveBefore;
    try {
      client.updateDOM(wrapper, page("", listOf(LI, "a", "b", "c")));
      client.updateDOM(wrapper, { 1: [["o", ["c", "a", "b"]]] });
      expect(wrapper.textContent).toBe("cab");
      expect(moveBefore.mock.calls.map(([n]) => n.textContent)).toEqual(["c"]);
    } finally {
      delete (Element.prototype as any).moveBefore;
    }
  });
});

describe("an update without a change", () => {
  it("does not compare the page while the focus is the reason that a field is old", () => {
    client.updateDOM(wrapper, { s: [`<input value="`, `">`], 0: "a" });
    const input = find<HTMLInputElement>("input");
    input.focus();
    expect(ruleOf(client.updateDOM(wrapper, { 0: "b" }))).toBe("z7");
    expect(ruleOf(client.updateDOM(wrapper, {}))).toBe("z1");
    input.blur();
    expect(ruleOf(client.updateDOM(wrapper, {}))).toBe("z7");
    expect(input.value).toBe("b");
  });
});

it("forgets the client's class on a row that went, also when only rows change", () => {
  const s = [`<li data-key="`, `">`, "</li>"];
  const item = (k: string) => ({ 0: k, 1: k });
  client.updateDOM(wrapper, { s: ["<ul>", "</ul>"], 0: { s, d: [item("a"), item("b")], m: { idKey: "0" } } });
  const row = find("[data-key=a]");
  recordClass(row, "open", true);
  client.updateDOM(wrapper, { 0: [["r", "a"]] });
  client.updateDOM(wrapper, { 0: [["a", [item("c")]]] });
  expect([...recordedIn(row)]).toEqual([]);
});

it("the next piece of HTML after a slot with a stray end tag is on the page, also with a <script>", () => {
  client.updateDOM(wrapper, { s: ["<p>", "</p>", "<p>end</p><script>1</script>"], 0: "a", 1: "" });
  client.updateDOM(wrapper, { 1: { s: ["x</div>y"] } });
  expect(wrapper.innerHTML).toBe("<p>a</p>xy<p>end</p><script>1</script>");
});

it("an update of rows that the parser puts at other places compares the full page without marks", () => {
  const rows = (text: string) => ({ s: ['<b data-key="', '">', ""], d: ["a", "b", "c"].map((k) => ({ 0: k, 1: text })), m: { idKey: "0" } });
  const page = (text: string) => ({ s: ["<table>", "<tr></tr></table>"], 0: { s: ["", ""], 0: rows(text) } });
  client.updateDOM(wrapper, page("v"));
  const update = client.updateDOM(wrapper, { 0: { 0: ["a", "b", "c"].map((k) => ["u", k, { 1: "w" }]) } });
  expect(update.ok).toBe(true);
  expect(ruleOf(update)).toBe("z7 z8");
  const wanted = document.createElement("div");
  wanted.innerHTML = rendering.fullHTML(page("w"));
  expect(wrapper.innerHTML).toBe(wanted.innerHTML);
  expect(client.updateDOM(wrapper, { 0: { 0: [["u", "b", { 1: "x" }]] } }).ok).toBe(true);
  expect(find("[data-key=b]").textContent).toContain("x");
});

it("a <textarea> that gets its text from an action sends its changes from then on", () => {
  const field = { s: ['<textarea name="note">fixed</textarea>'] };
  client.receive(JSON.stringify({ tree: { s: ["<main>", "</main>"], 0: field }, meta: { success: true, errors: {}, capabilities: ["change"] } }));
  const textarea = find("textarea");
  const wired = () => client.changeAutoWirer.elementCleanups.has(textarea);
  expect(wired()).toBe(false);
  client.receive(JSON.stringify({ tree: { 0: { s: ['<textarea name="note">', "</textarea>"], 0: "typed" } } }));
  expect(find("textarea")).toBe(textarea);
  expect(wired()).toBe(true);
});
