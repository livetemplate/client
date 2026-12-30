import { LiveTemplateClient } from "../livetemplate-client";
import { installFetchStub, installMockWebSocket, mockSockets } from "./helpers/mock-connect";

// The server sends "title" when a page's <title> is built from template
// data and its text changed (tree update specification §2.6).

describe("LiveTemplateClient live title", () => {
  let client: LiveTemplateClient;

  beforeEach(() => {
    jest.useFakeTimers();
    document.body.replaceChildren();
    document.title = "Inbox";
    installMockWebSocket();
    installFetchStub();
    history.replaceState(null, "", "/test");
  });

  afterEach(() => {
    client?.disconnect();
    jest.useRealTimers();
    jest.restoreAllMocks();
  });

  async function connected(options: { embedded?: boolean } = {}): Promise<void> {
    const wrapper = document.createElement("div");
    wrapper.setAttribute("data-lvt-id", "test-live-title");
    wrapper.innerHTML = "<p>3 unread</p>";
    document.body.appendChild(wrapper);
    client = new LiveTemplateClient({ logLevel: "error", ...options });
    const connecting = client.connect();
    await jest.advanceTimersByTimeAsync(0);
    mockSockets[0]?.simulateOpen();
    await connecting;
    (client as any).wrapperElement = wrapper;
  }

  function receive(message: object): void {
    (client as any).receive(JSON.stringify({
      tree: { s: ["<p>", "</p>"], 0: "x" },
      meta: { success: true, errors: {} },
      ...message,
    }));
  }

  it("sets document.title from an update that carries one", async () => {
    await connected();
    receive({ title: "(3) Inbox" });
    expect(document.title).toBe("(3) Inbox");
  });

  it("sets it also if a form has the name title, which hides document.title", async () => {
    await connected();
    const title = () => Object.getOwnPropertyDescriptor(Document.prototype, "title")!.get!.call(document);
    // The browser does this, and jsdom does not.
    Object.defineProperty(document, "title", { value: document.createElement("form"), configurable: true });
    try {
      receive({ title: "(3) Inbox" });
    } finally {
      delete (document as any).title;
    }
    expect(title()).toBe("(3) Inbox");
  });

  it("leaves the title alone when an update carries none", async () => {
    await connected();
    receive({ title: "(3) Inbox" });
    receive({});
    expect(document.title).toBe("(3) Inbox");
  });

  it("sets an empty title the server sends", async () => {
    await connected();
    receive({ title: "" });
    expect(document.title).toBe("");
  });

  it("shows markup in the title as text", async () => {
    await connected();
    receive({ title: "Tom & <b>Jerry</b>" });
    expect(document.title).toBe("Tom & <b>Jerry</b>");
    expect(document.head.querySelector("b")).toBeNull();
  });

  it("gives <html> the attributes that an update changes", async () => {
    document.documentElement.lang = "en";
    await connected();
    receive({ tags: { html: { lang: "de", "data-theme": "dark" } } });
    receive({ tree: { 0: "y" }, tags: { html: { "data-theme": null } } });
    expect([...document.documentElement.attributes].map((a) => `${a.name}=${a.value}`)).toEqual(["lang=de"]);
    document.documentElement.removeAttribute("lang");
  });

  it("sets the title from an action's HTTP response too", async () => {
    await connected();
    (globalThis.fetch as jest.Mock).mockImplementation(() =>
      Promise.resolve({
        ok: true,
        status: 200,
        text: async () => JSON.stringify({
          tree: { s: ["<p>", "</p>"], 0: "0 unread" },
          meta: { success: true, errors: {} },
          title: "Inbox · read",
        }),
      })
    );
    const logged = jest.spyOn((client as any).logger, "error");
    await (client as any).sendHTTP({ action: "read" });
    expect(logged).not.toHaveBeenCalled();
    expect(document.title).toBe("Inbox · read");
  });

  describe("with embedded: true", () => {
    // An app embedded in a page that it does not own, as a docs page that
    // embeds a widget: the host page keeps its own title.

    it("leaves document.title alone on a WebSocket update", async () => {
      await connected({ embedded: true });
      receive({ title: "(3) Inbox" });
      expect(document.title).toBe("Inbox");
    });

    it("leaves the attributes of <html> alone", async () => {
      await connected({ embedded: true });
      receive({ tags: { html: { lang: "de" } } });
      expect(document.documentElement.attributes).toHaveLength(0);
    });

    it("still applies the tree of that update", async () => {
      await connected({ embedded: true });
      receive({ title: "(3) Inbox" });
      expect(document.body.textContent).toContain("x");
    });

    it("leaves document.title alone on an action's HTTP response", async () => {
      await connected({ embedded: true });
      (globalThis.fetch as jest.Mock).mockImplementation(() =>
        Promise.resolve({
          ok: true,
          status: 200,
          text: async () => JSON.stringify({
            tree: { s: ["<p>", "</p>"], 0: "0 unread" },
            meta: { success: true, errors: {} },
            title: "Inbox · read",
          }),
        })
      );
      await (client as any).sendHTTP({ action: "read" });
      expect(document.title).toBe("Inbox");
    });
  });
});
