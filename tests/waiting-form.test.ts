/**
 * A submitted form waits, locked, for the reply to its action. These tests
 * send no good reply: the server refuses, the request fails, or an update of
 * someone else arrives first.
 */

import { LiveTemplateClient } from "../livetemplate-client";
import { installFetchStub, installMockWebSocket, mockSockets } from "./helpers/mock-connect";

const PAGE =
  `<button type="button" name="other">Other</button>` +
  `<form name="save"><fieldset><input name="note"><button>Save</button></fieldset></form><p>`;

describe("a form that waits for its reply", () => {
  let client: LiveTemplateClient;
  let wrapper: HTMLElement;
  let events: string[];
  const listeners: [string, (e: Event) => void][] = [];

  beforeEach(async () => {
    jest.useFakeTimers();
    installMockWebSocket();
    installFetchStub();
    history.replaceState(null, "", "/test");
    wrapper = document.createElement("div");
    wrapper.setAttribute("data-lvt-id", "waiting-form");
    document.body.replaceChildren(wrapper);
    client = new LiveTemplateClient({ logLevel: "silent" } as any);
    const connecting = client.connect();
    await jest.advanceTimersByTimeAsync(0);
    mockSockets[0].simulateOpen();
    await connecting;
    receive({ tree: { s: [PAGE, "</p>"], 0: "one" }, meta: { success: true, errors: {} } });
    (client as any).loadingIndicator.enablePerActionIndicator(0);

    events = [];
    for (const type of ["lvt:done", "lvt:success", "lvt:error"]) {
      const listen = (e: Event) => events.push(`${type} ${JSON.stringify((e as CustomEvent).detail)}`);
      document.addEventListener(type, listen, true);
      listeners.push([type, listen]);
    }
  });

  afterEach(() => {
    for (const [type, listen] of listeners.splice(0)) document.removeEventListener(type, listen, true);
    client.disconnect();
    jest.useRealTimers();
    jest.restoreAllMocks();
  });

  const form = () => wrapper.querySelector("form")!;
  const input = () => wrapper.querySelector<HTMLInputElement>("input[name=note]")!;
  const bar = () => document.querySelector(".lvt-loading-bar");

  function receive(message: object): void {
    (client as any).handleWebSocketPayload(message);
  }

  async function submit(text = "typed"): Promise<void> {
    input().value = text;
    form().dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
    await jest.advanceTimersByTimeAsync(1);
  }

  function expectWaiting(): void {
    expect(form().getAttribute("aria-busy")).toBe("true");
    expect(form().querySelector("fieldset")!.disabled).toBe(true);
    expect(input().value).toBe("typed");
    expect(bar()).not.toBeNull();
  }

  function expectOpenWithText(): void {
    expect(form().hasAttribute("aria-busy")).toBe(false);
    expect(form().querySelector("fieldset")!.disabled).toBe(false);
    expect(input().value).toBe("typed");
    expect(bar()).toBeNull();
  }

  const refused = (action: string) => {
    const detail = JSON.stringify({
      success: false,
      errors: { _general: "The request failed. Please try again." },
      action,
    });
    return [`lvt:done ${detail}`, `lvt:error ${detail}`];
  };

  describe("over HTTP", () => {
    let fetchMock: jest.Mock;

    beforeEach(() => {
      (client as any).useHTTP = true;
      fetchMock = globalThis.fetch as jest.Mock;
    });

    it.each([
      ["status 500", () => Promise.resolve({ ok: false, status: 500, text: async () => "no" })],
      ["a network error", () => Promise.reject(new TypeError("Failed to fetch"))],
      ["an answer that is not JSON", () => Promise.resolve({ ok: true, json: () => Promise.reject(new SyntaxError()) })],
    ])("opens with its text after %s", async (_, answer) => {
      fetchMock.mockImplementation(answer as any);
      await submit();
      expectOpenWithText();
      expect(events).toEqual(refused("save"));
    });

    it("opens when the post of its file fails", async () => {
      const file = document.createElement("input");
      file.type = "file";
      file.name = "doc";
      Object.defineProperty(file, "files", { value: [new File(["bytes"], "a.txt")] });
      form().append(file);
      fetchMock.mockImplementation(() => Promise.reject(new TypeError("Failed to fetch")));
      await submit();
      expectOpenWithText();
      expect(events).toEqual(refused("save"));
    });

    it("tells the app of the failure also when the socket dropped first", async () => {
      let fail!: (reason: unknown) => void;
      fetchMock.mockImplementation(() => new Promise((_, reject) => (fail = reject)));
      await submit();
      wrapper.dispatchEvent(new Event("lvt:disconnected"));
      expect(events).toEqual([]);
      fail(new TypeError("Failed to fetch"));
      await jest.advanceTimersByTimeAsync(1);
      expectOpenWithText();
      expect(events).toEqual(refused("save"));
    });

    it("goes to the page of a redirect", async () => {
      const goTo = jest.spyOn(client as any, "performFullNavigation").mockImplementation(() => {});
      fetchMock.mockResolvedValue({
        ok: true,
        redirected: true,
        url: "https://app.test/done",
        headers: new Map([["Content-Type", "text/html"]]),
        json: () => Promise.reject(new SyntaxError()),
      });
      await submit();
      expect(goTo).toHaveBeenCalledWith("https://app.test/done");
      expect(events).toEqual([]);
    });

    it("keeps waiting when the request of another element fails", async () => {
      let answerForm!: (response: unknown) => void;
      fetchMock.mockImplementationOnce(() => new Promise((resolve) => (answerForm = resolve)));
      await submit();
      fetchMock.mockImplementationOnce(() => Promise.reject(new TypeError("Failed to fetch")));
      const requests = fetchMock.mock.calls.length;
      wrapper.querySelector<HTMLButtonElement>("button[name=other]")!.click();
      await jest.advanceTimersByTimeAsync(1);
      expect(fetchMock).toHaveBeenCalledTimes(requests + 1);
      expectWaiting();
      expect(events).toEqual([]);

      answerForm({ ok: false, status: 500 });
      await jest.advanceTimersByTimeAsync(1);
      expectOpenWithText();
    });

    it("keeps waiting when an earlier request of the same form fails", async () => {
      const answers: ((response: unknown) => void)[] = [];
      fetchMock.mockImplementation(() => new Promise((resolve) => answers.push(resolve)));
      await submit();
      await submit();
      answers[0]({ ok: false, status: 500 });
      await jest.advanceTimersByTimeAsync(1);
      expectWaiting();
      answers[1]({ ok: false, status: 500 });
      await jest.advanceTimersByTimeAsync(1);
      expectOpenWithText();
    });
  });

  describe("over the WebSocket", () => {
    it.each([
      ["{}", {}],
      ["null, from an older core", null],
    ])("opens with its text after a refusal with the tree %s", async (_, tree) => {
      await submit();
      receive({ tree, meta: { success: false, errors: { _rate_limit: "Too many requests." } } });
      expectOpenWithText();
      expect(events.map((e) => e.split(" ")[0])).toEqual(["lvt:done", "lvt:error"]);
      expect(wrapper.querySelector("p")!.textContent).toBe("one");
    });

    it("changes the page and tells the app when an upload failed", async () => {
      await submit();
      receive({
        tree: { 0: "The disk is full." },
        meta: { success: false, errors: { _general: "The disk is full." }, action: "upload_photo_complete" },
      });
      expect(wrapper.querySelector("p")!.textContent).toBe("The disk is full.");
      expectOpenWithText();
      expect(events.map((e) => e.split(" ")[0])).toEqual(["lvt:done", "lvt:error"]);
    });

    it("waits through an update without meta, which changes the page", async () => {
      await submit();
      receive({ tree: { 0: "two" } });
      expect(wrapper.querySelector("p")!.textContent).toBe("two");
      expectWaiting();
      expect(events).toEqual([]);

      receive({ tree: { 0: "three" }, meta: { success: true, errors: {}, action: "save" } });
      expect(form().hasAttribute("aria-busy")).toBe(false);
      expect(input().value).toBe("");
      expect(bar()).toBeNull();
    });
  });
});
