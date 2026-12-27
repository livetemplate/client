/**
 * What a page script did beside the client, and what is left of it after the next update.
 * The rule: an update puts the page of the server back. Only a row stays as the script left
 * it if its list says itself which rows changed, and if its rows have a key and no list.
 */
import { LiveTemplateClient } from "../livetemplate-client";
import { Changes } from "../state/changes";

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

describe("an element that draws itself", () => {
  it("keeps what it drew, if the template has nothing in it", () => {
    const chart = (n: string) => ({ s: ['<my-chart data-n="', '"></my-chart>'], 0: n });
    send(chart("1"));
    $("my-chart").innerHTML = "<svg></svg>";
    send({ 0: "2" });
    expect($("my-chart").outerHTML).toBe('<my-chart data-n="2"><svg></svg></my-chart>');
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
});
