/**
 * The rows of a list in the page: Render leaves out the ones that stay, and Patch
 * finds them. The page is the server's after each update, and each row keeps its element.
 */
import { openPopovers } from "./helpers/open-popovers";
import { LiveTemplateClient } from "../livetemplate-client";
import { noteRows } from "../state/note-rows";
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

/**
 * Core knows such a row by a hash of its content, and says "take one away, add an equal one".
 * The user sees something else: a line in the middle got a text. The element of each line
 * holds what the user typed, so it must stay in its line.
 */
describe("a list without a key", () => {
  const LINE = ['<li><input name="note" value="', '"></li>'];
  const hash = (text: string) => [...text].reduce((h, c) => (h * 31 + c.charCodeAt(0)) >>> 0, 7).toString(16).padStart(12, "0");
  const lines = (texts: string[]) => {
    const seen = new Map<string, number>();
    return texts.map((text) => {
      const n = (seen.get(text) ?? 0) + 1;
      seen.set(text, n);
      return { 0: text, _k: hash(text) + (n > 1 ? `-${n}` : "") };
    });
  };
  /** As core does it: the keys that go, those that come, and then the sequence. */
  const ops = (before: string[], now: string[]) => {
    const [a, b] = [lines(before), lines(now)].map((rows) => new Map(rows.map((r) => [r._k, r])));
    return [
      ...[...a.keys()].filter((k) => !b.has(k)).map((k) => ["r", k]),
      ["a", [...b.values()].filter((r) => !a.has(r._k))],
      ["o", [...b.keys()]],
    ].filter(([, rows]) => (rows as unknown[]).length > 0);
  };
  /** The place before the update of each line that is there now. "-" is a new element. A line that changes keeps its own. */
  const placesAfter = (before: string[], now: string[]) => {
    send({ s: ["<ul>", "</ul>"], 0: { s: LINE, d: lines(before), m: { idKey: "_k" } } });
    const els = all("li");
    send({ 0: ops(before, now) });
    expect(all("input").map((el) => el.getAttribute("value"))).toEqual(now);
    return all("li").map((el) => (els.includes(el) ? els.indexOf(el) : "-")).join(" ");
  };

  it.each<[string, string, string, string]>([
    ["a blank line gets a text", "Anna,,", "Anna,Bob,", "0 1 2"],
    ["one of three blank lines gets a text", "Anna,,,", "Anna,Bob,,", "0 1 2 3"],
    ["the first line gets empty", "Anna,,,", ",,,", "0 1 2 3"],
    ["a line comes before equal ones", ",,", "Anna,,,", "- 0 1 2"],
    ["a line comes after equal ones", ",,", ",,,Anna", "0 1 2 -"],
    ["the first line goes", "Anna,,,Bob", ",,Bob", "1 2 3"],
    ["a line between two pairs changes", "a,a,b,c,c", "a,a,x,c,c", "0 1 2 3 4"],
    ["two lines change, with a line between them that is there one time", "a,,b,,c", "x,,b,,y", "0 1 2 3 4"],
    ["lines change places", "a,b,c,d", "d,b,a,c", "3 1 0 2"],
    ["lines change places, and two of them are equal", "a,,b,,c", "c,,b,,a", "4 1 2 3 0"],
    ["all lines are other ones", "a,b", "c,d,e", "0 1 -"],
  ])("%s", (_, before, now, places) => {
    expect(placesAfter(before.split(","), now.split(","))).toBe(places);
  });

  it("the user's text, tick and focus stay in their line when another blank line gets a text", () => {
    placesAfter(["Anna", "", ""], ["Anna", "", ""]);
    const mine = all("input")[2] as HTMLInputElement;
    mine.focus();
    mine.value = "mine";
    mine.dispatchEvent(new Event("input", { bubbles: true }));
    send({ 0: ops(["Anna", "", ""], ["Anna", "Bob", ""]) });
    const texts = () => all("input").map((el) => (el as HTMLInputElement).value);
    expect([texts(), document.activeElement]).toEqual([["Anna", "Bob", "mine"], mine]);
    send({ 0: ops(["Anna", "Bob", ""], ["Eve", "Bob", ""]) });
    expect([texts(), document.activeElement]).toEqual([["Eve", "Bob", "mine"], mine]);
  });

  /**
   * Rows as "id:title" without a key. "*" is the row in which the user types "Hel". Its form saves by itself
   * before its answer brings the new rows. "own": the user pressed Save. "push": the rows come before the answer. "not": no save yet.
   */
  describe.each(["no key", "data-key", "id", "in an {{if}}"])("each row has a form with the id of its record, %s", (kind) => {
    const isKeyed = kind === "data-key" || kind === "id";
    const isInIf = kind === "in an {{if}}";
    const FORM = ['<form><input type="hidden" name="id" value="', '"><input name="title" value="', '"></form></li>'];
    const page = (text: string) => ({
      s: ["<ul>", "</ul>"],
      0: {
        s: isInIf ? ["", ""] : isKeyed ? [`<li ${kind}="`, `">${FORM[0]}`, FORM[1], FORM[2]] : [`<li>${FORM[0]}`, FORM[1], FORM[2]],
        d: text.split(",").map((row) => {
          const [id, title] = row.replace("*", "").split(":");
          const _k = isKeyed ? id : hash(row.replace("*", ""));
          return isInIf ? { 0: { s: [`<li>${FORM[0]}`, FORM[1], FORM[2]], 0: id, 1: title }, _k } : isKeyed ? { 0: id, 1: id, 2: title, _k } : { 0: id, 1: title, _k };
        }),
        m: { idKey: "_k" },
      },
    });
    const ids = () => all('[name="id"]').map((el) => el.getAttribute("value")).join();
    const type = (el: HTMLInputElement, text: string) => {
      el.value += text;
      el.dispatchEvent(new Event("input", { bubbles: true }));
    };
    /** Gives the id of the record in which the user goes on. "new": his row is gone. */
    const goesTo = (before: string, now: string, save: "auto" | "own" | "own push" | "push" | "later" | "not" = "auto") => {
      send(page(before));
      const mine = all('[name="title"]')[before.split(",").findIndex((row) => row.includes("*"))] as HTMLInputElement;
      mine.focus();
      type(mine, "Hel");
      Object.defineProperty(client.actions, "newest", { value: save === "not" ? 0 : 1 });
      if (save !== "not") client.user.saveStarts({ n: 1, automatic: !save.startsWith("own") }, { title: mine.value }, { element: mine.form, event: "submit" });
      type(mine, "l");
      const action = { n: 1, automatic: !save.startsWith("own") };
      const answer = { from: action, ended: [{ ...action, over: "socket" as const, data: {}, result: "accepted" as const }] };
      if (save === "later") client.updateInTurn(wrapper, page(before), answer);
      client.updateInTurn(wrapper, page(now), save === "auto" || save === "own" ? answer : { from: "push" });
      expect(ids()).toBe(now.split(",").map((row) => row.split(":")[0]).join());
      return mine.isConnected ? `${(mine.form!.elements.namedItem("id") as HTMLInputElement).value}:${mine.value}` : "new";
    };

    it.each<[string, string, string, string, ("own" | "own push" | "push" | "later" | "not")?]>([
      ["the first record gets its id, and a new empty row comes", ":*", "7:Hel,:", "7:Hell"],
      ["the same after other rows", "1:one,:*", "1:one,7:Hel,:", "7:Hell"],
      ["the empty row is the first one", ":*,1:one", ":,1:one,7:Hel", "7:Hell"],
      ["the server changes the spaces and the case, and one more row comes", "1:one,:*", "1:one,8:y,7:HEL ,:", "7:Hell"],
      ["the app stores a different text", "1:one,:*", "1:one,7:x,:", "7:Hell"],
      ["the app stores a different text, and one more row comes", "1:one,:*", "1:one,8:y,7:x,:", ":Hell"],
      ["two new rows show the text", "1:one,:*", "1:one,7:Hel,8:Hel,:", ":Hell"],
      ["the row comes some time after the answer", "1:one,:*", "1:one,7:Hel,:", "7:Hell", "later"],
      ["no new empty row comes", "1:one,:*", "1:one,7:Hel", "7:Hell"],
      ["and the server gives the text a different form", ":*", "7:x", "7:Hell"],
      ["a row of a different person comes, and nothing went out yet", "1:one,:*", "1:one,9:Hel,:", ":Hell", "not"],
      ["a row of a different person comes, and the server did not answer yet", "1:one,:*", "1:one,9:nine,:", ":Hell", "push"],
      // These messages are the same as when the app stores "nine" for the text of the user. No rule can tell them apart.
      ["a row of a different person comes after the answer to the save", "1:one,:*", "1:one,9:nine,:", ":Hell", "later"],
      ["a row with the same text comes before his save, and the user has an id", "1:one*,2:two", "9:oneHel,1:oneHel,2:two", "1:oneHell"],
      ["the user pressed Save, and then he types in the next empty row", "1:one,:*", "1:one,7:Hel,:", ":Hell", "own"],
      ["the same, and the rows come before the answer", "1:one,:*", "1:one,7:Hel,:", ":Hell", "own push"],
      ["a new row comes before the one that he edits", "1:one*,2:two", "9:nine,1:oneHel,2:two", "1:oneHell"],
      ["his row goes, and the next one is empty", "1:one*,2:two", "2:two,:", "new"],
      ["his row goes, and the one after it changes", "1:one*,2:two", "2:TWO", "new"],
    ])("%s", (...[, before, now, record, save]) => {
      expect(goesTo(before, now, save)).toBe(record);
    });
  });

  it("a form outside of a list keeps its element when the first save gives it a data-key, but not after a click on Edit", () => {
    const page = (id: string) => ({ s: ['<form data-key="', '"><input type="hidden" name="id" value="', '"><input name="title"></form>'], 0: id, 1: id });
    for (const automatic of [true, false]) {
      client.resetSessionState();
      wrapper.innerHTML = "";
      send(page(""));
      const mine = $<HTMLInputElement>('[name="title"]');
      mine.value = "Hel";
      mine.dispatchEvent(new Event("input", { bubbles: true }));
      client.user.saveStarts({ n: 1, automatic: true }, { title: "Hel" }, { element: mine.form, event: "submit" });
      client.updateInTurn(wrapper, page("7"), { from: automatic ? "push" : { n: 2, automatic } });
      expect([mine.isConnected, $("form").dataset.key]).toEqual([automatic, "7"]);
    }
  });

  it.each<[string, string, string, string[], string[], boolean]>([
    ["stays with its key, also if a new row shows the same text", "data-key", "", ["1:one"], ["1:oneHel", "9:oneHel"], true],
    ["stays with its id, also if a new row shows the same text", "id", "", ["1:one"], ["1:oneHel", "9:oneHel"], true],
    ["does not go to one of two new rows, if nothing says which one is its record", "data-key", "", ["1:one", ":"], ["1:one", "8:y", "7:x"], false],
    ["stays if a different hidden id changes, such as list_id", "class", "list_id", ["1:one", "3:two"], ["1:one", "4:twoHel"], true],
  ])("the row of the user %s", (_, key, hidden, before, now, isSame) => {
    const page = (rows: string[]) => {
      const d = rows.map((row) => row.split(":")).map(([id, title]) => ({ 0: id, 1: hidden && id, 2: title, _k: key === "class" ? hash(id + title) : id }));
      return { s: ["<ul>", "</ul>"], 0: { s: [`<li ${key}="`, `"><form><input type="hidden" name="${hidden || "x"}" value="`, '"><input name="title" value="', '"></form></li>'], d, m: { idKey: "_k" } } };
    };
    send(page(before));
    const mine = all('[name="title"]').pop() as HTMLInputElement;
    mine.value += "Hel";
    mine.dispatchEvent(new Event("input", { bubbles: true }));
    client.user.saveStarts({ n: 1, automatic: true }, { title: mine.value }, { element: mine.form, event: "submit" });
    send(page(now));
    expect(mine.isConnected).toBe(isSame);
    if (isSame) expect(all('[name="title"]')[before.length - 1]).toBe(mine);
  });

  it("the rows are known after the first tree, also if a script moves them before the first update", () => {
    const texts = ["a", "", "", "b"];
    send({ s: ["<ul>", "</ul>"], 0: { s: LINE, d: lines(texts), m: { idKey: "_k" } } });
    noteRows(wrapper, client.shown.tree, client.memory);
    const els = all("li");
    $("ul").append(els[1]);
    els[2].before(els[3]);
    send({ 0: ops(texts, ["a", "", "", "b", "c"]) });
    expect(all("li").slice(0, 4)).toEqual(els);
    isRight();
  });

  it("each line keeps its place in 300 random lists", () => {
    let seed = 5;
    const next = (n: number) => (seed = (seed * 48271) % 2147483647) % n;
    for (let run = 0; run < 300; run++) {
      const before = Array.from({ length: 2 + next(8) }, () => ["", "", "a", "b", "c"][next(5)]);
      const at = next(before.length);
      const now = before.map((text, i) => (i === at ? "new" : text));
      expect(placesAfter(before, now)).toBe(before.map((_, i) => i).join(" "));
      wrapper.innerHTML = "";
    }
  });
});

/**
 * The first update after a script moved rows. The rows are known (`noteRows`), or the client
 * finds them by their key. Each row keeps its element, and the page is the one of the server.
 */
describe.each([
  ["directly in the element", ["<h1>", "</h1><ul>", "</ul>"], LI],
  ["with texts between them", ["<h1>", "</h1><ul>\n", "\n</ul>"], ['\n  <li data-key="', '">', "</li>"]],
  ["beside an element", ["<h1>", "</h1><ul><li>head</li>", "</ul>"], LI],
])("after a script moved rows, %s", (_, s, statics) => {
  it.each([true, false])("the page is right in 400 random lists, with noted rows: %s", (isNoted) => {
    let seed = 3;
    const next = (n: number) => (seed = (seed * 48271) % 2147483647) % n;
    for (let run = 0; run < 400; run++) {
      wrapper.innerHTML = "";
      const names = Array.from({ length: 2 + next(9) }, (_, i) => `k${i}`);
      send({ s, 0: "1", 1: list(names, statics) });
      if (isNoted) noteRows(wrapper, client.shown.tree, client.memory);
      const byKey = new Map(all("li[data-key]").map((el) => [el.getAttribute("data-key"), el]));
      const ul = $("ul");
      let isCopy = false;
      for (let n = next(4); n >= 0; n--) {
        const els = all("li[data-key]");
        const el = els[next(els.length)];
        const place = ul.childNodes[next(ul.childNodes.length + 1)] ?? null;
        const what = next(12);
        if (what === 0 && els.length > 1) el.remove(), byKey.delete(el.getAttribute("data-key"));
        else if (what === 1) ul.insertBefore(document.createElement("li"), place);
        else if (what === 2) ul.insertBefore(el.cloneNode(true), place), (isCopy = true);
        else if (what === 3) ul.insertBefore(document.createTextNode("x"), place);
        else ul.insertBefore(el, place);
      }
      const other = names.slice().sort(() => next(3) - 1);
      const change = ([
        [["a", [row("new")]]], [["r", names[0]]], [["o", other]], [["p", [row("new")]], ["r", names[1]]], [["u", names[0], { 1: "text" }], ["o", other]],
      ] as any[][])[next(5)];
      // An order that is the same is no change, so the order of the script would stay.
      if (change.length === 1 && change[0][0] === "o") change.push(["a", [row("new")]]);
      if (next(2)) send({ 0: "2" });
      send({ 1: change[1]?.[0] === "o" ? [...change, ["a", [row("new")]]] : change });
      isRight();
      if (!isCopy) for (const el of all("li[data-key]")) expect(byKey.get(el.getAttribute("data-key")) ?? el).toBe(el);
    }
  });
});
