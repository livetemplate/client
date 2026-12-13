import { LiveTemplateClient } from "../livetemplate-client";

// One update appends to two sibling ranges: an unkeyed one that was empty
// (rebuilt through morphdom) and a keyed one (applied in place). The new
// unkeyed row lands before the keyed container, which used to make morphdom
// pair the containers by position and empty the keyed list.
describe("one update that appends to an unkeyed and a keyed range", () => {
  beforeEach(() => {
    jest.spyOn(console, "debug").mockImplementation(() => {});
    document.body.innerHTML = `<div data-lvt-id="mixed"></div>`;
  });
  afterEach(() => jest.restoreAllMocks());

  it("keeps the keyed rows and adds both new rows", () => {
    const wrapper = document.body.firstElementChild as HTMLElement;
    const client = new LiveTemplateClient();
    client.updateDOM(wrapper, {
      s: ["<form></form>", '<div class="list">', "</div>"],
      0: { d: [], s: [""] },
      1: {
        d: [
          { 0: "a", 1: "A" },
          { 0: "b", 1: "B" },
        ],
        s: ['<p data-key="', '">', "</p>"],
        m: { idKey: "0" },
      },
    } as any);
    const keyed = () =>
      Array.from(wrapper.querySelectorAll(".list p")).map((p) => p.textContent);
    expect(keyed()).toEqual(["A", "B"]);

    client.updateDOM(wrapper, {
      0: [["a", [{ 0: "new slip" }], ['<div class="card">', "</div>"], {}]],
      1: [["a", [{ 0: "c", 1: "C" }]]],
    } as any);

    expect(wrapper.querySelector(".card")?.textContent).toBe("new slip");
    expect(keyed()).toEqual(["A", "B", "C"]);
  });
});
