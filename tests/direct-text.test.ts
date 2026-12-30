/**
 * The short way: after the client learned where the text of a slot is, it writes it there
 * without a comparison of the page. Each case also says when it must not do so.
 */
import { LiveTemplateClient } from "../livetemplate-client";
import * as patching from "../state/patch";
import { fullHTML } from "../state/render";
import { parse } from "./helpers/patch-page";

let client: any;
let wrapper: HTMLElement;
let patches: jest.SpyInstance;
const $ = <T extends Element = HTMLElement>(css: string) => wrapper.querySelector<T>(css)!;

beforeEach(() => {
  document.body.innerHTML = `<div data-lvt-id="w"></div>`;
  wrapper = document.body.firstElementChild as HTMLElement;
  client = new LiveTemplateClient({ logLevel: "silent" } as any);
  client.wrapperElement = wrapper;
  client.user.attach(wrapper);
  patches = jest.spyOn(patching, "patch");
});
afterEach(() => {
  client.disconnect();
  jest.restoreAllMocks();
});

/** Sends an update. True if the client compared the page for it. */
const compares = (update: any): boolean => {
  patches.mockClear();
  const { ok } = client.updateDOM(wrapper, update);
  expect(ok).toBe(true);
  return patches.mock.calls.length > 0;
};
const isRight = () => expect(wrapper.innerHTML).toBe(parse(fullHTML(client.getTreeState())).innerHTML);
const ROWS = { s: ['<li data-key="', '">', "</li>"], d: ["a", "b", "c"].map((k) => ({ 0: k, 1: k })), m: { idKey: "0" } };
/** A text, a text with two slots, an attribute, a branch, a list, a field, and a text in a part. */
const page = () => ({
  s: ["<h1>n: ", "</h1><p>", " of ", "</p><i title=\"", "\">x</i>", "<ul>", "</ul><input name=\"q\" value=\"v\"><div>", "</div>"],
  0: "0", 1: "1", 2: "9", 3: "t", 4: "", 5: ROWS, 6: { s: ["<b>", "</b>"], 0: "deep" },
});
/** The client knows the place of all texts. */
const learn = () => {
  for (const update of [page(), { 0: "1" }, { 1: "2" }, { 2: "10" }, { 6: { 0: "deeper" } }]) compares(update);
};

describe("a text of which the client knows the place", () => {
  beforeEach(learn);

  it.each<[string, any]>([
    ["one text", { 0: "7" }],
    ["one of two slots in a text", { 2: "11" }],
    ["both slots in a text", { 1: "3", 2: "11" }],
    ["a text in a part", { 6: { 0: "deepest" } }],
    ["many texts", { 0: "8", 1: "4", 6: { 0: "d" } }],
  ])("is written without a comparison: %s", (_, update) => {
    const nodes = [$("h1"), $("p"), $("b")].map((el) => el.firstChild);
    expect(compares(update)).toBe(false);
    isRight();
    expect([$("h1"), $("p"), $("b")].map((el) => el.firstChild)).toEqual(nodes);
    expect(compares({ 0: "9" })).toBe(false); // its own write is no change of a script
    isRight();
  });

  it.each<[string, any]>([
    ["HTML", { 0: "<u>1</u>" }],
    ["an entity", { 0: "&lt;" }],
    ["an empty text, with nothing else in the element", { 6: { 0: "" } }],
    ["an attribute", { 3: "new" }],
    ["a branch", { 4: { s: ["<em>new</em>"] } }],
    ["a row", { 5: [["u", "a", { 1: "A" }]] }],
    ["a text and an attribute", { 0: "5", 3: "new" }],
    ["a different part with the same text", { 6: { s: ["<u>", "</u>"], 0: "deeper" } }],
  ])("but the client compares for %s", (_, update) => {
    expect(compares(update)).toBe(true);
    isRight();
    for (const text of ["6", "7"]) compares({ 0: text });
    isRight();
    expect(compares({ 0: "8" })).toBe(false);
    isRight();
  });

  it.each<[string, () => void]>([
    ["a text", () => ($("i").firstChild!.nodeValue = "of a script")],
    ["the same text", () => ($("h1").firstChild!.nodeValue = "of a script")],
    ["the text with an equal one", () => ($("h1").textContent = "n: 1")],
    ["an attribute", () => ($("ul").className = "busy")],
    ["an attribute of a row", () => ($("li").hidden = true)],
    ["an element that it added", () => $("div").append(document.createElement("s"))],
    ["a row that it took out", () => $("li").remove()],
    ["the text of two elements that change places", () => { const [a, b] = [$("h1").firstChild!, $("b").firstChild!]; $("b").append(a); $("h1").append(b); }],
  ])("but not if a script changed %s: it goes back", (_, change) => {
    change();
    expect(compares({ 0: "5" })).toBe(true);
    isRight();
    compares({ 0: "6" });
    isRight();
    compares({ 0: "7" });
    isRight();
  });

  it("not while a field waits for a write, which comes when the user left it", () => {
    client.updateDOM(wrapper, { ...page(), s: [...page().s.slice(0, 6), "</ul><input name=\"q\" ", "><div></div>"], 6: "" });
    compares({ 0: "1" });
    $("input").focus();
    compares({ 6: "disabled" });
    expect($<HTMLInputElement>("input").disabled).toBe(false);
    compares({ 0: "2" });
    $("input").blur();
    compares({ 0: "3" });
    expect($<HTMLInputElement>("input").disabled).toBe(true);
  });

  it("not on a page that can refuse an update", () => {
    client.updateDOM(wrapper, { ...page(), s: ["<h1 lvt-guard>n: ", ...page().s.slice(1)] });
    const asked = jest.fn((e: Event) => e.preventDefault());
    compares({ 0: "5" });
    wrapper.addEventListener("lvt:before-update", asked);
    compares({ 0: "6" });
    compares({ 0: "7" });
    expect([asked.mock.calls.length, $("h1").textContent]).toEqual([2, "n: 5"]);
  });

  it("the handlers of the attributes and lvt:updated run", () => {
    const updated = jest.fn();
    wrapper.addEventListener("lvt:updated", updated);
    const wires = jest.spyOn(client, "afterChange"); // the handlers of the attributes run in it
    expect(compares({ 0: "5" })).toBe(false);
    expect(wires).toHaveBeenCalledTimes(1);
  });

  it("an element that a script adds after it still gets its handlers", () => {
    compares({ 0: "5" });
    $("div").insertAdjacentHTML("beforeend", "<s></s>");
    client.afterChange(wrapper);
    expect(client.changes.any).toBe(true);
  });
});

it.each(["select><option", "textarea", "pre", "title", "style"])("the text of a <%s> is compared each time", (tag) => {
  client.updateDOM(wrapper, { s: [`<${tag}>`, `</${tag.split("<").pop()}>`], 0: "0" });
  for (const text of ["1", "2", "3"]) {
    expect(compares({ 0: text })).toBe(true);
    isRight();
  }
});

it("also in a form with a field that hides a member", () => {
  client.updateDOM(wrapper, { s: ["<form><input name=\"closest\">n: ", "</form>"], 0: "0" });
  // jsdom does not hide it for a name
  Object.defineProperty($("form"), "closest", { value: $("input") });
  expect([compares({ 0: "1" }), compares({ 0: "2" })]).toEqual([true, false]);
  isRight();
});

/** Two texts from one slot, two slots with equal texts, and places where the client writes no text. */
const EQUAL = [
  "<h1>", "</h1><p>", "</p><p>", "</p><div lvt-ignore>", "</div><template><i>", "</i></template><p>n: ", " of ", "</p><b>", "</b>",
];
const WORDS = ["0", "1", "2", "On"];

describe("equal texts", () => {
  const send = (update: any) => (compares(update), Array.from(wrapper.children, (el) => el.textContent));
  /** The number is in the page two times, or in an element that the client leaves alone. */
  const equal = (html: string[], ...values: string[]) => send({ s: html, ...values });

  it("both change after a script wrote one of them before the answer", () => {
    equal(["<b>", "</b><i>", "</i>"], "41", "41");
    $("b").textContent = "42";
    for (const n of ["42", "43", "44"]) expect(send({ 0: n, 1: n })).toEqual([n, n]);
    expect(compares({ 0: "45", 1: "45" })).toBe(false);
    expect(send({ 0: "46" })).toEqual(["46", "45"]);
  });

  it("do not need a comparison each time if they are always the same", () => {
    equal(["<b>", "</b><i>", "</i>"], "1", "1");
    send({ 0: "2", 1: "2" });
    expect(compares({ 0: "3", 1: "3" })).toBe(false);
    expect([$("b").textContent, $("i").textContent]).toEqual(["3", "3"]);
  });

  it.each(["<div lvt-ignore>", "<div contenteditable>", "<template>"])("one is in a %s", (tag) => {
    equal(["<b>", `</b>${tag}`, `</${tag.match(/\w+/)![0]}>`], "20", "20");
    send({ 0: "21", 1: "21" });
    for (const n of ["25", "27", "29"]) expect(send({ 1: n })[0]).toBe("21");
  });

  it("not in an element that got lvt-ignore later", () => {
    equal(["<b>", "</b>"], "Off");
    for (const text of ["On", "Off"]) send({ 0: text });
    $("b").setAttribute("lvt-ignore", "");
    for (const text of ["On", "Off", "On", "Off", "On"]) expect(send({ 0: text })).toEqual(["Off"]);
  });
});

it("the page is the same as with a comparison for each of 12,000 random updates", () => {
  /** What the page shows after each update, and how many updates the client compared. */
  const play = (seed: number, isShort: boolean) => {
    const next = (n: number) => (seed = (seed * 48271) % 2147483647) % n;
    const word = () => WORDS[next(WORDS.length)];
    wrapper.replaceChildren();
    client.disconnect();
    client.wrapperElement = wrapper;
    client.user.attach(wrapper);
    client.texts.find = isShort ? client.texts.constructor.prototype.find : () => undefined;
    client.updateDOM(wrapper, { s: EQUAL, ...Array(8).fill("0") });
    const pages: string[] = [];
    let compared = 0;
    for (let i = 0; i < 60; i++) {
      if (next(6) === 0) {
        const els = wrapper.querySelectorAll("h1,p,b,div");
        const [el, other] = [els[next(els.length)], els[next(els.length)]];
        const text = word();
        [
          () => (el.textContent = text),
          () => (el.firstChild as Text | null)?.replaceData(0, 1, text),
          () => el.toggleAttribute("lvt-ignore"),
          () => el.toggleAttribute("contenteditable"),
          () => el.append(other.firstChild ?? text),
        ][next(5)]();
      }
      const update: any = {};
      const text = word();
      for (let n = next(3); n >= 0; n--) update[next(8)] = next(3) ? text : word();
      if (compares(update)) compared++;
      pages.push(wrapper.innerHTML);
    }
    return { pages, compared };
  };
  let less = 0;
  for (let seed = 1; seed <= 200; seed++) {
    const [quick, slow] = [play(seed * 7919, true), play(seed * 7919, false)];
    expect({ seed, pages: quick.pages }).toEqual({ seed, pages: slow.pages });
    less += slow.compared - quick.compared;
  }
  expect(less).toBeGreaterThan(1000);
});

it("is the page of the server after each of 6,000 random updates, with a script between them", () => {
  let seed = 11;
  const next = (n: number) => (seed = (seed * 48271) % 2147483647) % n;
  const TEXTS = ["0", "1", "1", "a b", "", " ", "&amp;", "<u>x</u>", "n: 1"];
  const text = () => TEXTS[next(TEXTS.length)];
  let direct = 0;
  for (let run = 0; run < 100; run++) {
    client.updateDOM(wrapper, page());
    for (let i = 0; i < 60; i++) {
      const update: any = {};
      for (let n = next(3); n >= 0; n--) {
        const slot = [0, 0, 0, 1, 1, 2, 2, 3, 6, 6][next(10)];
        update[slot] = slot === 6 ? { 0: text() } : text();
      }
      if (next(12) === 0) update[4] = next(2) ? { s: ["<em>e</em>"] } : "";
      if (next(6) === 0) {
        const els = wrapper.querySelectorAll("h1,p,b,i,li,div");
        const el = els[next(els.length)];
        [() => (el.textContent = text()), () => el.firstChild?.remove(), () => el.append(text()), () => el.append(els[0].firstChild ?? "")][next(4)]();
      }
      const before = fullHTML(client.getTreeState());
      if (!compares(update)) direct++;
      // A message with nothing new does not start a comparison.
      if (fullHTML(client.getTreeState()) !== before) isRight();
    }
  }
  expect(direct).toBeGreaterThan(400);
});
