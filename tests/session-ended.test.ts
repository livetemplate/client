import { LiveTemplateClient } from "../livetemplate-client";
import type { LiveTemplateClientOptions } from "../types";

class MockWebSocket {
  static CONNECTING = 0;
  static OPEN = 1;
  static CLOSING = 2;
  static CLOSED = 3;

  url: string;
  readyState: number = MockWebSocket.CONNECTING;
  onopen: ((event: Event) => void) | null = null;
  onmessage: ((event: MessageEvent) => void) | null = null;
  onclose: ((event: CloseEvent) => void) | null = null;
  onerror: ((event: Event) => void) | null = null;

  constructor(url: string) {
    this.url = url;
  }

  sent: string[] = [];

  send(data: string) {
    this.sent.push(data);
  }
  close() {
    this.readyState = MockWebSocket.CLOSED;
    if (this.onclose) {
      this.onclose(new CloseEvent("close", { code: 1000 }));
    }
  }

  simulateOpen() {
    this.readyState = MockWebSocket.OPEN;
    if (this.onopen) {
      this.onopen(new Event("open"));
    }
  }

  simulateMessage(message: unknown) {
    this.onmessage?.(new MessageEvent("message", { data: JSON.stringify(message) }));
  }

  simulateClose(code: number) {
    this.readyState = MockWebSocket.CLOSED;
    if (this.onclose) {
      this.onclose(new CloseEvent("close", { code }));
    }
  }
}

let mockSockets: MockWebSocket[] = [];

function installMockWebSocket() {
  mockSockets = [];
  const WS = jest.fn().mockImplementation((url: string) => {
    const sock = new MockWebSocket(url);
    mockSockets.push(sock);
    return sock;
  }) as any;
  WS.CONNECTING = 0;
  WS.OPEN = 1;
  WS.CLOSING = 2;
  WS.CLOSED = 3;
  (global as any).WebSocket = WS;
}

/** jsdom has no Response. */
function respond(text: string, status = 200, headers: Record<string, string> = {}): Response {
  const get = (name: string) => headers[name] ?? null;
  return { ok: status < 300, status, headers: { get }, text: async () => text, json: async () => JSON.parse(text) } as unknown as Response;
}

/** The answer to a request that is no HEAD. */
let answer: () => Response;
let requests: { method: string; url: string; body: unknown; page?: string }[];

function installFetchStub() {
  answer = () => respond("{}");
  requests = [];
  if (typeof (globalThis as any).fetch !== "function") {
    (globalThis as any).fetch = () => {};
  }
  jest.spyOn(globalThis as any, "fetch").mockImplementation((...args: unknown[]) => {
    const opts = args[1] as any;
    requests.push({ method: opts?.method, url: String(args[0]), body: opts?.body, page: opts?.headers?.["X-Lvt-Page"] });
    if (opts?.method === "HEAD") {
      return Promise.resolve(
        respond("", 200, { "X-LiveTemplate-WebSocket": "enabled", ...(String(args[0]).includes(OLD) && { "X-Lvt-Ended": "1" }) })
      );
    }
    return Promise.resolve(answer());
  });
}

const NAME = "n4bQgYhM47DEalDchYQTTH3lN8AFL_";
const OLD = "~cRQw9hZOk4AAaLGOLD0"; // the session, and when the page began
const NEW = "~cRQw9hZOk4AAaLGNEW0";
const ID = ".aaaaaaaaaaaaaaaaaaaaaa";
const refused = () => respond("The session of this page is over", 410, { "X-Lvt-Ended": "1" });

const FIELDS = '<input name="title" value="of the server"><input name="pass" data-lvt-redact="pass">';
const [BEFORE, AFTER] = FIELDS.split("of the server");
const TREE = { s: ["<main>" + BEFORE, AFTER + "<b>", "</b></main>"], "0": "of the server", "1": "hello" };
const first = (page: string) => ({ tree: TREE, wire: 4, page, meta: { success: true, errors: {}, capabilities: ["change"] } });

function createWrapper(page = NAME + NEW): HTMLDivElement {
  const wrapper = document.createElement("div");
  wrapper.setAttribute("data-lvt-id", "test-session");
  wrapper.setAttribute("data-lvt-page", page);
  wrapper.innerHTML = `<main>${FIELDS}<b>hello</b></main>`;
  document.body.appendChild(wrapper);
  return wrapper;
}

describe("The end of a session (close code 4001)", () => {
  let client: LiveTemplateClient;
  let loads: jest.SpyInstance;

  beforeEach(() => {
    jest.useFakeTimers();
    document.body.replaceChildren();
    sessionStorage.clear();
    installMockWebSocket();
    installFetchStub();
    history.replaceState(null, "", "/test?q=1#dialog");
  });

  afterEach(() => {
    client?.disconnect();
    jest.useRealTimers();
    jest.restoreAllMocks();
  });

  async function connect(options: LiveTemplateClientOptions = {}, page = NAME + NEW): Promise<void> {
    createWrapper(page);
    client = new LiveTemplateClient({ logLevel: "error", ...options });
    (client as any).heartbeatMs = 0;
    loads = jest.spyOn(client as any, "loadAgain").mockImplementation(() => {});
    const connected = client.connect();
    await jest.advanceTimersByTimeAsync(0);
    mockSockets[0].simulateOpen();
    await connected;
    mockSockets[0].simulateMessage(first(page + ID));
  }

  const field = (name: string) => document.querySelector<HTMLInputElement>(`[name="${name}"]`);

  function type(name: string, text: string): void {
    const el = field(name)!;
    el.focus();
    el.value = text;
    el.dispatchEvent(new Event("input", { bubbles: true }));
  }

  const everythingSent = () => JSON.stringify([mockSockets.map((s) => s.sent), requests]);

  const wait = (ms: number) => jest.advanceTimersByTimeAsync(ms);

  it("loads the page again after one second, one time", async () => {
    await connect();
    const disconnected = jest.fn();
    document.querySelector("[data-lvt-id]")!.addEventListener("lvt:disconnected", disconnected);
    mockSockets[0].simulateClose(4001);
    expect(disconnected).toHaveBeenCalledTimes(1);
    await wait(900);
    expect(loads).not.toHaveBeenCalled(); // the cookie of the sign-out can still be on its way
    await wait(200);
    expect(loads).toHaveBeenCalledTimes(1);
    await wait(1000);
    expect(loads).toHaveBeenCalledTimes(1);
  });

  it("does not load again after the other close codes", async () => {
    for (const code of [1000, 1001, 1006, 1012, 4000]) {
      await connect();
      mockSockets[0].simulateClose(code);
      await wait(5000);
      expect(loads).not.toHaveBeenCalled();
      client.disconnect();
      mockSockets = [];
      document.body.replaceChildren();
    }
  });

  it("with autoReconnect, loads again and does not connect before", async () => {
    await connect({ autoReconnect: true, reconnectDelay: 1 });
    mockSockets[0].simulateClose(4001);
    await wait(3000);
    expect(loads).toHaveBeenCalledTimes(1);
    expect(mockSockets).toHaveLength(1);
  });

  it("only connects again if a different page has the app inside", async () => {
    await connect({ updateDocumentTitle: false });
    mockSockets[0].simulateClose(4001);
    await wait(900);
    expect(mockSockets).toHaveLength(1);
    await wait(200);
    expect(loads).not.toHaveBeenCalled();
    expect(mockSockets).toHaveLength(2);
    mockSockets[1].simulateOpen();
    await wait(0);
    expect(client.isReady()).toBe(true);
  });

  it("takes all of the user out of a page that cannot load again", async () => {
    await connect({ updateDocumentTitle: false });
    type("pass", "SECRET");
    client.send({ action: "save", data: { pass: "SECRET" } });
    type("title", "SECRET"); // the save of it waits
    mockSockets[0].simulateClose(4001);
    expect(document.querySelector("[data-lvt-id]")!.childNodes).toHaveLength(0); // at once, nobody sees it
    await wait(1100);
    expect(mockSockets[1].url).toContain(`lvt-page=${NAME}~wait`); // it began again
    mockSockets[1].simulateOpen();
    await wait(0);
    mockSockets[1].simulateMessage(first(NAME + NEW + ID));
    await wait(5000);
    expect(field("title")!.value).toBe("of the server");
    expect(field("pass")!.value).toBe("");
    expect(everythingSent()).not.toContain("SECRET");
    type("title", "next");
    await wait(1000);
    expect(mockSockets[1].sent.join()).toContain("next");
  });

  it("does not load a page again that never had a connection, or that ends the session itself", async () => {
    for (const page of [NAME + OLD, NAME + OLD + "~end" + ID]) {
      createWrapper(page.replace(ID, ""));
      client = new LiveTemplateClient({ logLevel: "error" });
      loads = jest.spyOn(client as any, "loadAgain").mockImplementation(() => {});
      void client.connect();
      await wait(0);
      mockSockets[0].simulateOpen();
      await wait(0);
      if (page.includes(".")) mockSockets[0].simulateMessage(first(page));
      mockSockets[0].simulateClose(4001);
      await wait(1100);
      expect(loads).not.toHaveBeenCalled();
      expect(mockSockets[1].url).toContain(`lvt-page=${NAME}${page.includes("~end") ? "~end" : ""}~wait`);
      client.disconnect();
      mockSockets = [];
      document.body.replaceChildren();
    }
  });

  it("does the same when the server refuses a request over HTTP", async () => {
    await connect();
    mockSockets[0].simulateClose(1006);
    type("title", "SECRET");
    answer = refused;
    client.send({ action: "save", data: {} });
    await wait(0);
    expect(document.querySelector("[data-lvt-id]")!.childNodes).toHaveLength(0);
    await wait(1100);
    expect(loads).toHaveBeenCalledTimes(1);
    expect(everythingSent()).not.toContain("SECRET");
  });

  it("sends the later time that core gives over HTTP, and keeps the text", async () => {
    await connect();
    mockSockets[0].simulateClose(1006);
    type("title", "mine");
    const later = NAME + "~cRQw9hZOk4AAaLGNEW1" + ID;
    answer = () => respond("{}", 200, { "X-Lvt-Page": later });
    const send = async () => {
      client.send({ action: "save", data: {} });
      await wait(0);
      return requests.filter((r) => r.method === "POST").pop()!.page;
    };
    expect(await send()).toBe(NAME + NEW + ID);
    expect(await send()).toBe(later);
    expect(field("title")!.value).toBe("mine");
  });

  it("does the same without a WebSocket at all", async () => {
    createWrapper(NAME + OLD);
    client = new LiveTemplateClient({ logLevel: "error" });
    answer = refused;
    const fetched = (globalThis as any).fetch;
    fetched.mockImplementationOnce(() => Promise.resolve(respond("", 200, { "X-LiveTemplate-WebSocket": "disabled" })));
    void client.connect();
    await wait(0);
    expect(document.querySelector("[data-lvt-id]")!.childNodes).toHaveLength(0);
    const gets = requests.filter((r) => r.method === "GET");
    expect(gets).toHaveLength(1); // no second one without the name, because this would work
    await wait(1100);
    expect(mockSockets).toHaveLength(1);
  });

  it("drops an event that waits, also without an update between", async () => {
    await connect({ updateDocumentTitle: false });
    const input = document.createElement("input");
    input.setAttribute("lvt-on:input", "search");
    input.setAttribute("lvt-mod:debounce", "3000");
    input.name = "q";
    document.querySelector("main")!.append(input);
    input.value = "SECRET";
    input.dispatchEvent(new Event("input", { bubbles: true }));
    mockSockets[0].simulateClose(4001);
    await wait(1100);
    mockSockets[1].simulateOpen();
    await wait(5000);
    expect(everythingSent()).not.toContain("SECRET");
  });

  it("the page that ended the session itself stays without the text of the user", async () => {
    await connect();
    type("pass", "SECRET");
    client.send({ action: "save", data: { pass: "SECRET" } });
    expect(sessionStorage.getItem("lvt-redact:test-session:pass")).toBe("SECRET");
    type("title", "SECRET");
    const later = NAME + "~cRQw9hZOk4AAaLGNEW1";
    mockSockets[0].simulateMessage({ tree: { "1": "bye" }, page: later + ID, meta: { success: true, errors: {} } });
    await wait(5000);
    expect(field("title")!.value).toBe("of the server");
    expect(field("pass")!.value).toBe("");
    expect(sessionStorage).toHaveLength(0);
    expect(document.querySelector("b")!.textContent).toBe("bye");
    expect(everythingSent()).not.toContain("SECRET");
    expect(mockSockets).toHaveLength(1);
    expect(document.querySelector("[data-lvt-id]")!.getAttribute("data-lvt-page")).toBe(later);
  });

  it("keeps the text after a new connection of the same session, and after a sign-in", async () => {
    await connect();
    type("title", "mine");
    for (const page of [NAME + NEW + ID, NAME + "~aaaaaaaaaaaAaLGNEW1" + ID]) {
      mockSockets[0].simulateMessage({ tree: { "1": page }, page, meta: { success: true, errors: {} } });
      expect(field("title")!.value).toBe("mine");
    }
  });

  it("asks before it shows a redacted value on the next page", async () => {
    for (const [stamp, kept] of [[NEW, "SECRET"], [OLD, ""]]) {
      await connect({}, NAME + stamp);
      type("pass", "SECRET");
      client.send({ action: "save", data: { pass: "SECRET" } });
      client.disconnect();
      document.body.replaceChildren();
      mockSockets = [];
      requests = [];
      await connect({}, NAME + "~bbbbbbbbbbbAaLGNEW2"); // the browser loads the page, and the login is a different one
      expect(requests[0].url).toContain(`lvt-page=${NAME}${stamp}`);
      expect(field("pass")!.value).toBe(kept);
      client.disconnect();
      document.body.replaceChildren();
      mockSockets = [];
      sessionStorage.clear();
    }
  });

  it("asks for a redacted value after a link too, without a WebSocket", async () => {
    await connect({}, NAME + OLD);
    type("pass", "SECRET");
    client.send({ action: "save", data: { pass: "SECRET" } });
    (client as any).useHTTP = true;
    (client as any).handleNavigationResponse(`<div data-lvt-id="test-session" data-lvt-page="${NAME + NEW}">${FIELDS}</div>`, location.href);
    await wait(0);
    expect(sessionStorage).toHaveLength(0);
  });

  it("removes the values that an older client kept for all tabs", async () => {
    localStorage.setItem("lvt-redact:test-session:pass", "SECRET");
    localStorage.setItem("of the app", "stays");
    await connect();
    expect(field("pass")!.value).toBe("");
    expect(Object.keys(localStorage)).toEqual(["of the app"]);
    localStorage.clear();
  });

  it("does not stop a page load that already runs", async () => {
    await connect();
    window.dispatchEvent(new Event("beforeunload")); // the browser sends the form of the sign-out
    mockSockets[0].simulateClose(4001);
    await wait(1100);
    expect(loads).not.toHaveBeenCalled();
    expect(mockSockets).toHaveLength(2); // if the answer was a file, the page stays, and it is fresh
  });

  it("loads again if the page stayed after a page load that was cancelled long ago", async () => {
    await connect();
    window.dispatchEvent(new Event("beforeunload"));
    await wait(40_000);
    mockSockets[mockSockets.length - 1].simulateClose(4001);
    await wait(1100);
    expect(loads).toHaveBeenCalledTimes(1);
  });

  it("does nothing if the app disconnected in the meantime", async () => {
    await connect();
    mockSockets[0].simulateClose(4001);
    client.disconnect();
    await wait(5000);
    expect(loads).not.toHaveBeenCalled();
    expect(mockSockets).toHaveLength(1);
  });
});
