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
  const SAVE = { n: 1, automatic: true };
  let field: HTMLInputElement;
  /** The user types in row b, and an automatic save starts. */
  const save = (text: string) => {
    field.focus();
    field.value = text;
    field.dispatchEvent(new Event("input", { bubbles: true }));
    client.user.saveStarts(SAVE, { q: text }, { element: field, event: "input" });
  };
  const reply = (update: any) => {
    client.cause = { from: SAVE, ended: [{ ...SAVE, over: "socket", data: {}, result: "accepted" }] };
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

  it("shows a push that waited for its save, when the answer changes only a different row", () => {
    save("mine");
    send({ 0: [["u", "b", { 1: "theirs" }]] });
    send({ 0: [["r", "a"]] });
    expect(field.value).toBe("mine");
    field.blur();
    reply({ 0: [["u", "c", { 1: "other" }]] });
    expect(field.value).toBe("theirs");
    isRight();
  });
});

describe("a row that does not take its update", () => {
  it("with a guard: it shows the new content when the guard lets it", () => {
    let refuses = true;
    wrapper.addEventListener("lvt:before-update", (e) => refuses && e.preventDefault());
    send({ s: ["<ul>", "</ul><p>", "</p>"], 0: list(["a", "b", "c"], ['<li lvt-guard data-key="', '">', "</li>"]), 1: "" });
    const b = $("[data-key=b]");
    send({ 0: [["u", "b", { 1: "new" }]] });
    expect(b.textContent).toBe("b");
    send({ 1: "beside" });
    send({ 0: [["r", "a"]] });
    expect(b.textContent).toBe("b");
    refuses = false;
    send({});
    expect($("[data-key=b]")).toBe(b);
    expect(b.textContent).toBe("new");
    isRight();
  });

  it("with an lvt-ignore that goes: it shows the new content with the next change", () => {
    send({ s: ["<ul>", "</ul><p>", "</p>"], 0: list(["a", "b"]), 1: "" });
    const b = $("[data-key=b]");
    b.setAttribute("lvt-ignore", "");
    send({ 0: [["u", "b", { 1: "new" }]] });
    expect(b.textContent).toBe("b");
    b.removeAttribute("lvt-ignore");
    send({ 1: "x" });
    expect(b.textContent).toBe("new");
    isRight();
  });
});

it("a row in an open popover, and one with an open popover in it, changes at once", () => {
  const POP = ['<li data-key="', '"><div popover>', "</div></li>"];
  send({ s: ["<div popover id='menu'><ul>", "</ul></div>"], 0: list(["a", "b"], POP) });
  const pops = [$("#menu"), $("[data-key=b] div")];
  pops.forEach((pop) => openPopovers.add(pop));
  send({ 0: [["u", "b", { 1: "new" }], ["a", [row("c")]]] });
  isRight();
  expect([$("#menu"), $("[data-key=b] div")]).toEqual(pops);
  expectSame([$("#menu"), $("[data-key=b] div")], pops);
});

describe("after a page script changed the rows", () => {
  const beside = { 1: "2" };
  beforeEach(() => send({ s: ["<ul>", "</ul><p>", "</p>"], 0: list(["a", "b", "c", "d"]), 1: "1" }));

  it.each([
    ["a change beside them", beside],
    ["a change of one of them", { 0: [["u", "c", { 1: "new" }]] }],
  ])("%s puts them in the sequence of the server, with the same elements", (_name, update) => {
    const before = all("li");
    $("ul").prepend(before[3]);
    before[2].after(before[0]);
    send(update);
    expectSame(all("li"), before);
    isRight();
  });

  it("a row that it added goes, and one that it removed comes back", () => {
    const own = document.createElement("li");
    $("ul").prepend(own);
    $("[data-key=c]").remove();
    send(beside);
    expect(own.isConnected).toBe(false);
    isRight();
  });

  it("a row that it added stays if the list has an lvt-guard that refuses", () => {
    $("ul").setAttribute("lvt-guard", "");
    wrapper.addEventListener("lvt:before-update", (e) => e.preventDefault());
    const own = document.createElement("li");
    $("ul").prepend(own);
    send({ ...beside, 0: [["r", "a"]] });
    expect([own.isConnected, keys(), $("p").textContent]).toEqual([true, "abcd", "2"]);
  });

  it("a class on a row stays until the server changes this row", () => {
    const b = $("[data-key=b]");
    b.className = "open";
    send(beside);
    send({ 0: [["u", "a", { 1: "new" }], ["o", ["d", "b", "a", "c"]]] });
    expect([b.className, b.isConnected]).toEqual(["open", true]);
    send({ 0: [["u", "b", { 1: "new" }]] });
    expect($("[data-key=b]")).toBe(b);
    isRight();
  });
});

it("a list with its keys in id keeps its elements after two updates that change other rows", () => {
  send({ s: ["<h1>", "</h1><ul>", "</ul>"], 0: "", 1: list(["r1", "r2", "r3"], ['<li id="', '"><input><b>', "</b></li>"]) });
  const before = all("li");
  $<HTMLInputElement>("#r3 input").value = "typed";
  send({ 1: [["u", "r1", { 1: "new" }]] });
  send({ 1: [["u", "r2", { 1: "new" }]] });
  send({ 0: { s: ["<b>x</b>"] }, 1: [["o", ["r3", "r1", "r2"]]] });
  expectSame(all("li"), [before[2], before[0], before[1]]);
  expect($<HTMLInputElement>("#r3 input").value).toBe("typed");
  isRight();
});

it("a field in the second of two rows with one key keeps its element", () => {
  const second = '<li data-key="b"><input name="b" value="a">n</li></ul>';
  send({ s: ["<ul>", second], 0: "" });
  const field = $<HTMLInputElement>("input");
  field.value = "typed";
  send({ 0: { s: ['<li data-key="b">x</li>'] } });
  send({ 0: "" });
  expect($("input")).toBe(field);
  expect(field.value).toBe("typed");
  isRight();
});

it("a select keeps its options when they change places, and rows with the same keys beside it too", () => {
  const options = ['<option data-key="', '">', "</option>"];
  send({ s: ["<ul>", "</ul><select>", "</select>"], 0: list(["a", "b", "c"]), 1: list(["a", "b", "c"], options) });
  const [rows, before] = [all("li"), all("option")];
  $<HTMLSelectElement>("select").value = "b";
  const swap = [["o", ["c", "b", "a"]]];
  send({ 0: swap, 1: swap });
  expectSame(all("li"), [rows[2], rows[1], rows[0]]);
  expectSame(all("option"), [before[2], before[1], before[0]]);
  expect($<HTMLSelectElement>("select").value).toBe("b");
});

describe("what the user chose, and rows beside it", () => {
  const OPTION = ['<option value="', '"', ">", "</option>"];
  const RADIO = ['<label><input type="radio" name="r" value="', '"', ">", "</label>"];
  const choices = (s: string[], mark: string) => ({
    s, d: ["a", "b", "c"].map((k) => ({ 0: k, 1: k === "a" ? { s: [` ${mark}`] } : "", 2: k, _k: k })), m: { idKey: "_k" },
  });
  const pick = (value: string) => {
    const select = $("select") as HTMLSelectElement;
    select.value = value;
    select.dispatchEvent(new Event("change", { bubbles: true }));
    return select;
  };

  it("the option that the user chose goes: the select shows the one that the server marks", () => {
    send({ s: ["<select>", "</select>"], 0: choices(OPTION, "selected") });
    const select = pick("c");
    send({ 0: [["r", "c"]] });
    expect(select.value).toBe("a");
  });

  it("the radio button that the user ticked goes: the one that the server marks is ticked", () => {
    send({ s: ["<form>", "</form>"], 0: choices(RADIO, "checked") });
    ($("[value=c]") as HTMLInputElement).click();
    send({ 0: [["r", "c"]] });
    expect(all("input").map((el) => (el as HTMLInputElement).checked)).toEqual([true, false]);
  });

  it("a message that comes above a select without a name keeps the choice", () => {
    send({ s: ["", "<select>", "</select>"], 0: "", 1: choices(OPTION, "selected") });
    const select = pick("b");
    send({ 0: { s: ["<p>saved</p>"] } });
    expect($("select")).toBe(select);
    expect(select.value).toBe("b");
  });

  it("a row with the same key in another list of the element keeps the field", () => {
    const FIELD = ['<li data-key="', '"><input name="q" value="', '"></li>'];
    send({ s: ["<ul>", "", "</ul>"], 0: { s: [""], d: [] }, 1: list(["a"], FIELD) });
    const field = $("input");
    send({ 0: list(["a"]) });
    isRight();
    expect($("input")).toBe(field);
  });

  it("the first of two lists in a table gets empty: the spaces stay at their place", () => {
    const [ROW, SPACED] = [['<tr data-key="', '"><td>', "</td></tr>"], ['\n  <tr data-key="', '"><td>', "</td></tr>\n"]];
    send({ s: ["<table>", "", "</table>"], 0: list(["a"], ROW), 1: list(["b", "c"], SPACED) });
    send({ 0: [["r", "a"]] });
    isRight();
  });
});

describe("the tick of the user, when its button goes to a different form", () => {
  const FORM = ['<li data-key="', '"><form>', "</form></li>"];
  const button = (k: string, mark = "") => ({ 0: k, 1: k, 2: mark && " checked" });
  const buttons = (...d: any[]) => ({ s: ['<b data-key="', '"><input type="radio" name="r" value="', '"', "></b>"], d, m: { idKey: "0" } });
  const forms = (p: any, q: any) => ({ s: ["<ul>", "</ul>"], 0: { s: FORM, d: [{ 0: "p", 1: p }, { 0: "q", 1: q }], m: { idKey: "0" } } });

  it.each([["checked", "m,y"], ["", "m"]])("both forms show what the server says (its mark there: %j)", (mark, want) => {
    send(forms(buttons(button("x"), button("m", "checked")), buttons(button("y", mark))));
    const x = $("[value=x]") as HTMLInputElement;
    x.click();
    send(forms(buttons(button("m", "checked")), buttons(button("y", mark), button("x"))));
    expect($("[value=x]")).toBe(x);
    expect(all("input").filter((el) => (el as HTMLInputElement).checked).map((el) => (el as HTMLInputElement).value).join()).toBe(want);
  });
});
