/**
 * What a page script did beside the client, and what is left of it after the next update.
 * The rule: an update puts the page of the server back. Only a row stays as the script left
 * it if its list says itself which rows changed, and if its rows are known by a data-key,
 * with no list in them and no text between them. The released client did the same.
 */
import { Plan } from "../state/patch-plan";
import { LiveTemplateClient } from "../livetemplate-client";
import { Changes } from "../state/changes";
import { installFetchStub, installMockWebSocket, mockSockets } from "./helpers/mock-connect";
import { diff, random } from "./helpers/random-page";

let client: any;
let wrapper: HTMLElement;
const $ = <T extends Element = HTMLElement>(css: string) => wrapper.querySelector<T>(css)!;

beforeEach(() => {
  document.body.innerHTML = `<div data-lvt-id="w"></div>`;
  wrapper = document.body.firstElementChild as HTMLElement;
  client = new LiveTemplateClient({ logLevel: "silent" } as any);
  client.wrapperElement = wrapper;
  client.user.attach(wrapper);
});
afterEach(() => client.disconnect());

const send = (update: any) => client.updateDOM(wrapper, update);

/** A number, a list with keys, and a number after it. The list is directly in the page. */
const ROW = ['<li data-key="', '"><b>', "</b><button>Add</button></li>"];
const row = (key: string, text = key) => ({ 0: key, 1: text });
const page = (statics = ["<p>", "</p><ul>", "</ul>"]) => ({
  s: statics,
  0: "1",
  1: { s: ROW, d: ["a", "b"].map((key) => row(key)), m: { idKey: "0" } },
});
const A = '[data-key="a"]';

describe("what a script changed in a row with a key", () => {
  it.each<[string, () => void, () => unknown, unknown]>([
    ["the text of a button", () => ($(`${A} button`).textContent = "Adding..."), () => $(`${A} button`).textContent, "Add"],
    ["the data of a text", () => ($(`${A} b`).firstChild!.nodeValue = "€ 1"), () => $(`${A} b`).textContent, "a"],
    ["the attribute hidden", () => $(A).toggleAttribute("hidden"), () => $(A).hasAttribute("hidden"), false],
    ["a class deep in it", () => ($(`${A} button`).className = "busy"), () => $(`${A} button`).className, ""],
    ["a new element", () => $(A).append(document.createElement("i")), () => $(`${A} i`), null],
  ])("goes back when something else on the page changes: %s", (_, change, now, before) => {
    send(page());
    change();
    send({ 0: "2" });
    expect(now()).toEqual(before);
  });

  it("stays, as a translated text does, while only other rows of its list come, go or change", () => {
    send(page());
    $(`${A} b`).innerHTML = "<font>uno</font>";
    const updates = [[["a", [row("c")]]], [["u", "b", { 1: "new" }]], [["r", "b"]], [["o", ["c", "a"]]]];
    for (const ops of updates) {
      send({ 1: ops });
      expect($(`${A} b`).textContent).toBe("uno");
    }
    // The client did not forget it.
    send({ 0: "2" });
    expect($(`${A} b`).innerHTML).toBe("a");
  });

  it("goes back when the row itself changes", () => {
    send(page());
    $(`${A} button`).textContent = "Adding...";
    send({ 1: [["u", "a", { 1: "new" }]] });
    expect($(A).textContent).toBe("newAdd");
  });

  it("goes back when a list changes that is not directly in the page", () => {
    const inside = { s: ["<ul>", "</ul>"], 0: page()[1] };
    send({ s: ["", ""], 0: inside });
    $(`${A} button`).textContent = "Adding...";
    send({ 0: { 0: [["a", [row("c")]]] } });
    expect($(`${A} button`).textContent).toBe("Add");
  });

  it("a script that formats after each update always gets the text of the server", () => {
    const got: string[] = [];
    for (const update of [page(), { 0: "2" }, { 0: "3" }]) {
      send(update);
      const price = $(`${A} b`);
      got.push(price.textContent!);
      price.textContent = `€ ${price.textContent}`;
    }
    expect(got).toEqual(["a", "a", "a"]);
  });

  // A board: a script moves a card into a column that was empty.
  it("goes back in a column whose template has a text for no cards", () => {
    const none = { s: ["<i>none</i>"] };
    const cards = { s: ["", ""], 0: { s: ['<b id="', '"></b>'], d: [{ 0: "card" }], m: { idKey: "0" } } };
    const column = (key: string, content: any) => ({ 0: key, 1: content });
    send({
      s: ["<p>", "</p>", ""],
      0: "1",
      1: { s: ['<div data-key="', '">', "</div>"], d: [column("l", cards), column("r", none)], m: { idKey: "0" } },
    });
    const card = $("#card");
    $('[data-key="r"]').replaceChildren(card);
    send({ 0: "2" });
    expect($('[data-key="l"]').contains(card)).toBe(true);
    expect($('[data-key="r"]').innerHTML).toBe("<i>none</i>");
  });
});

describe("a row that the update moves or leaves alone, in a list that is not known by its data-key", () => {
  const KINDS: [string, string[], string, (key: string) => object][] = [
    ["an id", ['<li id="', '"><button>Up</button></li>'], "0", (k) => ({ 0: k })],
    ["an id before a different data-key", ['<li id="row-', '" data-key="', '"><button>Up</button></li>'], "1", (k) => ({ 0: k, 1: k })],
    ["a comma after each row", ['<li data-key="', '"><button>Up</button></li>, '], "0", (k) => ({ 0: k })],
    ["no key", ["<li>", "<button>Up</button></li>"], "_k", (k) => ({ 0: k, _k: `00000000000${k}` })],
  ];
  const key = (k: string, idKey: string) => (idKey === "_k" ? `00000000000${k}` : k);

  it.each(KINDS)("%s: the button that says Moving... goes back", (_, s, idKey, make) => {
    const d = ["a", "b", "c"].map(make);
    for (const ops of [[["o", ["b", "a", "c"].map((k) => key(k, idKey))]], [["a", [make("d")]]], [["r", key("c", idKey)]]]) {
      send({ s: ["<ul>", "</ul>"], 0: { s, d, m: { idKey } } });
      const button = wrapper.querySelectorAll("button")[1];
      button.textContent = "Moving...";
      send({ 0: ops });
      expect([button.isConnected, button.textContent]).toEqual([true, "Up"]);
    }
  });

  it("a data-key with an equal id before it is a data-key", () => {
    const s = ['<li id="', '" data-key="', '"><button>Up</button></li>'];
    const twice = (k: string) => ({ 0: k, 1: k });
    send({ s: ["<ul>", "</ul>"], 0: { s, d: ["a", "b"].map(twice), m: { idKey: "1" } } });
    $("button").textContent = "Moving...";
    send({ 0: [["a", [twice("c")]]] });
    expect($("button").textContent).toBe("Moving...");
  });
});

/** The owner decided it: the order of the server comes back only when the server adds, removes or moves a row. */
describe("a table that a script sorted", () => {
  const rowsNow = () => Array.from(wrapper.querySelectorAll("li"), (el) => el.textContent).join(" ");
  const sort = (...order: number[]) => {
    const list = $("li").parentNode!;
    const els = Array.from(wrapper.querySelectorAll("li"));
    list.append(...order.map((i) => els[i]));
  };
  const item = (key: string, text = key) => ({ 0: key, 1: text });
  const KINDS: [string, string[], (row: { 0: string; 1: string }) => object, string][] = [
    ["a data-key", ['<li data-key="', '">', "</li>\n"], (r) => r, "0"],
    ["an id", ['\n<li id="', '">', "</li>"], (r) => r, "0"],
  ];
  const abc = () => ["a", "b", "c"].map((k) => item(k));

  describe.each(KINDS)("with %s", (_, s, make, idKey) => {
    const inPage = (list: any) => ({ s: ["<p>", "</p><ul><li>head</li>", "</ul>"], 0: "1", 1: list });
    const inBranch = (list: any) => ({ s: ["<p>", "</p>", ""], 0: "1", 1: { s: ["<ul><li>head</li>", "</ul>"], 0: list } });

    it.each<[string, (list: any) => any, (ops: any) => any]>([
      ["in the page", inPage, (ops) => ({ 1: ops })],
      ["in a branch", inBranch, (ops) => ({ 1: { 0: ops } })],
    ])("%s: stays sorted while only values change", (_place, page, change) => {
      for (const isKnown of [false, true]) {
        send(page({ s, d: abc().map(make), m: { idKey } }));
        if (isKnown) send(change([["o", ["b", "a", "c"]]]));
        const start = isKnown ? "b a c" : "a b c";
        expect(rowsNow()).toBe(`head ${start}`);
        sort(3, 2, 1);
        const sorted = start.split(" ").reverse().join(" ");
        const els = Array.from(wrapper.querySelectorAll("li"));
        send({ 0: "2" });
        expect(rowsNow()).toBe(`head ${sorted}`);
        send(change([["u", "a", { 1: "A" }]]));
        send({ 0: "3" });
        send(change([["u", "c", { 1: "C" }], ["u", "b", { 1: "B" }]]));
        expect(rowsNow()).toBe(`head ${sorted.toUpperCase()}`);
        expect(Array.from(wrapper.querySelectorAll("li"))).toEqual(els);
        send(change([["a", [make(item("d"))]]]));
        expect(rowsNow()).toBe(`head ${start.toUpperCase()} d`);
        sort(4, 3, 2, 1);
        send(change([["r", "d"]]));
        expect(rowsNow()).toBe(`head ${start.toUpperCase()}`);
        sort(3, 2, 1);
        send(change([["o", ["a", "c", "b"]]]));
        expect(rowsNow()).toBe("head A C B");
        wrapper.innerHTML = "";
      }
    });
  });

  it("gets the order of the server if a script took a row out too", () => {
    send(page());
    sort(1, 0);
    $(A).remove();
    send({ 0: "2" });
    expect(rowsNow()).toBe("aAdd bAdd");
  });

  it("gets the order that a listener of lvt:before-update gave to the new rows", () => {
    send({ s: ["<p>", "</p><ul lvt-guard>", "</ul>"], 0: "1", 1: page()[1] });
    wrapper.addEventListener("lvt:before-update", (e: any) => e.detail.to.append(e.detail.to.firstElementChild));
    for (const text of ["new", "newer"]) {
      send({ 1: [["u", "a", { 1: text }]] });
      expect(rowsNow()).toBe(`bAdd ${text}Add`);
    }
  });

  it("gets the order of the server after an update that the page refused", () => {
    send({ s: ["<p>", "</p><ul lvt-guard>", "</ul>"], 0: "1", 1: page()[1] });
    send({ 1: [["u", "a", { 1: "a" }]] });
    const refuse = (e: Event) => e.preventDefault();
    wrapper.addEventListener("lvt:before-update", refuse);
    send({ 1: [["o", ["b", "a"]]] });
    wrapper.removeEventListener("lvt:before-update", refuse);
    sort(0, 1);
    send({ 0: "2" });
    expect(rowsNow()).toBe("bAdd aAdd");
  });
});

describe("a cell that the user edits in place", () => {
  const KINDS: [string, string[], string][] = [
    ["a data-key", ['<li data-key="', '"><b contenteditable="true">12.50</b></li>'], "0"],
    ["an id", ['<li id="', '"><b contenteditable="true">12.50</b></li>'], "0"],
  ];
  it.each(KINDS)("shows the text of the server after the user left it, if the app refuses the new one: %s", (_, s, idKey) => {
    // jsdom does not know contenteditable
    Object.defineProperty(HTMLElement.prototype, "isContentEditable", { configurable: true, get() { return !!this.closest("[contenteditable]"); } });
    try {
      send({ s: ["<p>", "</p><ul>", "</ul>"], 0: "1", 1: { s, d: [{ 0: "a" }, { 0: "b" }], m: { idKey } } });
      const cell = $("b");
      cell.tabIndex = 0;
      send({ 0: "2" });
      cell.focus();
      cell.firstChild!.nodeValue = "abc";
      send({ 0: "3" });
      send({ 0: "4" });
      expect(cell.textContent).toBe("abc");
      cell.blur();
      send({ 0: "5" });
      expect(cell.textContent).toBe("12.50");
    } finally {
      delete (HTMLElement.prototype as any).isContentEditable;
    }
  });
});

describe("what a script takes out, changes and puts back", () => {
  /** jsdom gives the records to an observer after the script, as a browser does. */
  const later = () => new Promise((done) => setTimeout(done));
  it.each([["a row", A], ["the list", "ul"], ["a section around it", "section"]])("is the page of the server again: %s", async (_, css) => {
    for (const change of [() => ($(A).className = "x"), () => ($(`${A} b`).textContent = "x")]) {
      send(page(["<p>", "</p><section><ul>", "</ul></section>"]));
      send({ 0: "2" });
      const el = $(css);
      const row = $(A);
      const [parent, next] = [el.parentNode!, el.nextSibling];
      document.body.append(el);
      await later();
      const before = wrapper;
      wrapper = document.body; // the element is outside now
      change();
      wrapper = before;
      await later();
      parent.insertBefore(el, next);
      await later();
      send({ 0: "3" });
      expect([$(A) === row, $(A).className, $(`${A} b`).textContent]).toEqual([true, "", "a"]);
    }
  });
});

it("an update of an element outside the page puts back what a script changed in it", () => {
  wrapper.remove();
  send(page());
  send({ 0: "2" });
  $(`${A} b`).textContent = "x";
  $(A).className = "x";
  send({ 0: "3" });
  expect([$(A).className, $(`${A} b`).textContent]).toEqual(["", "a"]);
});

describe("an element that draws itself", () => {
  it.each<[string, any, any, any]>([
    ["a text", { s: ["<x-badge>", "</x-badge>"], 0: "3 new" }, { 0: "" }, { 0: "4 new" }],
    ["a different part of the template", { s: ["", ""], 0: { s: ["<x-badge>3 new</x-badge>"] } }, { 0: { s: ["<x-badge></x-badge>"] } }, { 0: { s: ["<x-badge>4 new</x-badge>"] } }],
    ["the HTML of a slot", { s: ["", ""], 0: "<x-badge>3 new</x-badge>" }, { 0: "<x-badge></x-badge>" }, { 0: "<x-badge>4 new</x-badge>" }],
  ])("gets empty when the server takes its content away: %s", (_, first, empty, again) => {
    send(first);
    send(empty);
    expect($("x-badge").outerHTML).toBe("<x-badge></x-badge>");
    send(again);
    expect($("x-badge").textContent).toBe("4 new");
    send(empty);
    expect($("x-badge").outerHTML).toBe("<x-badge></x-badge>");
  });

  it("gets empty in a list without a key", () => {
    const s = ["<li>", "<x-badge>", "</x-badge></li>"];
    const chat = (name: string, n: string, k: string) => ({ 0: name, 1: n, _k: `00000000000${k}` });
    send({ s: ["<ul>", "</ul>"], 0: { s, d: [chat("a", "3", "1"), chat("b", "", "2")], m: { idKey: "_k" } } });
    send({ 0: [["r", "000000000001"], ["p", [chat("a", "", "3")]]] });
    expect([...wrapper.querySelectorAll("x-badge")].map((el) => el.innerHTML)).toEqual(["", ""]);
  });

  it("shows what the template has in it", () => {
    send({ s: ["<my-card>", "</my-card>"], 0: "one" });
    $("my-card").innerHTML = "<svg></svg>";
    send({ 0: "two" });
    expect($("my-card").innerHTML).toBe("two");
    $("my-card").innerHTML = "<svg></svg>";
    send({ 0: "" });
    expect($("my-card").innerHTML).toBe("");
  });
});

/** The template has a text for it, or none. */
const BADGE: [string, any, any][] = [
  ["a slot", { s: ["<x-badge>", "</x-badge>"], 0: "3 new" }, { s: ["<x-badge>", "</x-badge>"], 0: "" }],
  ["{{if}} around a text", { s: ["<x-badge>", "</x-badge>"], 0: { s: ["3 new"] } }, { s: ["<x-badge>", "</x-badge>"], 0: "" }],
  ["{{if}} around the element", { s: ["", ""], 0: { s: ["<x-badge>3 new</x-badge>"] } }, { s: ["", ""], 0: { s: ["<x-badge></x-badge>"] } }],
  ["a row", { s: ["<ul>", "</ul>"], 0: { s: ["<li><x-badge>", "</x-badge></li>"], d: [{ 0: "3 new", _k: "1" }], m: { idKey: "_k" } } },
    { s: ["<ul>", "</ul>"], 0: { s: ["<li><x-badge>", "</x-badge></li>"], d: [{ 0: "", _k: "1" }], m: { idKey: "_k" } } }],
];
/** With a list and a second text, as most pages have. */
const around = ({ s, ...slots }: any, n: string) => ({
  s: ["<ol>", "</ol><p>", `</p>${s[0]}`, ...s.slice(1)],
  0: { s: ROW, d: [row("a")], m: { idKey: "0" } }, 1: n, 2: slots[0],
});
const badge = () => $("x-badge").outerHTML;

describe.each(BADGE)("a custom element whose text comes from the template, with %s", (_, full, empty) => {
  beforeAll(() => void (customElements.get("x-badge") ?? customElements.define("x-badge", class extends HTMLElement {})));

  it("gets empty after a lost connection", () => {
    send(around(full, "1"));
    client.resetSessionState();
    send(around(full, "2"));
    expect(badge()).toBe("<x-badge>3 new</x-badge>");
    send({ 2: around(empty, "")[2] });
    expect(badge()).toBe("<x-badge></x-badge>");
  });

  it("gets empty if the text went while the connection was lost", () => {
    send(around(full, "1"));
    client.resetSessionState();
    send(around(empty, "2"));
    expect(badge()).toBe("<x-badge></x-badge>");
  });

  it("gets empty if the text went between the page and the first tree", () => {
    send(around(full, "1"));
    const { innerHTML } = wrapper;
    client.disconnect();
    wrapper.innerHTML = innerHTML;
    client.wrapperElement = wrapper;
    send(around(empty, "2"));
    expect(badge()).toBe("<x-badge></x-badge>");
  });
});

describe("a custom element that draws itself from its attributes", () => {
  const drawn: string[] = [];
  const define = (name: string, draw: (el: HTMLElement, v: string) => void) => customElements.define(name, class extends HTMLElement {
    static observedAttributes = ["v"];
    attributeChangedCallback() {
      drawn.push(name);
      draw(this, this.getAttribute("v")!);
    }
  });
  beforeAll(() => {
    define("x-price", (el, v) => void (el.textContent = `$${v}`));
    define("x-chart", (el, v) => void (el.innerHTML = `<b>bar ${v}</b>`));
    define("x-host", (el, v) => {
      el.setAttribute("role", "img");
      el.classList.add(`is-${v}`);
    });
    define("x-bar", (el, v) => {
      if (!el.querySelector("h6")) el.prepend(document.createElement("h6"));
      el.querySelector("h6")!.textContent = v;
    });
    define("x-turned", (el) => [...el.children].reverse().forEach((child) => el.append(child)));
  });
  beforeEach(() => void (drawn.length = 0));

  const LIST = { s: ['<li data-key="', '">', "</li>"], m: { idKey: "0" } };
  const items = (...keys: string[]) => ({ ...LIST, d: keys.map((k) => ({ 0: k, 1: k, _k: k })) });
  /** What the browser shows for the first page. */
  const PRICE = '<x-price v="5">$5</x-price>';

  it.each<[string, any, (v: string) => string]>([
    ["with nothing in it", { s: ['<x-price v="', '"></x-price>'], 0: "5" }, (v) => `<x-price v="${v}">$${v}</x-price>`],
    ["with a line break in it", { s: ['<x-price v="', '">\n</x-price>'], 0: "5" }, (v) => `<x-price v="${v}">$${v}</x-price>`],
    ["with an element", { s: ['<x-chart v="', '"></x-chart>'], 0: "5" }, (v) => `<x-chart v="${v}"><b>bar ${v}</b></x-chart>`],
    ["with attributes", { s: ['<x-host v="', '" class="a"></x-host>'], 0: "5" }, (v) => `<x-host v="${v}" class="a is-${v}" role="img"></x-host>`],
    ["beside the content of the template", { s: ['<x-bar v="', '"><i>a</i><i>b</i></x-bar>'], 0: "5" }, (v) => `<x-bar v="${v}"><h6>${v}</h6><i>a</i><i>b</i></x-bar>`],
  ])("%s", (_, el, html) => {
    for (const isInIf of [false, true]) {
      const tree = (text: string, v: string) => ({ s: ["<div><p>", "</p>", "</div>"], 0: text, 1: { ...el, 0: v } });
      const send1 = (text: string, v: string) => send(isInIf ? { s: ["", ""], 0: tree(text, v) } : tree(text, v));
      wrapper.innerHTML = `<div><p>a</p>${html("5")}</div>`;
      client.resetSessionState();
      const live = $("div").lastElementChild!;
      for (const [text, v] of [["a", "5"], ["b", "5"], ["c", "7"], ["d", "7"]]) {
        send1(text, v);
        expect($("div").innerHTML).toBe(`<p>${text}</p>${html(v)}`);
      }
      client.resetSessionState();
      send1("e", "7");
      expect($("div").innerHTML).toBe(`<p>e</p>${html("7")}`);
      expect($("div").lastElementChild).toBe(live);
    }
  });

  it("with its content in the template, which was not there yet when the browser made it", () => {
    wrapper.innerHTML = "";
    wrapper.insertAdjacentHTML("beforeend", '<x-turned v="1"></x-turned>');
    $("x-turned").innerHTML = "<i>a</i><i>b</i>";
    send({ s: ['<x-turned v="1"><i>a</i><i>b</i></x-turned>'] });
    expect($("x-turned").innerHTML).toBe("<i>b</i><i>a</i>");
  });

  it("also if it does something else each time that it draws", () => {
    const turned = (v: string) => ({ s: ['<x-turned v="', '"><i>a</i><i>b</i></x-turned>'], 0: v });
    for (const v of ["1", "2", "3"]) {
      send(turned(v));
      expect($("x-turned").outerHTML).toBe(`<x-turned v="${v}"><i>b</i><i>a</i></x-turned>`);
    }
  });

  it.each([3, 80])("in %i new rows", (n) => {
    const keys = Array.from({ length: n }, (_, i) => `k${i}`);
    const rows = (text: string) => ({ s: ["<li>", ' <x-price v="5"></x-price></li>'], d: keys.map((k, i) => ({ 0: i === 1 ? text : k })) });
    send({ s: ["<p>", "</p><ul>", "</ul>"], 0: "a", 1: "" });
    for (const text of ["one", "two", "three"]) send({ 0: text, 1: rows(text) });
    expect(wrapper.querySelectorAll("li")[1].innerHTML).toBe(`three ${PRICE}`);
    expect([...wrapper.querySelectorAll("x-price")].filter((el) => el.outerHTML === PRICE)).toHaveLength(n);
  });

  it("with a list of the template in it, and its rows stay the same elements", () => {
    const page = (v: string, list: any) => ({ s: ['<x-bar v="', '">', "</x-bar>"], 0: v, 1: list });
    send(page("5", items("a", "b")));
    const [a, b] = wrapper.querySelectorAll("li");
    const texts = () => [...$("x-bar").children].map((el) => el.textContent).join();
    for (const [update, now] of [[{ 0: "7" }, "7,a,b"], [{ 1: [["a", [{ 0: "c", 1: "c", _k: "c" }]]] }, "7,a,b,c"], [{ 0: "8" }, "8,a,b,c"], [{ 1: [["o", ["c", "b", "a"]]] }, "8,c,b,a"]] as const) {
      send(update);
      expect(texts()).toBe(now);
      expect([a.isConnected, b.isConnected]).toEqual([true, true]);
    }
  });

  it("in many rows with a list in each, and the work grows only as much as the rows", () => {
    const page = (n: number, v: string) => {
      const rows = Array.from({ length: n }, (_, i) => ({ 0: `c${i}`, 1: v, 2: items("a", "b"), _k: `c${i}` }));
      return { s: ["<p>", "</p>", ""], 0: v, 1: { s: ['<x-bar data-key="', '" v="', '"><ul>', "</ul></x-bar>"], m: { idKey: "0" }, d: rows } };
    };
    const upgrades = (n: number) => {
      client.resetSessionState();
      wrapper.innerHTML = "";
      send(page(n, "5"));
      const upgrade = jest.spyOn(customElements, "upgrade");
      send({ 0: "7", 1: Array.from({ length: n }, (_, i) => ["u", `c${i}`, { 1: "7" }]) });
      const { length } = upgrade.mock.calls;
      upgrade.mockRestore();
      expect([...wrapper.querySelectorAll("x-bar")].filter((el) => el.innerHTML === $("x-bar").innerHTML && el.textContent === "7ab")).toHaveLength(n);
      return length;
    };
    expect(upgrades(160)).toBeLessThan(upgrades(40) * 5);
  });

  it("and runs only one time for each update, and not if only a list beside it changes", () => {
    send({ s: ["<p>", '</p><div><x-price v="5"></x-price></div>', ""], 0: "a", 1: items("a") });
    drawn.length = 0;
    send({ 0: "b" });
    expect(drawn).toEqual(["x-price"]);
    send({ 1: [["a", [{ 0: "b", 1: "b", _k: "b" }]]] });
    expect(drawn).toEqual(["x-price"]);
    expect($("x-price").outerHTML).toBe(PRICE);
  });

  it("also if it changes what is in its own content", () => {
    define("x-deep", (el, v) => {
      if (!el.querySelector("output")) el.append(document.createElement("output"));
      el.querySelector("output")!.innerHTML = `<b>${v}</b> of ${el.querySelector("i")!.textContent}`;
    });
    send({ s: ['<x-deep v="', '"><i>', "</i></x-deep>"], 0: "1", 1: "a" });
    for (const [v, text] of [["2", "b"], ["3", "c"], ["3", "d"]]) {
      send({ 0: v, 1: text });
      expect($("x-deep").innerHTML).toBe(`<i>${text}</i><output><b>${v}</b> of ${text}</output>`);
    }
  });

  describe("and changes the elements around another one", () => {
    const page = (v: string, text = v, inner = v) => ({ s: ['<x-outer v="', '"><i>', '</i><x-inner v="', '"><b class="b">t</b><x-price v="', '"></x-price></x-inner></x-outer>'], 0: v, 1: text, 2: inner, 3: inner });
    beforeAll(() => {
      define("x-inner", (el, v) => void (el.className = `s${v}`));
      define("x-outer", (el, v) => {
        el.querySelector("i")?.setAttribute("title", v);
        el.querySelector("i")?.firstChild && (el.querySelector("i")!.firstChild!.nodeValue += "!");
        if (v === "3") el.querySelector("b")?.setAttribute("class", "c");
      });
    });

    it("the page has what the new HTML has", () => {
      send(page("1"));
      const all = [...wrapper.querySelectorAll("*")];
      // With "3", the code changes a <b> that the server does not change. In the page, it adds one more "!" if the text stays.
      for (const [v, text, inner] of [["2", "2", "2"], ["3", "3", "3"], ["4", "4", "4"], ["5", "4", "4"], ["3", "4", "4"], ["6", "6", "4"]]) {
        send(page(v, text, inner));
        expect(wrapper.innerHTML).toBe(
          `<x-outer v="${v}"><i title="${v}">${text}!</i><x-inner v="${inner}" class="s${inner}"><b class="${v === "3" ? "c" : "b"}">t</b><x-price v="${inner}">$${inner}</x-price></x-inner></x-outer>`
        );
      }
      expect([...wrapper.querySelectorAll("*")]).toEqual(all);
    });

    it("the client plans the content again only if the update does not write all of it", () => {
      send(page("1"));
      const plans = jest.spyOn(Plan.prototype, "planChildren");
      const isOnce = (tree: any) => {
        plans.mockClear();
        send(tree);
        const planned = plans.mock.calls.map(([el]) => el);
        return new Set(planned).size === planned.length;
      };
      expect(isOnce(page("2"))).toBe(true);
      expect(isOnce(page("4", "2", "2"))).toBe(false); // the code adds a "!" to a text that stays
      plans.mockRestore();
    });
  });

  /** Nothing outside of the list changes, so nothing else tells the client to look at the page. */
  describe("if only a list changes", () => {
    const price = (v: string) => ({ s: ['<x-price v="', '"></x-price>'], 0: v });
    const row = (k: string, slots: any) => ({ 0: k, ...slots, _k: k });
    /** The page with these rows: a key and a value. */
    const kinds: Record<string, (rows: [string, string][]) => any> = {
      "with two elements in a row": (rows) => ({ s: ["<dl>", "</dl>"], 0: { s: ["<dt>", "</dt><dd>", "</dd>"], m: { idKey: "_k" }, d: rows.map(([k, v]) => row(k, { 1: price(v) })) } }),
      "with a row from an {{if}}": (rows) => ({ s: ["", ""], 0: { s: ["", "", ""], m: { idKey: "_k" }, d: rows.map(([k, v]) => ({ 0: "", 1: +v % 2 ? { s: ["<b>", "</b>"], 0: price(v) } : { s: ["<i>-</i>"] }, _k: k })) } }),
      "in an attribute of the element": (rows) => ({ s: ['<x-price v="', '"></x-price>'], 0: { s: ["", ":", " "], m: { idKey: "_k" }, d: rows.map(([k, v]) => row(k, { 1: v })) } }),
      "in an attribute in the element": (rows) => ({ s: ['<x-bar v="1"><i title="', '">x</i></x-bar>'], 0: { s: ["", ":", " "], m: { idKey: "_k" }, d: rows.map(([k, v]) => row(k, { 1: v })) } }),
      "in the element": (rows) => ({ s: ['<x-bar v="1">', "</x-bar>"], 0: { s: ["<p>", " ", "</p>"], m: { idKey: "_k" }, d: rows.map(([k, v]) => row(k, { 1: price(v) })) } }),
    };
    const fresh = (tree: any): string => {
      const page = document.body.appendChild(document.createElement("div"));
      page.setAttribute("data-lvt-id", "fresh");
      new LiveTemplateClient().updateDOM(page, tree);
      const { innerHTML } = page;
      page.remove();
      return innerHTML;
    };

    it.each(Object.entries(kinds))("%s", (_, page) => {
      send(page([["a", "1"], ["b", "3"]]));
      for (const v of ["5", "4", "7"]) {
        const now = page([["a", v], ["b", "3"]]);
        send({ 0: [["u", "a", { 1: now[0].d[0][1] }]] });
        expect(wrapper.innerHTML).toBe(fresh(now));
      }
    });

    it.each(Object.entries(kinds))("%s, in 60 random pages", (_, page) => {
      for (let seed = 0; seed < 60; seed++) {
        const pick = random(seed);
        let next = 0;
        let rows: [string, string][] = Array.from({ length: pick(4) }, () => [`k${next++}`, `${pick(9)}`]);
        let before = page(rows);
        client.resetSessionState();
        wrapper.innerHTML = "";
        send(before);
        for (let step = 0; step < 6; step++) {
          rows = rows.map(([k, v]) => [k, pick(3) ? v : `${pick(9)}`]);
          if (pick(3) === 0) rows.splice(pick(rows.length + 1), 0, [`k${next++}`, `${pick(9)}`]);
          if (pick(4) === 0) rows.splice(pick(rows.length), 1);
          if (pick(5) === 0) rows.reverse();
          const now = page(rows);
          const update = diff(before, now);
          if (update) send(update);
          if (wrapper.innerHTML !== fresh(now)) expect([seed, step, wrapper.innerHTML]).toEqual([seed, step, fresh(now)]);
          before = now;
        }
      }
    });
  });

  it.each<[string, string, (v: string) => string]>([
    ["puts a new element in the place of one of the template", "x-sum", (v) => `<b>sum ${v}</b>`],
    ["has only its own content", "x-chart", (v) => `<b>bar ${v}</b>`],
  ])("around an {{if}} or a list, if it %s", (_, tag, drawn) => {
    if (!customElements.get("x-sum")) {
      define("x-sum", (el, v) => {
        el.querySelector("b")?.remove();
        el.insertAdjacentHTML("beforeend", `<b>sum ${v}</b>`);
      });
    }
    const page = (text: string, v: string, on: boolean, ...keys: string[]) => ({
      s: ["<p>", `</p><${tag} v="`, '"><b>', "</b>", "", `</${tag}>`],
      0: text, 1: v, 2: "a", 3: on ? { s: ["<i>on</i>"] } : "", 4: keys.length ? items(...keys) : "",
    });
    for (const keys of [[], ["a", "b"]]) {
      client.resetSessionState();
      wrapper.innerHTML = "";
      for (const [text, v, on] of [["a", "1", false], ["b", "1", true], ["b", "2", true], ["b", "2", false], ["c", "2", false]] as const) {
        send(page(text, v, on, ...keys));
        const own = `${on ? "<i>on</i>" : ""}${keys.map((k) => `<li data-key="${k}">${k}</li>`).join("")}`;
        expect($(tag).innerHTML).toBe(tag === "x-chart" ? drawn(v) : own + drawn(v));
      }
    }
  });

  it("and what it drew stays the same element when an {{if}} beside it changes", () => {
    const page = (on: boolean) => ({ s: ['<x-bar v="1"><i>a</i>', "</x-bar>"], 0: on ? { s: ["<u>on</u>"] } : "" });
    send(page(false));
    const own = $("h6");
    for (const on of [true, false]) {
      send(page(on));
      expect($("h6")).toBe(own);
    }
  });

  it.each([["and it writes no error", "1", 0], ["and only the first copy writes an error if it drew nothing before", "0", 1]])("also if its code needs a parent, %s", (_, first, count) => {
    const name = `x-place${first}`;
    define(name, (el, v) => {
      if (v === "0") return;
      const { localName } = el.parentElement!;
      if (!el.querySelector("h6")) el.prepend(document.createElement("h6"));
      el.querySelector("h6")!.textContent = `${localName} ${v}`;
    });
    const errors: unknown[] = [];
    const note = (e: ErrorEvent) => void errors.push(e.error);
    window.addEventListener("error", note);
    jest.spyOn(console, "error").mockImplementation(() => {});
    const rows = ["a", "b", "c"].map((k) => ({ 0: k, 1: first, 2: items("x", "y"), _k: k }));
    send({ s: ["<div>", "</div>"], 0: { s: ['<div data-key="', `"><${name} v="`, '">', `</${name}></div>`], m: { idKey: "0" }, d: rows } });
    errors.length = 0;
    send({ 0: rows.map(({ _k }) => ["u", _k, { 1: "2" }]) });
    window.removeEventListener("error", note);
    expect([...wrapper.querySelectorAll(name)].map((el) => el.textContent)).toEqual(["div 2xy", "div 2xy", "div 2xy"]);
    expect(errors).toHaveLength(count);
  });

  it("and an element that it puts beside itself comes one time, before what follows in the template", () => {
    customElements.define("x-tip", class extends HTMLElement {
      static observedAttributes = ["v"];
      attributeChangedCallback() {
        if (this.nextElementSibling?.localName !== "output") this.after(document.createElement("output"));
        this.nextElementSibling!.textContent = this.getAttribute("v");
      }
    });
    const rows = (...keys: string[]) => ({ s: ['<li><x-tip v="', '"></x-tip><i>', "</i></li>"], d: keys.map((k) => ({ 0: k, 1: k })) });
    send({ s: ["<ul>", "</ul>"], 0: { s: ["<li>none</li>"] } });
    send({ 0: rows("a", "b") });
    expect([...wrapper.querySelectorAll("li")].map((el) => [...el.children].map(({ localName }) => localName).join())).toEqual(["x-tip,output,i", "x-tip,output,i"]);
  });

  describe("from its rows, or beside itself, and only something else changes", () => {
    /** Puts an element with the number of its rows in it, if it has rows. */
    const draws = (name: string, put: (el: HTMLElement) => Element) => customElements.get(name) ?? define(name, (el, v) => {
      if (!v || !el.querySelector("p")) return;
      put(el).textContent = `${v} of ${el.querySelectorAll("p").length}`;
    });
    const beside = (el: HTMLElement) => {
      if (el.nextElementSibling?.localName !== "output") el.after(document.createElement("output"));
      return el.nextElementSibling!;
    };
    const inside = (el: HTMLElement) => el.querySelector("small") ?? el.appendChild(document.createElement("small"));
    const onSelf = (el: HTMLElement) => ({ set textContent(text: string) { el.title = text; } }) as Element;
    const inOther = (el: HTMLElement) => el.querySelector("b")!;
    const names = (n: number) => ({ s: ["<p>", "</p>"], d: Array.from({ length: n }, (_, i) => ({ 0: `r${i}`, _k: `r${i}` })), m: { idKey: "_k" } });
    const page = (tag: string, text: string, els: [v: string, rows: number][]) => ({
      s: ["<i>", "</i>", "<ul>", "</ul>"], 0: text, 2: items("a"),
      1: { s: ['<div data-key="', `"><${tag} v="`, '"><b></b>', `</${tag}></div>`], m: { idKey: "0" }, d: els.map(([v, n], i) => ({ 0: `e${i}`, 1: v, 2: names(n), _k: `e${i}` })) },
    });
    const drawn = (tag: string) => Array.from(wrapper.querySelectorAll(tag), (el) => el.parentElement!.textContent!.replace(/r\d/g, ""));

    it.each<[string, (el: HTMLElement) => Element]>([["in-self", inside], ["in-other", inOther], ["beside", beside]])("%s, also if the first element of its class draws nothing", (how, put) => {
      const tag = `x-n-${how}`;
      draws(tag, put);
      const els: [string, number][] = [["1", 0], ["", 2], ["3", 2], ["4", 1]];
      send(page(tag, "a", els));
      const all = ["", "", "3 of 2", "4 of 1"];
      expect(drawn(tag)).toEqual(all);
      const last = [...wrapper.querySelectorAll(tag)].pop();
      send({ 0: "b" });
      expect(drawn(tag)).toEqual(all);
      send({ 2: [["a", [{ 0: "b", 1: "b", _k: "b" }]]] });
      expect(drawn(tag)).toEqual(all);
      send({ 1: [["u", "e2", { 2: [["a", [{ 0: "r9", _k: "r9" }]]] }]] });
      send({ 0: "c" });
      expect(drawn(tag)).toEqual(["", "", "3 of 3", "4 of 1"]);
      expect([...wrapper.querySelectorAll(tag)].pop()).toBe(last);
    });

    it.each<[string, (el: HTMLElement) => Element, boolean]>([
      ["in-self", inside, true], ["beside", beside, true], ["in-self", inside, false], ["beside", beside, false],
    ])("%s, if its attribute comes after the first page, or the page has its class only later", (how, put, isEarly) => {
      const tag = `x-l-${how}-${isEarly}`;
      if (isEarly) draws(tag, put);
      send(page(tag, "a", [["", 2], ["", 2]]));
      if (!isEarly) draws(tag, put);
      send({ 1: [["u", "e1", { 1: "5" }]] });
      expect(drawn(tag)).toEqual(["", "5 of 2"]);
      for (const text of ["b", "c"]) {
        send({ 0: text });
        expect(drawn(tag)).toEqual(["", "5 of 2"]);
      }
      send({ 1: [["u", "e1", { 1: "6" }]] });
      expect(drawn(tag)).toEqual(["", "6 of 2"]);
      send({ 0: "d", 1: [["u", "e1", { 2: [["a", [{ 0: "r9", _k: "r9" }]]] }]] });
      expect(drawn(tag)[1]).toMatch(/^6 of [23]$/);
    });

    it.each<[string, (el: HTMLElement) => Element]>([["in-self", inside], ["beside", beside]])("%s, if its attribute comes after the first page, and then a text beside its rows or beside it changes", (how, put) => {
      const tag = `x-m-${how}`;
      draws(tag, put);
      const row = { 0: "e", 1: "", 2: "a", 3: names(2), 4: "a", _k: "e" };
      send({ s: ["<div>", "</div>"], 0: { s: ['<div data-key="', `"><${tag} v="`, '"><u>', "</u>", `</${tag}><i>`, "</i></div>"], m: { idKey: "0" }, d: [row] } });
      send({ 0: [["u", "e", { 1: "5" }]] });
      const el = wrapper.querySelector("small,output");
      for (const at of [2, 4]) {
        send({ 0: [["u", "e", { [at]: "b" }]] });
        expect(el!.textContent).toBe("5 of 2");
        expect(wrapper.querySelector("small,output")).toBe(el);
      }
    });

    it("from its text, also if it drew nothing for the two texts before", () => {
      const tag = "x-n-stars";
      define(tag, (el) => {
        if (el.textContent!.includes("*")) el.innerHTML = el.textContent!.replace(/\*(\w+)\*/, "<b>$1</b>");
      });
      send({ s: [`<${tag} v="1">`, `</${tag}>`], 0: "one" });
      for (const text of ["*two*", "three", "four", "*five*"]) send({ 0: text });
      expect(wrapper.querySelector(tag)!.innerHTML).toBe("<b>five</b>");
    });

    it("in a new row that gets a row of the old one, because each row has a key from its content", () => {
      const tag = "x-n-moved";
      draws(tag, inside);
      const rows = (...els: [v: string, ids: string[]][]) => ({
        s: ["<ul>", "</ul>"],
        0: {
          s: [`<li><${tag} v="`, '">', `</${tag}></li>`], m: { idKey: "_k" },
          d: els.map(([v, ids], i) => ({ 0: v, 1: ids.length ? { s: ['<p id="', '"></p>'], d: ids.map((id) => ({ 0: id, _k: id })), m: { idKey: "0" } } : "", _k: `${v}${i}0123456789`.padEnd(12, "0").slice(0, 12) })),
        },
      });
      const now = () => Array.from(wrapper.querySelectorAll(tag), (el) => el.textContent);
      send(rows(["2", []]));
      send(rows(["2", ["a"]]));
      const a = wrapper.querySelector("#a");
      send(rows(["3", ["c"]], ["4", ["a"]]));
      expect(now()).toEqual(["3 of 1", "4 of 1"]);
      expect(wrapper.querySelector("#a")).toBe(a);
      send(rows(["3", ["c"]], ["5", ["a"]]));
      expect(now()).toEqual(["3 of 1", "5 of 1"]);
    });

    it("on itself, if the page has its class only later", () => {
      send(page("x-on-self", "a", [["", 2], ["", 2]]));
      draws("x-on-self", onSelf);
      send({ 1: [["u", "e1", { 1: "5" }]] });
      expect(Array.from(wrapper.querySelectorAll<HTMLElement>("x-on-self"), (el) => el.title)).toEqual(["", "5 of 2"]);
    });
  });

  it("but not if it has lvt-ignore", () => {
    send({ s: ['<x-price lvt-ignore v="', '"></x-price>'], 0: "5" });
    send({ 0: "7" });
    expect($("x-price").textContent).toBe("$5");
  });

  it("and loses what it drew if it does that only when it is in the page, as before", () => {
    customElements.define("x-time", class extends HTMLElement { connectedCallback() { this.textContent = "3 min ago"; } });
    send({ s: ["<p>", "</p><x-time></x-time>"], 0: "a" });
    expect($("x-time").textContent).toBe("3 min ago");
    send({ 0: "b" });
    expect($("x-time").textContent).toBe("");
  });
});

it("an update after the page called connect() again puts back what a script changed in a row", async () => {
  installMockWebSocket();
  installFetchStub();
  /** The first tree of the connection comes. */
  const connect = async () => {
    const connecting = client.connect();
    await new Promise((done) => setTimeout(done));
    mockSockets[mockSockets.length - 1].simulateOpen();
    await connecting;
    client.receive(JSON.stringify({ tree: page(), meta: { success: true, errors: {} } }));
  };
  await connect();
  $(`${A} button`).textContent = "Saving...";
  mockSockets[mockSockets.length - 1].close();
  await connect();
  expect($(`${A} button`).textContent).toBe("Add");
});

describe("the notes about the changes of scripts", () => {
  /** jsdom gives the records to an observer after the script, as a browser does. */
  const records = () => new Promise((done) => setTimeout(done));

  it("do not hold the elements that a script took away", async () => {
    const root = document.createElement("div");
    document.body.append(root);
    const changes: any = new Changes(root).watch(true);
    for (let i = 0; i < 300; i++) {
      root.innerHTML = `<table><tr><td>${i}</td></tr></table>`;
      await records();
    }
    const held = [...changes.changed].filter((node: Node) => !root.contains(node));
    expect(held.length).toBeLessThanOrEqual(200);
    changes.stop?.();
  });

  it("nor those of an editor that draws itself while the user is in it", async () => {
    const root = document.createElement("div");
    document.body.append(root);
    root.innerHTML = `<div tabindex="0"><p></p></div>`;
    const editor = root.firstElementChild as HTMLElement;
    Object.defineProperty(editor, "isContentEditable", { value: true }); // not in jsdom
    editor.focus();
    const edited = new Set<Node>();
    const changes = new Changes(root, edited).watch(true);
    for (let i = 0; i < 300; i++) {
      editor.innerHTML = `<p><b>${i}</b></p>`;
      await records();
      editor.querySelector("b")!.textContent = "x";
      await records();
    }
    expect(edited.size).toBeGreaterThan(0);
    expect(edited.size).toBeLessThanOrEqual(200);
    changes.stop();
  });
});

describe("an update with many changes", () => {
  /** Whether the client still watches after so many changes. */
  const watches = (script: (root: Element) => void) => {
    const root = document.body.appendChild(document.createElement("div"));
    root.innerHTML = "<p></p><p></p><s></s>";
    const changes = new Changes(root).watch(true);
    script(root);
    changes.flush();
    changes.patch();
    changes.many();
    const watched = changes.patched() !== undefined;
    changes.stop();
    root.remove();
    return watched;
  };
  const gone = document.createElement("i");

  it.each<[string, boolean, (root: Element) => void]>([
    ["nothing", false, () => {}],
    ["one row", false, (root) => root.append(root.firstElementChild!)],
    ["all rows at one time", false, (root) => root.append(...Array.from(root.children).reverse())],
    ["an element into another one", false, (root) => root.lastElementChild!.append(root.firstElementChild!)],
    ["an element that is new", true, (root) => { root.append(gone); root.prepend(gone); }],
    ["a row into a new element", true, (root) => { root.append(gone); gone.append(root.firstElementChild!); }],
    ["a row into a new element that is not in the page yet", true, (root) => { gone.append(root.firstElementChild!); root.append(gone); }],
  ])("does not stop to watch only if a script added something. The script moved %s", (_, watched, script) => {
    expect(watches(script)).toBe(watched);
  });

  it("an element that the update removed gets no handler", () => {
    const root = document.body.appendChild(document.createElement("div"));
    root.innerHTML = "<p></p><p></p>";
    const changes = new Changes(root).watch(true);
    const row = root.firstElementChild!;
    root.append(row);
    changes.flush();
    changes.patch();
    row.remove();
    changes.patched();
    expect(changes.places()).toEqual([]);
    root.remove();
  });
});

describe("the new elements after many changes by a script", () => {
  it("are all found, after any moves in one task", () => {
    for (let seed = 1; seed <= 200; seed++) {
      const next = random(seed);
      const pick = <T>(of: T[]) => of[next(of.length)];
      const root = document.body.appendChild(document.createElement("div"));
      root.innerHTML = "<p><s></s><s></s></p><p><s></s></p><p></p>";
      const changes = new Changes(root).watch();
      const added = new Set<Element>();
      for (let step = 0; step < 12; step++) {
        const all = Array.from(root.querySelectorAll("*"));
        const parent = pick([root, ...all]);
        const movable = all.filter((el) => !el.contains(parent));
        const what = next(movable.length ? 4 : 2);
        const el = what < 2 ? document.createElement("s") : pick(movable);
        if (what === 3) el.remove();
        else {
          parent.append(el);
          added.add(el);
        }
      }
      const found = new Set(changes.find("p, s"));
      const missed = Array.from(added).filter((el) => root.contains(el) && !found.has(el));
      expect({ seed, missed: missed.length }).toEqual({ seed, missed: 0 });
      changes.stop();
      root.remove();
    }
  });
});
