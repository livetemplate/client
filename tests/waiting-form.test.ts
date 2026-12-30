/**
 * A submitted form waits, locked, for the reply to its action. These tests
 * send no good reply: the server refuses, the request fails, or an update of
 * someone else arrives first.
 */

import { LiveTemplateClient } from "../livetemplate-client";
import { installFetchStub, installMockWebSocket, mockSockets } from "./helpers/mock-connect";
import { press, type } from "./helpers/user";

const PAGE =
  `<button type="button" name="other">Other</button>` +
  `<form name="save"><fieldset><input name="note"><button lvt-form:disable-with="Saving">Save</button></fieldset></form><p>`;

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
    (client as any).receive(JSON.stringify(message));
  }

  async function submit(text = "typed"): Promise<void> {
    input().value = text;
    const submitter = form().querySelector("button");
    form().dispatchEvent(new SubmitEvent("submit", { bubbles: true, cancelable: true, submitter }));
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
      ["an answer that is not JSON", () => Promise.resolve({ ok: true, text: async () => "<html>" })],
    ])("opens with its text after %s", async (_, answer) => {
      fetchMock.mockImplementation(answer as any);
      await submit();
      expectOpenWithText();
      expect(events).toEqual(refused("save"));
    });

    // A page can put its own function in place of client.send, for example to open
    // another page after a delete.
    it("opens after a failure, also when the page has replaced client.send", async () => {
      const seen: any[] = [];
      const send = client.send.bind(client);
      client.send = (message) => {
        seen.push(message.action);
        send(message);
      };
      fetchMock.mockImplementation(() => Promise.reject(new TypeError("Failed to fetch")));
      wrapper.querySelector<HTMLButtonElement>("button[name=other]")!.click();
      await submit();
      expect(seen).toEqual(["other", "save"]);
      expectOpenWithText();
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

    describe("when the socket drops before the answer", () => {
      let answer!: (response: unknown) => void;

      function expectLocked(): void {
        expect(form().getAttribute("aria-busy")).toBe("true");
        expect(form().querySelector("fieldset")!.disabled).toBe(true);
        expect(form().querySelector("button")!.disabled).toBe(true);
        expect(input().value).toBe("typed");
        expect(events).toEqual([]);
      }

      beforeEach(async () => {
        fetchMock.mockImplementation((_url, options) =>
          options?.method === "HEAD"
            ? Promise.resolve(new Response(null, { headers: { "X-LiveTemplate-WebSocket": "enabled" } }))
            : new Promise((resolve) => (answer = resolve))
        );
        await submit();
        wrapper.dispatchEvent(new Event("lvt:disconnected"));
        expectLocked();

        const reconnecting = (client as any).performVisibilityReconnect();
        await jest.advanceTimersByTimeAsync(0);
        mockSockets[mockSockets.length - 1].simulateOpen();
        await reconnecting;
        receive({ tree: { s: [PAGE, "</p>"], 0: "two" }, meta: { success: true, errors: {} } });
        expect(wrapper.querySelector("p")!.textContent).toBe("two");
        expectLocked();
      });

      it("opens with its text after a failure", async () => {
        answer({ ok: false, status: 500 });
        await jest.advanceTimersByTimeAsync(1);
        expect(form().hasAttribute("aria-busy")).toBe(false);
        expect(form().querySelector("fieldset")!.disabled).toBe(false);
        expect(input().value).toBe("typed");
        expect(events).toEqual(refused("save"));
      });

      it("opens without its text after a success", async () => {
        answer({ ok: true, text: async () => JSON.stringify({ tree: {}, meta: { success: true, errors: {}, action: "save" } }) });
        await jest.advanceTimersByTimeAsync(1);
        expect(form().hasAttribute("aria-busy")).toBe(false);
        expect(input().value).toBe("");
        expect(events.map((e) => e.split(" ")[0])).toEqual(["lvt:done", "lvt:success"]);
      });
    });

    it("opens a form when the app disconnects", async () => {
      fetchMock.mockImplementation(() => new Promise(() => {}));
      await submit();
      client.disconnect();
      expect(form().hasAttribute("aria-busy")).toBe(false);
      expect(events).toEqual([]);
    });

    const page = (url: string, type: string, body: unknown) => ({
      ok: true,
      redirected: true,
      url,
      headers: new Map([["Content-Type", type]]),
      text: async () => (type === "text/html" ? "<html>" : JSON.stringify(body)),
    });
    const firstTree = { tree: { s: ["<h1>Done</h1>"] }, meta: { success: true, errors: {} } };

    it.each([
      ["a plain page", page("https://app.test/done", "text/html", null)],
      ["a live page of another origin", page("https://app.test/done", "application/json", firstTree)],
      ["a page with JSON of its own", page("https://app.test/done", "application/json", { error: "sign in" })],
    ])("goes to %s after a redirect", async (_, answer) => {
      const goTo = jest.spyOn(client as any, "performFullNavigation").mockImplementation(() => {});
      fetchMock.mockResolvedValue(answer);
      await submit();
      expect(goTo).toHaveBeenCalledWith("https://app.test/done");
      expect(wrapper.querySelector("p")!.textContent).toBe("one");
      expect(events).toEqual([]);
    });

    it.each([
      ["a redirect to the same page", () => page(new URL("/test", location.href).href, "application/json", { ...firstTree, tree: { 0: "two" } })],
      // A server or a proxy can send the post on to another address, with status 307 or 308.
      ["an answer from another address", () => page("https://app.test/test/", "application/json", { tree: { 0: "two" }, meta: { success: true, errors: {}, action: "save" } })],
    ])("applies %s", async (_, answer) => {
      const goTo = jest.spyOn(client as any, "performFullNavigation").mockImplementation(() => {});
      fetchMock.mockResolvedValue(answer());
      await submit();
      expect(goTo).not.toHaveBeenCalled();
      expect(wrapper.querySelector("p")!.textContent).toBe("two");
      expect(events.map((e) => e.split(" ")[0])).toEqual(["lvt:done", "lvt:success"]);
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
      // M5e decision 7: a locked form goes a second time only without its locked button, and after typing.
      input().dispatchEvent(new Event("input", { bubbles: true }));
      form().dispatchEvent(new SubmitEvent("submit", { bubbles: true, cancelable: true }));
      await jest.advanceTimersByTimeAsync(1);
      expect(fetchMock.mock.calls.filter(([, o]) => o?.method === "POST")).toHaveLength(2);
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
      ["{}", { tree: {}, answers: 1 }],
      ["null, from an older core that gives no number", { tree: null }],
    ])("opens with its text after a refusal with the tree %s", async (_, message) => {
      await submit();
      receive({ ...message, meta: { success: false, errors: { _rate_limit: "Too many requests." } } });
      expectOpenWithText();
      expect(events.map((e) => e.split(" ")[0])).toEqual(["lvt:done", "lvt:error"]);
      expect(wrapper.querySelector("p")!.textContent).toBe("one");
    });

    it("stays closed with its text when the end of an upload has its own reply", async () => {
      await submit();
      receive({
        tree: { 0: "The disk is full." },
        meta: { success: false, errors: { _general: "The disk is full." }, action: "upload_photo_complete" },
      });
      expect(wrapper.querySelector("p")!.textContent).toBe("The disk is full.");
      expect(form().getAttribute("aria-busy")).toBe("true");
      expect(input().value).toBe("typed");
      expect(events).toEqual([]);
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

  // A lock of the events code that stays would block the next submit of this form (M5e decision 7).
  it.each<[string, () => void | Promise<unknown>]>([
    ["an accepted answer", () => receive({ tree: {}, meta: { success: true, errors: {}, action: "save" }, answers: 1 })],
    ["a refused answer", () => receive({ tree: {}, meta: { success: false, errors: {}, action: "save" }, answers: 1 })],
    ["an answer from an older core, without a number", () => receive({ tree: {}, meta: { success: true, errors: {}, action: "save" } })],
    ["no answer before the answer to a later action", () => {
      wrapper.querySelector<HTMLButtonElement>("button[name=other]")!.click();
      receive({ tree: {}, meta: { success: true, errors: {}, action: "other" }, answers: 2 });
    }],
    ["a socket that closes", () => mockSockets[0].close()],
  ])("goes again with the same text after %s", async (_, end) => {
    const sent = jest.spyOn(client, "send");
    const saves = () => sent.mock.calls.filter(([m]: any) => m.action === "save").length;
    await submit();
    await submit();
    expect(saves()).toBe(1);
    await end();
    await jest.advanceTimersByTimeAsync(1);
    await submit();
    expect(saves()).toBe(2);
  });

  // With a return value of its own, a replaced send must not give the act back to the browser.
  it.each([[undefined], [false], [true]])("a send of the page that returns %s: the act takes the save that waits", async (answer) => {
    receive({ tree: { s: [`<input name="q" lvt-on:keydown="search" lvt-key="Enter">`] }, meta: { success: true, errors: {}, capabilities: ["change"] } });
    const seen: string[] = [];
    client.send = ((message: any) => (seen.push(message.action), answer)) as any;
    const field = wrapper.querySelector<HTMLInputElement>("[name=q]")!;
    type(field, "x");
    press(field, "Enter");
    await jest.advanceTimersByTimeAsync(400);
    expect(seen).toEqual(["search"]);
  });
});
