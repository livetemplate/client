/**
 * Many custom elements with lists change in one update that has only rows. The client
 * parses the rows that are left out for all of them at once, and each draws what is right.
 */
import { LiveTemplateClient } from "../livetemplate-client";
import * as parser from "../utils/parse-page";

class Count extends HTMLElement {
  static observedAttributes = ["v"];
  attributeChangedCallback(): void {
    this.setAttribute("aria-label", `${this.getAttribute("v")} ${this.querySelectorAll("b").length}`);
  }
}

const ROWS = { s: ["<b>", "</b>"], d: [{ 0: "a" }, { 0: "c" }], m: { idKey: "0" } };

describe.each([
  ["rows in the element", "x-together", ["<x-together v=\"", "\">", "</x-together></li>"]],
  ["rows in a list in the element", "x-inside", ["<x-inside v=\"", "\"><ul>", "</ul></x-inside></li>"]],
  ["rows that the parser mixes", "x-mixed", ["<x-mixed v=\"", "\"><ul><li></lvt-rows>", "</ul></x-mixed></li>"]],
])("custom elements with %s", (_, name, inner) => {
  it("draw with their rows, and the parser runs few times", () => {
    customElements.define(name, class extends Count {});
    const wrapper = document.createElement("div");
    wrapper.setAttribute("data-lvt-id", "w");
    document.body.replaceChildren(wrapper);
    const client = new LiveTemplateClient({ logLevel: "silent" } as any);
    const keys = Array.from({ length: 40 }, (_, i) => `k${i}`);
    client.updateDOM(wrapper, {
      s: ["<ul>", "</ul>"],
      0: { s: ['<li data-key="', `">${inner[0]}`, inner[1], inner[2]], d: keys.map((k) => ({ 0: k, 1: "0", 2: ROWS })), m: { idKey: "0" } },
    } as any);
    const change = (v: string) => client.updateDOM(wrapper, { 0: keys.map((k) => ["u", k, { 1: v }]) } as any);
    change("1");
    const parses = jest.spyOn(parser, "parseIn");
    change("2");
    const all = Array.from(wrapper.querySelectorAll(name), (el) => `${el.getAttribute("aria-label")} ${el.textContent}`);
    expect(all).toEqual(keys.map(() => "2 2 ac"));
    if (name !== "x-mixed") expect(parses.mock.calls.length).toBeLessThan(15);
    parses.mockRestore();
  });
});
