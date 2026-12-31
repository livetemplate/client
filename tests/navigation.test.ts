import { LiveTemplateClient } from "../livetemplate-client";

describe("a click on a link that is for the browser", () => {
  let client: LiveTemplateClient;

  beforeEach(() => {
    history.replaceState(null, "", "/here");
    document.body.innerHTML = `<div data-lvt-id="links">
      <a id="path" href="/other">x</a><a id="query" href="/here?a=1">x</a><a id="dialog" href="#d">x</a><dialog id="d"></dialog>
    </div>`;
    client = new LiveTemplateClient();
    const wrapper = document.querySelector("[data-lvt-id]")!;
    (client as any).wrapperElement = wrapper;
    jest.spyOn(client as any, "sendNavigate").mockReturnValue(true);
    jest.spyOn((client as any).webSocketManager, "getReadyState").mockReturnValue(1);
    (client as any).linkInterceptor.setup(wrapper);
  });

  afterEach(() => {
    (client as any).linkInterceptor.teardownForWrapper("links");
    document.body.innerHTML = "";
    history.replaceState(null, "", "/");
  });

  /** Clicks, and says if the client cancelled the click. */
  function cancels(id: string, init: MouseEventInit): boolean {
    let cancelled = false;
    const stop = (e: Event) => {
      cancelled = e.defaultPrevented;
      e.preventDefault(); // jsdom cannot navigate
    };
    window.addEventListener("click", stop, { once: true });
    document.getElementById(id)!.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true, ...init }));
    return cancelled;
  }

  const requested = () => (client as any).sendNavigate.mock.calls.length;

  describe.each(["path", "query", "dialog"])("%s", (id) => {
    it.each([{ ctrlKey: true }, { metaKey: true }, { shiftKey: true }, { altKey: true }, { button: 1 }])(
      "with %j: the client does nothing",
      (init) => {
        expect(cancels(id, init)).toBe(false);
        expect(requested()).toBe(0);
        expect(location.hash).toBe("");
      }
    );
  });

  it("a usual click: the browser opens a different path, and the client changes the query", () => {
    expect(cancels("path", {})).toBe(false);
    expect(cancels("query", {})).toBe(true);
    expect(requested()).toBe(1);
  });

  it("does not navigate if a script of the page cancelled the click", () => {
    const link = document.getElementById("query")!;
    link.onclick = () => false;
    cancels("query", {});
    expect(requested()).toBe(0);
  });
});
