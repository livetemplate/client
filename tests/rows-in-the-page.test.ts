/**
 * The rows of a list in the page: Render leaves out the ones that stay, and Patch
 * finds them. The page is the server's after each update, and each row keeps its element.
 */
import { openPopovers } from "./helpers/open-popovers";
import { LiveTemplateClient } from "../livetemplate-client";
import { fullHTML } from "../state/render";
import { expectSame, parse } from "./helpers/patch-page";

let client: any;
let wrapper: HTMLElement;
const $ = <T extends Element = HTMLElement>(css: string) => wrapper.querySelector<T>(css)!;
const all = (css: string): Element[] => Array.from(wrapper.querySelectorAll(css));

beforeEach(() => {
  document.body.innerHTML = `<div data-lvt-id="w"></div>`;
  wrapper = document.body.firstElementChild as HTMLElement;
  client = new LiveTemplateClient({ logLevel: "silent" } as any);
  client.wrapperElement = wrapper;
  client.user.attach(wrapper);
});
afterEach(() => client.disconnect());

const LI = ['<li data-key="', '">', "</li>"];
const row = (k: string, text: any = k) => ({ 0: k, 1: text });
const list = (keys: string[], s = LI) => ({ s, d: keys.map((k) => row(k)), m: { idKey: "0" } });
const send = (update: any) => client.updateDOM(wrapper, update);
const isRight = () => expect(wrapper.innerHTML).toBe(parse(fullHTML(client.getTreeState())).innerHTML);
const keys = (css = "li") => all(css).map((el) => el.getAttribute("data-key")).join("");

describe("rows without an end tag", () => {
  const KINDS: [string, string[], string[]][] = [
    ["li", ["<ul>", "</ul><p>", "</p>"], ['<li data-key="', '">', ""]],
    ["li with an open <b>", ["<ul>", "</ul><p>", "</p>"], ['<li data-key="', '"><b>', ""]],
    ["li with an open <p>", ["<ul>", "</ul><p>", "</p>"], ['<li data-key="', '"><p>', "\n"]],
    ["li, with a text after them", ["<ul>", " end</ul><p>", "</p>"], [' <li data-key="', '">', " "]],
    ["li, with an element after them", ["<ul>", "<i>end</i></ul><p>", "</p>"], ['<li data-key="', '">', ""]],
    ["li, in rows with an open <p> before", ["<div><p>a<ul>", "</ul></div><p>", "</p>"], ['\n<li data-key="', '">', ""]],
    ["tr", ["<table>", "</table><p>", "</p>"], ['<tr data-key="', '"><td>', ""]],
    ["tr, after a head", ["<table><tr><th>h</th></tr>", "</table><p>", "</p>"], ['<tr data-key="', '"><td>', "<td>x"]],
    ["td", ["<table><tr><td>a", "</table><p>", "</p>"], ['<td data-key="', '">', ""]],
    ["option", ["<select>", "</select><p>", "</p>"], ['<option data-key="', '">', ""]],
    ["dd", ["<dl><dt>t", "</dl><p>", "</p>"], ['<dd data-key="', '">', ""]],
    ["p", ["<div>", "</div><p>", "</p>"], ['<p data-key="', '">', ""]],
  ];
  const UPDATES: [string, any][] = [
    ["one changes", { 0: [["u", "b", { 1: "new" }]] }],
    ["the last one changes", { 0: [["u", "c", { 1: "new" }]] }],
    ["one gets an element", { 0: [["u", "a", { 1: { s: ["<i>new</i>"] } }]] }],
    ["one comes at the end", { 0: [["a", [row("d")]]] }],
    ["one comes at the start", { 0: [["p", [row("d")]]] }],
    ["one comes in the middle", { 0: [["i", "a", row("d")]] }],
    ["the first one goes", { 0: [["r", "a"]] }],
    ["the last one goes", { 0: [["r", "c"]] }],
    ["they change places", { 0: [["o", ["c", "a", "b"]]] }],
    ["all go", { 0: [["r", "a"], ["r", "b"], ["r", "c"]] }],
  ];
  const WITH: [string, any][] = [["", {}], [", and the text beside them", { 1: "new" }], [", and an equal message comes", undefined]];

  // 12 kinds, 10 updates and 3 ways: 360 pages.
  it.each(KINDS)("%s", (_kind, s, statics) => {
    for (const [name, update] of UPDATES) {
      for (const [also, beside] of WITH) {
        client.updateDOM(wrapper, { s, 0: list(["a", "b", "c"], statics), 1: "beside" });
        send({ ...update, ...beside });
        if (!beside) send({});
        const want = parse(fullHTML(client.getTreeState())).innerHTML;
        if (wrapper.innerHTML !== want) throw new Error(`${name}${also}:\n${wrapper.innerHTML}\n${want}`);
        send({ 1: "more" });
        isRight();
      }
    }
  });
});

describe("rows with text beside their element, which can be another one in each row", () => {
  const KINDS: [string, string[], string[]][] = [
    ["a link and a comma", ["<p>", "</p><p>", "</p>"], ['<a href="x" data-key="', '">', "</a>", ""]],
    ["text before a tag", ["<p>", "</p><p>", "</p>"], ["", '<b data-key="', '">', "</b>\n"]],
    ["both", ["<p>See ", ".</p><p>", "</p>"], ["\n", '<b data-key="', '">x</b>', ""]],
    ["a circle", ["<svg>", "</svg><p>", "</p>"], ['<circle data-key="', '"/>', ""]],
  ];
  const TEXT = [", ", "", " and ", "&amp; ", "\n"];
  /** Row `k` has its own text beside the element. */
  const own = (k: string, i: number, s: string[]): any =>
    Object.fromEntries(s.slice(1).map((html, n) => [n, s[n].endsWith('data-key="') ? k : s[n].endsWith(">") && html.startsWith("</") ? k : TEXT[(i + n) % 5]]));
  const UPDATES: [string, (s: string[]) => any][] = [
    ["one text changes", (s) => [["u", "b", { [s.length - 2]: "; " }]]],
    ["one comes in the middle", (s) => [["i", "b", own("n", 3, s)]]],
    ["one comes at the end", (s) => [["a", [own("n", 3, s)]]]],
    ["the first one goes", () => [["r", "a"]]],
    ["the last one goes", () => [["r", "e"]]],
    ["they change places", () => [["o", ["d", "a", "b", "e", "c"]]]],
    ["the rows change places and one text changes", (s) => [["o", ["e", "b", "a", "d", "c"]], ["u", "a", { [s.length - 2]: "! " }]]],
    ["the text beside the list changes", () => undefined],
  ];

  it.each(KINDS.flatMap(([kind, s, statics]) => UPDATES.map(([what, ops]) => [kind, what, s, statics, ops] as const)))(
    "%s: %s",
    (_kind, _what, s, statics, ops) => {
      const idKey = String(statics.findIndex((html) => html.endsWith('data-key="')));
      const d = ["a", "b", "c", "d", "e"].map((k, i) => own(k, i, statics));
      for (const byScript of [false, true]) {
        send({ s, 0: { s: statics, d, m: { idKey } }, 1: "t" });
        const before = new Map(all("[data-key]").map((el) => [el.getAttribute("data-key"), el]));
        if (byScript) all("[data-key]")[3].before("a script");
        const change = ops(statics);
        send(change ? { 0: change } : { 1: "u" });
        send({ 1: "v" });
        isRight();
        for (const el of all("[data-key]")) expect(before.get(el.getAttribute("data-key")) ?? el).toBe(el);
        wrapper.innerHTML = "";
      }
    }
  );
});

it.each(["<input>", "<textarea></textarea>", "<select>", "<keygen>", "<b>x</b>", "<button>x</button>", "<option>", "<hr>", "<svg><g/></svg>", "</select>"])(
  "an option that gets %s and loses it again",
  (html) => {
    const s = ['<option data-key="', '">', "</option>"];
    send({ s: ["<select>", "</select><p>", "</p>"], 0: list(["a", "b", "c", "d", "e"], s), 1: "t" });
    const updates = [
      { 0: [["u", "c", { 1: html }]] }, { 0: [["u", "e", { 1: "new" }]] }, { 1: "u" }, { 0: [["i", "a", row("n")]] },
      { 0: [["u", "c", { 1: "x" }]] }, { 0: [["r", "a"]], 1: "v" },
    ];
    for (const update of updates) {
      send(update);
      isRight();
    }
  }
);

describe("rows with a tag that ends an element around the list", () => {
  it.each([
    ["p", "div"], ["p", "ul"], ["button", "button"], ["a", "a"], ["h1", "h2"], ["li", "li"], ["form", "form"], ["dd", "dt"], ["nobr", "nobr"], ["option", "option"],
  ])("in a <%s>, a <%s> in each <span>", (around, inside) => {
    const s = ['<span data-key="', `"><${inside}>`, `</${inside}></span>`];
    send({ s: [`<${around}>`, `</${around}><p>`, "</p>"], 0: list(["a", "b", "c"], s), 1: "t" });
    for (const update of [{ 1: "u" }, { 0: [["u", "b", { 1: "new" }]] }, { 0: [["r", "a"], ["a", [row("d")]]] }]) {
      send(update);
      isRight();
    }
  });
});

describe("a <select> with content that some parsers drop", () => {
  const INSIDE: [string, string[], string[]][] = [
    ["svg rows", ["<select><svg>", "</svg></select><p>", "</p>"], ['<circle data-key="', '"/>', ""]],
    ["rows of a list in an option", ["<select><option><ul>", "</ul></option></select><p>", "</p>"], LI],
    ["groups", ["<select>", "</select><p>", "</p>"], ['<optgroup label="g" data-key="', '"><option>', "</option></optgroup>"]],
    ["lines", ["<select><option>o</option>", "</select><p>", "</p>"], ['<hr data-key="', '">', ""]],
    ["a field that ends the select", ["<select>", "</select><p>", "</p>"], ['<option data-key="', '"><input>', "</option>"]],
    ["options with elements", ["<select>", "</select><p>", "</p>"], ['<option data-key="', '"><b>x</b><div>', "</div></option>"]],
  ];
  it.each(INSIDE)("%s", (_name, s, statics) => {
    send({ s, 0: list(["a", "b", "c"], statics), 1: "t" });
    const updates = [
      { 0: [["u", "b", { 1: "new" }]] }, { 1: "u" }, { 0: [["o", ["c", "b", "a"]], ["a", [row("d")]]] }, { 0: [["r", "a"]], 1: "v" },
    ];
    for (const update of updates) {
      send(update);
      isRight();
    }
  });
});

describe("a field in a row that Render leaves out", () => {
  const FIELD = ['<li data-key="', '"><input name="q" value="', '"></li>'];
  const AUTOMATIC = { n: 1, automatic: true };
  const SUBMIT = { n: 1, automatic: false };
  let field: HTMLInputElement;
  /** The user types in row b, and a save starts. */
  const save = (text: string, action = AUTOMATIC) => {
    field.focus();
    field.value = text;
    field.dispatchEvent(new Event("input", { bubbles: true }));
    client.user.saveStarts(action, { q: text }, { element: field, event: "input" });
  };
  const reply = (update: any, action = AUTOMATIC) => {
    client.sentNow = { cause: { from: action, ended: [{ ...action, over: "socket", data: {}, result: "accepted" }] } };
    send(update);
  };

  beforeEach(() => {
    send({ s: ["<ul>", "</ul>"], 0: list(["a", "b", "c"], FIELD) });
    field = $("[data-key=b] input");
  });

  it("takes a push at once, also with the focus", () => {
    field.focus();
    send({ 0: [["u", "b", { 1: "new" }], ["o", ["c", "b", "a"]]] });
    expect([keys(), document.activeElement, field.value]).toEqual(["cba", field, "new"]);
    isRight();
  });

  it("shows the answer to its automatic save when the user leaves it", () => {
    save("mine ");
    reply({ 0: [["u", "b", { 1: "mine" }]] });
    send({ 0: [["u", "a", { 1: "other" }], ["o", ["c", "b", "a"]]] });
    expect([$("[data-key=b] input"), document.activeElement, field.value]).toEqual([field, field, "mine "]);
    isRight();
    field.blur();
    expect(field.value).toBe("mine");
  });

  it.each([
    ["shows a push that waited for its save", SUBMIT, "theirs"],
    ["keeps a text that Change() did not store", AUTOMATIC, "mine"],
  ])("%s, when the answer changes only a different row", (_, action, shown) => {
    save("mine", action);
    send({ 0: [["u", "b", { 1: "theirs" }]] });
    send({ 0: [["r", "a"]] });
    expect(field.value).toBe("mine");
    field.blur();
    reply({ 0: [["u", "c", { 1: "other" }]] }, action);
    expect(field.value).toBe(shown);
    isRight();
  });
});

describe("a list in a row, after a script changed it", () => {
  const COLUMN = ['<ul data-key="', '">', "</ul>"];
  const board = () => ({ s: ["<p>", "</p><div>", "</div>"], 0: "1", 1: { s: COLUMN, d: [{ 0: "l", 1: list(["a", "b", "c"]) }, { 0: "r", 1: list(["x", "y"]) }], m: { idKey: "0" } } });
  const $column = (key: string) => $(`[data-key=${key}]`);
  /** The number of the message changes, and no row. */
  let n = 1;
  const changeElsewhere = () => send({ 0: String(++n) });

  it.each<[string, () => void]>([
    ["moved a row to a different list", () => $column("r").append($column("a"))],
    ["changed the sequence", () => $column("l").append($column("a"))],
    ["took a row out", () => $column("b").remove()],
    ["added a row", () => $column("l").append(document.createElement("li"))],
  ])("is the list of the server again: the script %s", (_, change) => {
    send(board());
    const el = $column("a");
    change();
    changeElsewhere();
    isRight();
    expect($column("a")).toBe(el);
    send({ 1: [["u", "r", { 1: [["a", [row("z")]]] }]] }); // now the rows are known
    change();
    changeElsewhere();
    isRight();
  });

  it("stays right when the script changes it during an update", () => {
    send(board());
    $("p").setAttribute("lvt-guard", "");
    wrapper.addEventListener("lvt:before-update", () => $column("l").append($column("b")), { once: true });
    changeElsewhere();
    expect(keys("li")).toBe("acbxy");
    changeElsewhere();
    isRight();
  });
});

it("a new row comes after the row that goes, so Tab leads to it from a removed row with the focus", () => {
  const tree = (...ids: string[]) => ({ s: ["<ul>", "</ul>"], 0: list(ids) });
  send(tree("a", "b", "c"));
  const observer = new MutationObserver(() => {});
  observer.observe($("ul"), { childList: true });
  send(tree("a", "x", "c"));
  send(tree("d", "e"));
  const keyOf = (el: Node | null) => (el as HTMLElement | null)?.dataset.key ?? "none";
  const seen = observer.takeRecords().map(({ addedNodes: [added], removedNodes: [gone], previousSibling: before, nextSibling: after }) =>
    added ? `${keyOf(before)} ${keyOf(added)} ${keyOf(after)}` : `${keyOf(gone)} goes`);
  expect(seen).toEqual(["b x c", "b goes", "c d none", "d e none", "a goes", "x goes", "c goes"]);
  isRight();
});
