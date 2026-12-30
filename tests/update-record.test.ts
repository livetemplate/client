/**
 * What the client says about one update: the rules that decided, and, when core
 * records updates, the message with the page, its changes and the places that
 * the page keeps.
 */
import { notesOf } from "../utils/read-node";
import { readFileSync } from "fs";
import { join } from "path";
import { LiveTemplateClient } from "../livetemplate-client";
import { executeAction } from "../dom/reactive-attributes";
import type { UpdateRules } from "../types";

const LI = ['<li data-key="', '">', "</li>"];
const rowsOf = (...keys: string[]) => keys.map((k) => ({ 0: k, 1: `text ${k}` }));
const listOf = (...keys: string[]) => ({ s: LI, d: rowsOf(...keys), m: { idKey: "0" } });
const ul = (list: any) => ({ s: ["<ul>", "</ul>"], 0: list });
const change = (key: string) => ({ 0: [["u", key, { 1: "new" }]] });

let client: any;
let wrapper: HTMLElement;

beforeEach(() => {
  jest.spyOn(console, "warn").mockImplementation(() => {});
  document.body.innerHTML = `<div data-lvt-id="w"></div>`;
  wrapper = document.body.firstElementChild as HTMLElement;
  client = new LiveTemplateClient();
  client.wrapperElement = wrapper; // connect() does these two
  (client as any).user.attach(wrapper);
});
afterEach(() => jest.restoreAllMocks());

const said = ({ y, z }: UpdateRules) =>
  [...y, ...z].map((d) => `${d.rule}@${d.at}${d.applied ? "" : " no"}`).join(" ");

describe("updateDOM returns the rules that decided", () => {
  const cases: Record<string, { first: any; page?: (w: HTMLElement) => void; update: any; want: string }> = {
    "another value": { first: { s: ["<p>", "</p>"], 0: "a" }, update: { 0: "b" }, want: "z7@Page" },
    "nothing changed": { first: { s: ["<p>", "</p>"], 0: "a" }, update: { 0: "a" }, want: "z1@Page" },
    "only a row": { first: ul(listOf("a", "b")), update: change("a"), want: "y3@0 z7@Page" },
    "a list in a part of the page": {
      first: { s: ["<div>", "</div>"], 0: ul(listOf("a", "b")) },
      update: { 0: change("a") },
      want: "y3@0.0 z7@Page",
    },
    "rows of two elements": {
      first: ul({ s: ['<li data-key="', '">', "</li><hr>"], d: rowsOf("a"), m: { idKey: "0" } }),
      update: change("a"),
      want: "y1@0 z7@Page",
    },
    "a row without a key": {
      first: ul({ s: ["<li>", "", "</li>"], d: rowsOf("a").map((r) => ({ ...r, _k: "a" })), m: { idKey: "_k" } }),
      update: change("a"),
      want: "y3@0 z7@Page",
    },
    "two keys that are one on the page": { first: ul(listOf("a&amp;b", "a&b")), update: change("a&b"), want: "y3@0 z7@Page" },
    "a row with a list": {
      first: ul({ s: LI, d: [{ 0: "a", 1: { s: ["<b>", "</b>"], d: [{ 0: "x" }] } }], m: { idKey: "0" } }),
      update: { 0: [["u", "a", { 1: { s: ["<b>", "</b>"], d: [{ 0: "y" }] } }]] },
      want: "y3@0 z7@Page",
    },
    "rows that are not on the page for certain": {
      first: ul(listOf("a", "b")),
      page: (w) => w.querySelector("ul")!.append("text"),
      update: change("a"),
      want: "y3@0 z7@Page",
    },
    "a part that the app protects": {
      first: ul(listOf("a", "b")),
      page: (w) => w.querySelector("ul")!.setAttribute("lvt-ignore", ""),
      update: change("a"),
      want: "y3@0 z7@Page",
    },
    "rows in another element than before": {
      first: { s: ["<main><", "><p>x</p>", "</main>"], 0: "div", 1: listOf("a", "b") },
      update: { 0: "table", 1: [["u", "a", { 1: "new" }]] },
      want: "y1@1 z7@Page",
    },
    "rows with other HTML": {
      first: ul(listOf("a")),
      update: { 0: [["r", "a"], ["a", rowsOf("b"), ['<li class="n" data-key="', '">', "</li>"]]] },
      want: "y2@0 z7@Page",
    },
  };
  it.each(Object.entries(cases))("%s", (_name, { first, page, update, want }) => {
    client.updateDOM(wrapper, first);
    page?.(wrapper);
    const rules = client.updateDOM(wrapper, update);
    expect(said(rules)).toBe(want);
  });

  it("the first tree", () => {
    expect(said(client.updateDOM(wrapper, ul(listOf("a"))))).toBe("z3@Page");
  });

  it("an element that lost its place makes a second comparison", () => {
    const first = {
      s: ["<div>", "</div><div>", "</div>"],
      0: listOf("a", "b"),
      1: { s: ["<i data-key=\"k\">", "</i>"], 0: "1" },
    };
    client.updateDOM(wrapper, first);
    jest.spyOn(client.memory, "noteRows").mockImplementationOnce(() => {
      throw new Error("lost its place");
    });
    const rules = client.updateDOM(wrapper, change("a"));
    expect(said(rules)).toBe("y3@0 z7@Page no z8@Page");
    expect(rules.z[0].because).not.toBe("");
    expect(wrapper.textContent).toContain("new");
  });
});

// Core refuses a rule that its list does not have. The tests of the pair set
// LIVETEMPLATE_FIXTURES_DIR, see wire-fixtures.test.ts.
const fixtures = process.env.LIVETEMPLATE_FIXTURES_DIR;
(fixtures ? it : it.skip)("the ids of the rules are the ones in core's inspect/stages.json", () => {
  const stages = JSON.parse(readFileSync(join(fixtures!, "../../inspect/stages.json"), "utf8"));
  const lists = stages.find((s: any) => s.ID === "patch").Lists;
  const all = stages.find((s: any) => s.ID === "render").Lists.concat(lists);
  const ids = all.filter((l: any) => "wyzh".includes(l.ID)).flatMap((l: any) => l.Rules.map((r: any) => r.ID));
  // Each file that decides names its rules as "y1" or "z1".
  const source = ["livetemplate-client.ts", "state/render.ts", "state/update-record.ts", "state/user-edits.ts"]
    .map((f) => readFileSync(join(__dirname, "..", f), "utf8"))
    .join();
  expect([...new Set(source.match(/(?<=")[wyzh]\d+(?=")/g))].sort()).toEqual(ids.sort());
});

(fixtures ? it : it.skip)("the code of each rule of the client is there", () => {
  const code: { File: string; Func: string }[] = [];
  const read = (file: string) => readFileSync(join(__dirname, "..", file), "utf8");
  JSON.parse(readFileSync(join(fixtures!, "../../inspect/stages.json"), "utf8"), (_key, value) => {
    if (value?.File?.endsWith(".ts")) code.push(value);
    return value;
  });
  expect(code.length).toBeGreaterThan(20);
  expect(code.filter(({ File, Func }) => !new RegExp(`\\b${Func}\\b`).test(read(File)))).toEqual([]);
});

describe("with a number, the client sends back what it did", () => {
  let sent: any[];
  let after: number;

  const receive = (update: any) => {
    client.receive(JSON.stringify({ meta: { success: true, errors: {} }, ...update }));
    return sent[sent.length - 1]?.data;
  };

  beforeEach(() => {
    sent = [];
    after = Math.floor(Math.random() * 1e6);
    client.webSocketManager.send = (m: string) => sent.push(JSON.parse(m));
  });

  it("sends nothing without a number", () => {
    receive({ tree: { s: ["<p>", "</p>"], 0: "a" } });
    expect(sent).toEqual([]);
  });

  it("the HTML from Render with all rows, and what each slot became", () => {
    const page = (note: any, list: any) => ({ s: ["<p>", "</p><ul>", "</ul>"], 0: note, 1: list });
    const said = (list: any[]) => list.map((d: any) => `${d.rule}@${d.at}`);
    receive({ tree: page("a", listOf("1", "2", "3")), number: after + 1 });
    const { html, rules } = receive({ tree: { 0: null, 1: [["u", "2", { 1: "new" }]] }, number: after + 2 });
    expect(html).toBe('<p></p><ul><li data-key="1">text 1</li><li data-key="2">new</li><li data-key="3">text 3</li></ul>');
    expect(said(rules.w)).toEqual(["w3@0", "w2@1"]);
    expect(said(rules.h)).toEqual(["h2@0", "h2@1", 'h2@1["2"]']);
    expect(said(receive({ tree: { 0: "", 1: "" }, number: after + 3 }).rules.w)).toEqual(["w1@0", "w1@1"]);
    expect(said(receive({ tree: { 0: { s: ["<b>", "</b>"], 0: "x" } }, number: after + 4 }).rules.w)).toEqual(["w5@0", "w6@0.0", "w1@1"]);
  });

  it("the rules of Patch for the fields, the protected elements and the other elements", () => {
    const page = (value: string) => ({ s: ['<div lvt-ignore>', '</div><p>', '</p><input name="a[0]" value="', '">'], 0: value, 1: value, 2: value });
    receive({ tree: page("one"), number: after + 1 });
    const input = wrapper.querySelector("input")!;
    input.value = "mine";
    input.dispatchEvent(new Event("input", { bubbles: true }));
    const { rules } = receive({ tree: { 0: "two", 1: "two", 2: "two" }, number: after + 2 });
    expect(rules.h.map((d: any) => `${d.rule} ${d.at}`)).toEqual(["h1 div", "h2 0", "h2 1", "h2 2", "h11 input.a_0_"]);
    expect(input.value).toBe("mine");
  });

  it("the page, the changes and the rules", () => {
    receive({ tree: ul(listOf("1", "2")), number: after + 1 });
    const { number, page, last, before, after: html, patch, rules, kept } = receive({
      tree: { 0: [["r", "1"], ["u", "2", { 1: "new" }]] },
      number: after + 2,
    });
    expect([number, last]).toEqual([after + 2, after + 1]);
    expect(page).toMatch(/^[a-z0-9]{1,32}$/);
    expect(before).toBeUndefined(); // core has it: the page after the last update
    expect(html).toBe(wrapper.innerHTML);
    expect(html).toBe(`<ul><li data-key="2">new</li></ul>`);
    expect(patch).toEqual([
      { type: "characterData", target: "li[data-key=2]", added: [], removed: [] },
      { type: "childList", target: "ul", added: [], removed: [`<li data-key="1">text 1</li>`] },
    ]);
    expect(said(rules)).toBe("y3@0 z7@Page");
    expect(kept).toEqual([]);
  });

  it("takes only the changes of the morph, and the page after all work", () => {
    receive({ tree: { s: ["<form>", "</form>"], 0: "a" }, number: after + 1 });
    const { formLifecycleManager } = client;
    formLifecycleManager.handleResponse = () => wrapper.firstElementChild!.setAttribute("title", "done");
    const { patch, after: html } = receive({ tree: { 0: "b" }, number: after + 2 });
    expect(patch).toHaveLength(1);
    expect(html).toBe(`<form title="done">b</form>`);
  });

  it("names the places that the page keeps", () => {
    const first = { s: [`<form><input name="a"><input name="b" type="date" min="`, `"></form><div class="menu">`, `</div>`], 0: "2001-01-01", 1: "1" };
    receive({ tree: first, number: after + 1 });
    const [, b] = Array.from(wrapper.querySelectorAll("input"));
    let badInput = true; // the user typed only the day
    Object.defineProperty(b, "validity", { get: () => ({ badInput }) });
    b.focus();
    const menu = wrapper.querySelector(".menu")!;
    executeAction(menu, "toggleClass", "open");
    let kept = receive({ tree: { 0: "2002-01-01", 1: "2" }, number: after + 2 }).kept;
    expect(kept).toContainEqual({ path: "form/input[2]", attr: "min", because: "focus" });
    expect(kept).toContainEqual({ path: "div", attr: "class", because: "page" });
    expect(b.min).toBe("2001-01-01");
    badInput = false;
    b.blur();
    kept = receive({ tree: { 0: "2003-01-01" }, number: after + 3 }).kept;
    expect(kept.map((k: any) => k.because)).not.toContain("focus");
    expect(b.min).toBe("2003-01-01");
  });

  it("never sends the text of a redacted element", () => {
    const secret = "my secret";
    localStorage.setItem("lvt-redact:w:token", secret);
    const first = { s: [`<p>`, `</p><span data-lvt-redact="token" class="`, `">`, `</span>`], 0: "1", 1: "a", 2: "" };
    receive({ tree: first, number: after + 1 });
    expect(wrapper.querySelector("span")!.textContent).toBe(secret);
    receive({ tree: { 0: "2", 1: "b" }, number: after + 2 });
    receive({ tree: { 2: "x" }, number: after + 3 });
    receive({ tree: { s: ["<p>", "</p>"], 0: "3" }, number: after + 4 });
    expect(wrapper.querySelector("span")).toBeNull();
    expect(sent).toHaveLength(4);
    expect(JSON.stringify(sent)).not.toContain(secret);
    localStorage.clear();
  });

  it.each([
    ["loses the mark", { 0: { s: ["<span>", "</span>"], 0: "open" } }],
    ["loses the mark and gets another element", { 0: { s: ["<span><b>", "</b></span>"], 0: "open" } }],
    ["goes", { 0: "" }],
    ["goes with its parent, after another change", { 0: { s: ["<i>", "</i>"], 0: "x" } }],
  ])("never sends the text of an element that %s", (_name, change) => {
    const secret = "my secret";
    localStorage.setItem("lvt-redact:w:token", secret);
    const box = { s: [`<span data-lvt-redact="token">`, "</span>"], 0: "hidden" };
    receive({ tree: { s: ["<div>", "</div>"], 0: box }, number: after + 1 });
    expect(wrapper.textContent).toBe(secret);
    receive({ tree: change, number: after + 2 });
    expect(wrapper.textContent).not.toContain(secret);
    expect(sent).toHaveLength(2);
    expect(JSON.stringify(sent)).not.toContain(secret);
    localStorage.clear();
  });

  it("sends no page that is larger than core takes", () => {
    receive({ tree: { s: ["<p>", "</p>"], 0: "a" }, number: after + 1 });
    const large = receive({ tree: { 0: "\u20ac".repeat(3 << 20) }, number: after + 2 }); // 9 MiB
    expect(large).toMatchObject({ number: after + 2, none: "size" });
    expect(large.after).toBeUndefined();
    const next = receive({ tree: { 0: "b" }, number: after + 3 });
    expect(next).toMatchObject({ last: 0, after: "<p>b</p>" }); // the page before does not fit
    expect(next.before).toBeUndefined();
    expect(receive({ tree: { 0: "c" }, number: after + 4 }).last).toBe(after + 3);
  });

  it("sends the page before when an update failed", () => {
    receive({ tree: { s: ["<p>", "</p>"], 0: "a" }, number: after + 1 });
    jest.spyOn(client, "updateNow").mockImplementationOnce(() => {
      throw new Error("failed");
    });
    expect(() => receive({ tree: { 0: "b" }, number: after + 2 })).toThrow("failed");
    wrapper.querySelector("p")!.textContent = "x";
    expect(receive({ tree: { 0: "c" }, number: after + 3 })).toMatchObject({ last: 0, before: "<p>x</p>" });
  });

  it("sends at most 2,000 changes, and how many it leaves out", () => {
    const keys = Array.from({ length: 2100 }, (_, i) => `k${i}`);
    receive({ tree: ul(listOf("a")), number: after + 1 });
    const { patch, leftOut } = receive({ tree: { 0: [["a", rowsOf(...keys)]] }, number: after + 2 });
    expect([patch.length, leftOut]).toEqual([2000, 100]);
  });

  it("sends no page when the live part is in a redacted element", () => {
    const outside = document.createElement("main");
    outside.setAttribute("data-lvt-redact", "x");
    wrapper.replaceWith(outside);
    outside.append(wrapper);
    receive({ tree: { s: ["<p>", "</p>"], 0: "my secret" }, number: after + 1 });
    receive({ tree: { 0: "my secret 2" }, number: after + 2 });
    expect(sent.map((m) => m.data.none)).toEqual(["private", "private"]);
    expect(JSON.stringify(sent)).not.toContain("secret");
  });

  it("hides a private text that stays when the mark goes", () => {
    receive({ tree: { s: ["<div", "><p lvt-ignore>x</p><i>", "</i></div>"], 0: " data-lvt-redact", 1: "a" }, number: after + 1 });
    wrapper.querySelector("p")!.textContent = "my secret";
    receive({ tree: { 1: "b" }, number: after + 2 });
    const { after: html, kept } = receive({ tree: { 0: "" }, number: after + 3 });
    expect(wrapper.textContent).toContain("my secret");
    expect(html).toContain("<p lvt-ignore=\"\"></p>");
    expect(kept).toContainEqual({ path: "div/p", because: "redact" });
    receive({ tree: { 1: "c" }, number: after + 4 });
    expect(JSON.stringify(sent)).not.toContain("my secret");
  });

  it("names the style of an effect, and an attribute as the browser writes it", () => {
    receive({ tree: { s: ["<p>", "</p>"], 0: "a" }, number: after + 1 });
    const p = wrapper.querySelector("p") as any;
    p.style.backgroundColor = "red";
    notesOf(p).highlighting = true;
    executeAction(p, "setAttr", "ariaExpanded:true");
    expect(receive({ tree: { 0: "a" }, number: after + 2 }).kept).toEqual([
      { path: "p", attr: "ariaexpanded", because: "page" },
      { path: "p", attr: "style", because: "page" },
    ]);
  });
});

describe("an update over HTTP", () => {
  it("fires lvt:updated one time with the rules, and answers over HTTP", async () => {
    const calls: any[] = [];
    (globalThis as any).fetch = jest.fn(async (_url: string, init: any) => {
      calls.push(init);
      return {
        ok: true,
        text: async () => JSON.stringify({ tree: { s: ["<p>", "</p>"], 0: "a" }, meta: { success: true, errors: {}, action: "add" }, number: 7 }),
      };
    });
    const events: any[] = [];
    wrapper.addEventListener("lvt:updated", (e: any) => events.push(e.detail));
    await client.sendHTTP({ action: "add" });
    expect(events).toEqual([
      { messageCount: 1, action: "add", success: true, rules: { y: [], z: [{ rule: "z3", at: "Page", applied: true, because: "" }] } },
    ]);
    expect(calls).toHaveLength(2);
    expect(calls[1].headers["X-Lvt-Inspect"]).toBe("1");
    expect(JSON.parse(calls[1].body)).toMatchObject({ action: "__inspect__", data: { number: 7, after: "<p>a</p>" } });
    delete (globalThis as any).fetch;
  });
});
