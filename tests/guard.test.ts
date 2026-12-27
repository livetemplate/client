/**
 * lvt-guard: an element with this attribute gets a cancelable
 * `lvt:before-update` event before the client replaces it. A listener that
 * calls preventDefault() keeps the element as it is for that render.
 */

import { LiveTemplateClient } from "../livetemplate-client";

describe("lvt-guard", () => {
  let client: LiveTemplateClient;
  let wrapper: HTMLElement;

  beforeEach(() => {
    client = new LiveTemplateClient();
    document.body.replaceChildren();
    wrapper = document.createElement("div");
    wrapper.setAttribute("data-lvt-id", "test-guard");
    document.body.appendChild(wrapper);
  });

  const tree = (text: string, cls = "a") => ({
    s: [`<p lvt-guard class="`, `"><b>`, `</b></p><i>`, `</i>`],
    0: cls,
    1: text,
    2: text,
  });

  it("updates a guarded element when nothing cancels the event", () => {
    client.updateDOM(wrapper, tree("one"));
    const seen: Element[] = [];
    wrapper.addEventListener("lvt:before-update", (e) => {
      seen.push((e as CustomEvent).detail.to);
    });
    client.updateDOM(wrapper, { 0: "b", 1: "two", 2: "two" });
    expect(wrapper.querySelector("p")!.outerHTML).toBe(
      `<p lvt-guard="" class="b"><b>two</b></p>`,
    );
    // The listener got the element the server sent, before it was applied.
    expect(seen).toHaveLength(1);
    expect(seen[0].textContent).toBe("two");
  });

  it("keeps the element and its subtree when the event is cancelled", () => {
    client.updateDOM(wrapper, tree("one"));
    const p = wrapper.querySelector("p")!;
    p.querySelector("b")!.textContent = "typed by the user";
    wrapper.addEventListener("lvt:before-update", (e) => e.preventDefault());
    client.updateDOM(wrapper, { 0: "b", 1: "two", 2: "two" });
    expect(wrapper.querySelector("p")).toBe(p);
    expect(p.outerHTML).toBe(
      `<p lvt-guard="" class="a"><b>typed by the user</b></p>`,
    );
    // An element outside the guard still takes the update.
    expect(wrapper.querySelector("i")!.textContent).toBe("two");
  });

  it("takes a later update once the listener allows it", () => {
    client.updateDOM(wrapper, tree("one"));
    let hold = true;
    wrapper.addEventListener("lvt:before-update", (e) => {
      if (hold) e.preventDefault();
    });
    client.updateDOM(wrapper, { 1: "two", 2: "two" });
    expect(wrapper.querySelector("b")!.textContent).toBe("one");
    hold = false;
    client.updateDOM(wrapper, { 1: "three", 2: "three" });
    expect(wrapper.querySelector("b")!.textContent).toBe("three");
  });

  it("gives a listener that waits the same new element each time, also if it changed or used the one before", () => {
    client.updateDOM(wrapper, tree("one"));
    const seen: string[] = [];
    let hold = true;
    wrapper.addEventListener("lvt:before-update", (e) => {
      const { to } = (e as CustomEvent).detail;
      seen.push(to.outerHTML);
      to.querySelector("b")?.remove();
      if (hold) e.preventDefault();
    });
    client.updateDOM(wrapper, { 1: "two" });
    client.updateDOM(wrapper, {});
    client.updateDOM(wrapper, {});
    client.updateDOM(wrapper, { 2: "y" });
    expect(seen).toEqual(Array(4).fill(`<p lvt-guard="" class="a"><b>two</b></p>`));
    hold = false;
    client.updateDOM(wrapper, { 2: "z" });
    expect(wrapper.querySelector("p")!.innerHTML).toBe("");
  });

  it("accepts that the listener takes a row out of the new HTML", () => {
    const list = (rows: string[]) => ({
      s: ["<ul lvt-guard>", "</ul>"],
      0: { s: ['<li data-key="', '">', "</li>"], d: rows.map((key) => ({ 0: key, 1: key })), m: { idKey: "0" } },
    });
    client.updateDOM(wrapper, list(["a", "b"]));
    wrapper.addEventListener("lvt:before-update", (e) => (e as CustomEvent).detail.to.querySelector('[data-key="b"]')?.remove());
    client.updateDOM(wrapper, { 0: [["a", [{ 0: "c", 1: "c" }]]] });
    expect(wrapper.textContent).toBe("ac");
    client.updateDOM(wrapper, { 0: [["u", "a", { 1: "A" }]] });
    expect(wrapper.textContent).toBe("Ac");
  });

  it("does not dispatch for an element without the attribute", () => {
    client.updateDOM(wrapper, {
      s: [`<p><b>`, `</b></p>`],
      0: "one",
    });
    const listener = jest.fn();
    wrapper.addEventListener("lvt:before-update", listener);
    client.updateDOM(wrapper, { 0: "two" });
    expect(listener).not.toHaveBeenCalled();
    expect(wrapper.querySelector("b")!.textContent).toBe("two");
  });

  it("guards by the live element: the render that drops the attribute is still asked", () => {
    client.updateDOM(wrapper, {
      s: [`<p`, `><b>`, `</b></p>`],
      0: " lvt-guard",
      1: "one",
    });
    const listener = jest.fn();
    wrapper.addEventListener("lvt:before-update", listener);
    // The server stops sending lvt-guard. The live element still has it.
    client.updateDOM(wrapper, { 0: "", 1: "two" });
    expect(listener).toHaveBeenCalledTimes(1);
    expect(wrapper.querySelector("p")!.hasAttribute("lvt-guard")).toBe(false);
    // From then on the element is not guarded.
    client.updateDOM(wrapper, { 1: "three" });
    expect(listener).toHaveBeenCalledTimes(1);
    expect(wrapper.querySelector("b")!.textContent).toBe("three");
  });

  describe("around a list", () => {
    const tree = {
      s: [`<section><div lvt-guard><b>`, `</b><ul>`, `</ul></div></section>`],
      0: "1",
      1: { s: [`<li data-key="`, `"><input></li>`], d: [{ 0: "a" }, { 0: "b" }], m: { idKey: "0" } },
    };

    it.each([
      ["that does not change", {}],
      ["that gets a row", { 1: [["a", [{ 0: "c" }]]] }],
    ])("a listener gets all of the new HTML at its place, and the page gets what it writes: a list %s", (_, change) => {
      client.updateDOM(wrapper, tree);
      const li = wrapper.querySelector("li");
      wrapper.querySelector("input")!.value = "typed";
      let seen: unknown[] = [];
      wrapper.addEventListener("lvt:before-update", (e) => {
        const { to } = (e as CustomEvent).detail;
        seen = [to.parentElement.localName, to.querySelectorAll("li").length];
        to.setAttribute("style", "width: 9px");
        to.querySelector("b").textContent = "by the listener";
      });
      client.updateDOM(wrapper, { 0: "2", ...change });
      const rows = "1" in change ? 3 : 2;
      expect(seen).toEqual(["section", rows]);
      expect(wrapper.querySelector("div")!.getAttribute("style")).toBe("width: 9px");
      expect(wrapper.querySelector("b")!.textContent).toBe("by the listener");
      expect(wrapper.querySelectorAll("li")).toHaveLength(rows);
      expect(wrapper.querySelector("li")).toBe(li);
      expect(wrapper.querySelector("input")!.value).toBe("typed");
    });
  });

  describe("on a keyed row", () => {
    const rows = {
      s: [`<div class="rows">`, `</div>`],
      0: {
        s: [`<p data-key="`, `" lvt-guard>`, `</p>`],
        d: [
          { _k: "k1", 0: "k1", 1: "one" },
          { _k: "k2", 0: "k2", 1: "two" },
        ],
      },
    };

    it("guards a row that the server updates by key", () => {
      client.updateDOM(wrapper, rows);
      const k1 = wrapper.querySelector('[data-key="k1"]')!;
      k1.textContent = "typed";
      wrapper.addEventListener("lvt:before-update", (e) => {
        if ((e.target as Element).getAttribute("data-key") === "k1") {
          e.preventDefault();
        }
      });
      client.updateDOM(wrapper, {
        0: [
          ["u", "k1", { 1: "ONE" }],
          ["u", "k2", { 1: "TWO" }],
        ],
      });
      expect(wrapper.querySelector('[data-key="k1"]')).toBe(k1);
      expect(k1.textContent).toBe("typed");
      expect(wrapper.querySelector('[data-key="k2"]')!.textContent).toBe("TWO");
    });
  });
});
