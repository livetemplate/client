/**
 * @jest-environment jsdom
 */
import * as read from "../utils/read-node";
import { expectSame, parse } from "./helpers/patch-page";

describe("read-node", () => {
  /** A form whose fields have the names of what a script reads. */
  const form = () =>
    parse(
      `<form id="f">${["nodeName", "firstChild", "parentNode", "attributes", "getAttribute", "children", "isEqualNode", "innerHTML"]
        .map((name) => `<input name="${name}">`)
        .join("")}</form>`
    ).firstElementChild!;

  it("gives what the form is, and not one of its fields", () => {
    const f = form();
    expect(read.nameOf(f)).toBe("FORM");
    expect(read.firstOf(f)).toBe(read.firstElementOf(f));
    expect(read.getAttribute(f, "id")).toBe("f");
    expect(read.attributesOf(f)).toHaveLength(1);
    expect(read.isEqual(f, form())).toBe(true);
    expect(read.elementsIn(f)).toHaveLength(8);
    expectSame(read.nodesIn(read.parentOf(f) as Element), [f]);
    expect(read.htmlOf(read.parentOf(f) as Element)).toContain('<form id="f">');
  });

  it("reads, changes and calls a form, and not what lies on it", () => {
    const f = document.createElement("form");
    // What a field with this name does in a browser. jsdom does not do it for these.
    for (const name of ["id", "title", "getAttribute"]) Object.defineProperty(f, name, { value: "a field", configurable: true });
    read.set(f, "id", "f");
    read.set(f, "title", "t");
    expect([read.get(f, "id"), read.get(f, "title"), read.call(f, "getAttribute", "title")]).toEqual(["f", "t", "t"]);
  });

  it("uses the own property and method of an element that is no form", () => {
    class Switch extends HTMLElement {
      kept = "off";
      get value() { return this.kept; }
      set value(to: string) { this.kept = `set ${to}`; }
      focus() { this.kept = "focus"; }
    }
    customElements.define("own-switch", Switch);
    const el = document.createElement("own-switch") as Switch;
    read.set(el, "value", "on");
    expect(read.get(el, "value")).toBe("set on");
    read.call(el, "focus");
    expect(el.kept).toBe("focus");
  });

  it("makes the attributes the same, and writes only what differs", () => {
    const live = parse('<i a="1" b="1" c="1"></i>').firstElementChild!;
    const to = parse('<i a="1" b="2" @click="x" [d]="y"></i>').firstElementChild!;
    document.body.replaceChildren(document.adoptNode(live));
    const watch = new MutationObserver(() => {});
    watch.observe(live, { attributes: true });
    read.copyAttributes(live, to);
    expect(watch.takeRecords().map((r) => r.attributeName).sort()).toEqual(["@click", "[d]", "b", "c"]);
    expect(live.isEqualNode(to)).toBe(true);
    read.copyAttributes(live, to);
    expect(watch.takeRecords()).toEqual([]);
  });

  it("copies an attribute with a namespace", () => {
    const [live, to] = ["#a", "#b"].map(
      (href) => parse(`<svg><use xlink:href="${href}"></use></svg>`).querySelector("use")!
    );
    read.copyAttributes(live, to);
    expect(live.getAttributeNS("http://www.w3.org/1999/xlink", "href")).toBe("#b");
    expect(live.attributes).toHaveLength(1);
  });

  it("fills an element, and parses in the shown document only for a <noscript>", () => {
    const shown = jest.spyOn(document, "importNode");
    const ul = parse("<ul></ul>").firstElementChild!;
    read.fill(ul, "a<li>b</li><!--c-->");
    expect(ul.innerHTML).toBe("a<li>b</li><!--c-->");
    expect(shown).not.toHaveBeenCalled();
    read.fill(ul, "<li><noscript>x</noscript></li>");
    expect(shown).toHaveBeenCalledTimes(1);
    expect(ul.innerHTML).toBe("<li><noscript>x</noscript></li>");
    expect(ul.firstChild!.ownerDocument).toBe(ul.ownerDocument);
    shown.mockRestore();
  });

  it("starts each HTML with a comment, so that Chrome does not use its second parser", () => {
    const inner = Object.getOwnPropertyDescriptor(Element.prototype, "innerHTML")!;
    const given: string[] = [];
    const set = jest.spyOn(Element.prototype, "innerHTML", "set").mockImplementation(function (this: Element, html: string) {
      given.push(html);
      inner.set!.call(this, html);
    });
    const el = document.createElement("ul");
    read.fill(el, "<li></li><li>x</li>");
    set.mockRestore();
    expect(given).toEqual(["<!----><li></li><li>x</li>"]);
    expect(el.innerHTML).toBe("<li></li><li>x</li>");
  });

  it("keeps the first element when a policy for Trusted Types takes the comments out", () => {
    const inner = Object.getOwnPropertyDescriptor(Element.prototype, "innerHTML")!;
    const set = jest.spyOn(Element.prototype, "innerHTML", "set").mockImplementation(function (this: Element, html: string) {
      inner.set!.call(this, html.replace(/<!--.*?-->/g, ""));
    });
    const el = document.createElement("ul");
    read.fill(el, "<li>a</li><li>b</li>");
    read.fill(document.createElement("ul"), "");
    set.mockRestore();
    expect(el.innerHTML).toBe("<li>a</li><li>b</li>");
  });

  it("moves an element also if a blur handler takes it, and the one after it, out of the page", () => {
    const main = document.createElement("main");
    main.innerHTML = "<a></a><b></b><i></i>";
    document.body.replaceChildren(main);
    const [a, b, i] = Array.from(main.children);
    const { removeChild } = Node.prototype;
    const remove = jest.spyOn(Node.prototype, "removeChild").mockImplementation(function (this: Node, n: any) {
      if (n === i) [a, i].forEach((e) => e.remove());
      if (n.parentNode !== this) throw new DOMException("moved in a blur event handler", "NotFoundError");
      return removeChild.call(this, n);
    });
    read.moveNode(main, i, a);
    remove.mockRestore();
    expectSame(Array.from(main.children), [b, i]);
    expect(() => read.removeNode(document.createElement("p"))).not.toThrow();
  });

  it("uses moveBefore for a move in the page, and not for a new element", () => {
    const moveBefore = jest.fn(function (this: Element, n: Node, before: Node | null) {
      this.insertBefore(n, before);
    });
    (Element.prototype as any).moveBefore = moveBefore;
    try {
      document.body.innerHTML = "<i></i><b></b>";
      const [i, b] = Array.from(document.body.children);
      read.moveNode(document.body, b, i);
      expect(moveBefore).toHaveBeenCalledTimes(1);
      read.moveNode(document.body, document.createElement("u"), b);
      expect(moveBefore).toHaveBeenCalledTimes(1);
      expect(document.body.innerHTML).toBe("<u></u><b></b><i></i>");
    } finally {
      delete (Element.prototype as any).moveBefore;
    }
  });
});
