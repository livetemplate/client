/**
 * The scroll position after a sort. The browser follows the row at the top of what the user
 * sees, and after a sort the page would jump with it. So the client stops this for a sort,
 * from before the change until the next frame. TestScrollAfterMovedRows of core checks the
 * position in Chrome, because jsdom has no layout.
 */
import { LiveTemplateClient } from "../livetemplate-client";
import { trapForms } from "./helpers/trap-forms";

const ROW = 20;
const keys = Array.from({ length: 10 }, (_, i) => `k${i}`);
const row = (key: string) => ({ 0: key, 1: key });
const sort = (...order: string[]) => ({ 0: [["o", order]] });
const reversed = sort(...[...keys].reverse());
let box: Element;
let position = 0;
/** How often the client read the place of an element. */
let looks = 0;
// One time for the file, because the client keeps what it reads from the prototype.
Object.defineProperty(Element.prototype, "scrollTop", {
  configurable: true,
  get(this: Element) {
    return this === box ? position : 0;
  },
});
Element.prototype.getBoundingClientRect = function (this: Element): DOMRect {
  looks++;
  const rect = (top: number, height: number) => ({ top, bottom: top + height }) as DOMRect;
  if (this === box) return rect(0, 3 * ROW);
  const i = Array.from(this.parentElement!.children).indexOf(this);
  return rect(position < 0 ? 2 * ROW - i * ROW - position : i * ROW - position, ROW);
};

/** The user is at the fourth row, k3. */
const toTheTop = sort("k9", ...keys.slice(0, 9));

describe("the hold of the scroll position", () => {
  let client: LiveTemplateClient;
  let host: HTMLElement;
  let holds: { el: Element; isOn: boolean }[];
  let frames: (() => void)[];
  const holding = () => holds.filter(({ isOn }) => isOn).map(({ el }) => Element.prototype.getAttribute.call(el, "id")!);

  /** A box that shows some rows of 20 px, at a scroll position. */
  function show(open = `<div id="box">`, close = "</div>", at = 3 * ROW): void {
    client.updateDOM(host, {
      s: [open, `${close}<x-look v="`, `"></x-look>`],
      0: { s: [`<p data-key="`, `">`, "</p>"], d: keys.map(row), m: { idKey: "0" } },
      1: "a",
    });
    box = host.querySelector("#box")!;
    position = at;
  }

  beforeEach(() => {
    holds = [];
    frames = [];
    Element.prototype.animate = function (this: Element) {
      const hold = { el: this, isOn: true };
      holds.push(hold);
      return { finish: () => { hold.isOn = false; } } as unknown as Animation;
    };
    jest.spyOn(window, "requestAnimationFrame").mockImplementation((run) => frames.push(() => run(0)));
    jest.spyOn(window, "cancelAnimationFrame").mockImplementation(() => {});
    client = new LiveTemplateClient({ logLevel: "silent" } as any);
    host = document.createElement("div");
    document.body.replaceChildren(host);
  });

  afterEach(() => {
    frames.forEach((run) => run());
    jest.restoreAllMocks();
    delete (Element.prototype as Partial<Element>).animate;
  });

  const during: string[][] = [];
  customElements.define("x-look", class extends HTMLElement {
    static observedAttributes = ["v"];
    attributeChangedCallback(): void {
      if (this.isConnected) during.push(holding());
    }
    connectedCallback(): void {
      during.push(holding());
    }
  });

  it("is on while a script of the page runs in the change, and ends with the next frame", () => {
    show();
    during.length = 0;
    client.updateDOM(host, { ...reversed, 1: "b" });
    expect(during).toEqual([["box"]]);
    expect(holding()).toEqual(["box"]);
    frames.splice(0).forEach((run) => run());
    expect(holding()).toEqual([]);
  });

  it("is never on if no row above the user comes below, so the browser follows the row at the top", () => {
    show();
    during.length = 0;
    client.updateDOM(host, { ...toTheTop, 1: "b" });
    expect(during).toEqual([[]]);
    expect(holds).toEqual([]);
    expect(host.querySelector("p")!.textContent).toBe("k9");
  });

  it("is not on for a box at its start", () => {
    show(undefined, undefined, 0);
    client.updateDOM(host, reversed);
    expect(holds).toEqual([]);
  });

  it("works in a form, and reads no property of it", () => {
    show(`<form id="box"><input name="animate"><div>`, "</div></form>");
    trapForms(host);
    client.updateDOM(host, reversed);
    expect(holding()).toEqual(["box"]);
  });

  it("works in a box with column-reverse, whose position is below zero", () => {
    show(`<div id="box" style="display: flex; flex-direction: column-reverse">`, "</div>", -3 * ROW);
    client.updateDOM(host, toTheTop);
    expect(holds).toEqual([]);
    client.updateDOM(host, reversed);
    expect(holding()).toEqual(["box"]);
  });

  it("ends also if the change fails", () => {
    show();
    let fails = 0;
    // A browser without moveBefore takes the row out first.
    const { removeChild } = Node.prototype;
    jest.spyOn(Node.prototype, "removeChild").mockImplementation(function <T extends Node>(this: Node, n: T): T {
      if (!n.isConnected) return removeChild.call(this, n) as T;
      fails++;
      throw new Error("no");
    });
    try {
      client.updateDOM(host, reversed);
    } catch {
      // Only the end of the hold counts here.
    }
    expect(fails).toBeGreaterThan(0);
    expect(holds.length).toBeGreaterThan(0);
    frames.splice(0).forEach((run) => run());
    expect(holding()).toEqual([]);
  });

  it("stays on for a second sort before the next frame, without a new look at the page", () => {
    show();
    client.updateDOM(host, reversed);
    looks = 0;
    client.updateDOM(host, sort("k5", ...keys.filter((key) => key !== "k5")));
    expect(looks).toBe(0);
    expect(holds).toHaveLength(1);
    expect(holding()).toEqual(["box"]);
  });

  it("ends before a new row comes above the user", () => {
    show();
    client.updateDOM(host, reversed);
    client.updateDOM(host, { 0: [["p", [row("new")]]] });
    expect(holding()).toEqual([]);
  });
});
