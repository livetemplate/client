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

  simulateClose(code: number, reason = "") {
    this.readyState = MockWebSocket.CLOSED;
    if (this.onclose) {
      this.onclose(new CloseEvent("close", { code, reason }));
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
  return { ok: status < 300, status, url: location.href, headers: { get, has: (name: string) => name in headers }, text: async () => text, json: async () => JSON.parse(text) } as unknown as Response;
}

/** The answer to a request that is no HEAD. */
let answer: () => Response;
let requests: { method: string; url: string; body: unknown; page?: string; asks: boolean }[];
/** What core says to the question of a page if its person is still there. */
let who: () => Response;
const HERE = { "X-LiveTemplate-WebSocket": "enabled" };
const same = () => respond("", 200, HERE);
const other = () => respond("", 410, { ...HERE, "X-Lvt-Ended": NEXT });
const later = () => respond("", 410, { ...HERE, "X-Lvt-Ended": "~" });

function installFetchStub() {
  answer = () => respond("{}");
  who = other;
  requests = [];
  if (typeof (globalThis as any).fetch !== "function") {
    (globalThis as any).fetch = () => {};
  }
  jest.spyOn(globalThis as any, "fetch").mockImplementation((...args: unknown[]) => {
    const opts = args[1] as any;
    const asks = opts?.headers?.["X-Lvt-Ask"] === "1";
    requests.push({ method: opts?.method, url: String(args[0]), body: opts?.body, page: opts?.headers?.["X-Lvt-Page"], asks });
    if (asks) return Promise.resolve().then(who);
    if (opts?.method === "HEAD") {
      return Promise.resolve(
        respond("", 200, { ...HERE, ...(opts.headers?.["X-Lvt-Page"] && { "X-Lvt-Ended": NEXT }) })
      );
    }
    return Promise.resolve(answer());
  });
}

const NAME = "n4bQgYhM47DEalDchYQTTH3lN8AFL_";
const [LAST, NOW, NEXT] = ["last_person", "this_person", "next_person"]; // the hash of a session
const OLD = `!${LAST}and_a_user1`;
const NEW = `!${NOW}and_a_user1`;
const SHARED = "livetemplate:session:localhost";
const ID = ".aaaaaaaaaaaaaaaaaaaaaa";
const refused = () => respond("The session of this page is over", 410, { "X-Lvt-Ended": NEXT });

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
    localStorage.clear();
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

  it("loads the page again if a different person is there, one time", async () => {
    await connect();
    const disconnected = jest.fn();
    document.querySelector("[data-lvt-id]")!.addEventListener("lvt:disconnected", disconnected);
    mockSockets[0].simulateClose(4001);
    expect(disconnected).toHaveBeenCalledTimes(1);
    await wait(10);
    expect(loads).toHaveBeenCalledTimes(1);
    expect(localStorage.getItem(SHARED)).toBe(NEXT);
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
    await connect({ embedded: true });
    mockSockets[0].simulateClose(4001);
    await wait(10);
    expect(loads).not.toHaveBeenCalled();
    expect(mockSockets).toHaveLength(2);
    mockSockets[1].simulateOpen();
    await wait(0);
    expect(client.isReady()).toBe(true);
  });

  it("takes all of the user out of a page that cannot load again", async () => {
    await connect({ embedded: true });
    type("pass", "SECRET");
    client.send({ action: "save", data: { pass: "SECRET" } });
    type("title", "SECRET"); // the save of it waits
    mockSockets[0].simulateClose(4001);
    await wait(10);
    expect(JSON.stringify(sessionStorage)).not.toContain("SECRET");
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
      expect(localStorage.getItem(SHARED)).toBe(NEXT);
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
    await connect({ embedded: true });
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

  it("asks for the new cookie only after its own sign-out", async () => {
    const heads = () => requests.filter((r) => r.method === "HEAD" && r.page);
    await connect();
    expect(localStorage.getItem(SHARED)).toBe(NOW);
    mockSockets[0].simulateClose(4001, "other session");
    await wait(0);
    expect(heads()).toMatchObject([{ asks: true }]); // this changes no cookie
    client.disconnect();
    mockSockets = [];
    document.body.replaceChildren();
    await connect();
    mockSockets[0].simulateClose(4001, "session ended");
    await wait(0);
    expect(heads()[1]).toMatchObject({ page: NAME + NEW + ID, asks: false });
    expect(localStorage.getItem(SHARED)).toBe(NEXT); // the other tabs hear it
  });

  const say = (session: string) => {
    localStorage.setItem(SHARED, session);
    window.dispatchEvent(new StorageEvent("storage", { key: SHARED, newValue: session }));
  };

  it("hears from a different tab that the browser has a new session", async () => {
    await connect();
    say(NOW);
    expect(document.querySelector("b")!.textContent).toBe("hello");
    say(NEXT);
    await wait(10);
    expect(document.querySelector("[data-lvt-id]")!.childNodes).toHaveLength(0);
    expect(loads).toHaveBeenCalledTimes(1);
  });

  const isHidden = () => document.querySelector("[data-lvt-id]")!.hasAttribute("data-lvt-hidden");

  it("looks for it when the tab wakes", async () => {
    for (const wake of [() => document.dispatchEvent(new Event("visibilitychange")), () => window.dispatchEvent(new PageTransitionEvent("pageshow", { persisted: true }))]) {
      await connect();
      localStorage.setItem(SHARED, NEXT); // a tab that sleeps gets no event
      wake();
      expect(isHidden()).toBe(true); // at once, nobody sees it
      await wait(10);
      expect(document.querySelector("[data-lvt-id]")!.childNodes).toHaveLength(0);
      client.disconnect();
      mockSockets = [];
      document.body.replaceChildren();
    }
  });

  it("is itself the newest before its first message", async () => {
    localStorage.setItem(SHARED, LAST);
    createWrapper();
    client = new LiveTemplateClient({ logLevel: "error" });
    void client.connect();
    await wait(0);
    say(LAST);
    document.dispatchEvent(new Event("visibilitychange"));
    expect(document.querySelector("b")!.textContent).toBe("hello");
    mockSockets[0].simulateOpen();
    await wait(0);
    mockSockets[0].simulateMessage(first(NAME + NEW + ID));
    expect(localStorage.getItem(SHARED)).toBe(NOW);
  });

  it("keeps the text after a new connection of the same session, and after a sign-in", async () => {
    await connect();
    type("title", "mine");
    for (const page of [NAME + NEW + ID, `${NAME}!${NOW}and_a_user2${ID}`]) {
      mockSockets[0].simulateMessage({ tree: { "1": page }, page, meta: { success: true, errors: {} } });
      expect(field("title")!.value).toBe("mine");
    }
  });

  it("shows a redacted value on the next page only in the same session", async () => {
    for (const [stamp, kept] of [[`!${NOW}and_a_user2`, "SECRET"], [OLD, ""]]) {
      await connect();
      type("pass", "SECRET");
      client.send({ action: "save", data: { pass: "SECRET" } });
      client.disconnect();
      document.body.replaceChildren();
      mockSockets = [];
      await connect({}, NAME + stamp); // the browser loads the page
      expect(field("pass")!.value).toBe(kept);
      client.disconnect();
      document.body.replaceChildren();
      mockSockets = [];
      sessionStorage.clear();
    }
  });

  it("drops a redacted value after a link too, without a WebSocket", async () => {
    await connect({}, NAME + OLD);
    type("pass", "SECRET");
    client.send({ action: "save", data: { pass: "SECRET" } });
    (client as any).useHTTP = true;
    (client as any).handleNavigationResponse(`<div data-lvt-id="test-session" data-lvt-page="${NAME + NEW}">${FIELDS}</div>`, location.href);
    await wait(0);
    expect(JSON.stringify(sessionStorage)).not.toContain("SECRET");
  });

  it("removes the values that an older client kept for all tabs", async () => {
    localStorage.setItem("lvt-redact:test-session:pass", "SECRET");
    localStorage.setItem("of the app", "stays");
    await connect();
    expect(field("pass")!.value).toBe("");
    expect(Object.keys(localStorage).sort()).toEqual([SHARED, "of the app"].sort());
    localStorage.clear();
  });

  it("loads the page again without a question if its record is gone", async () => {
    who = same;
    await connect();
    mockSockets[0].simulateClose(4001, "load the page again");
    await wait(1100);
    expect(loads).toHaveBeenCalledTimes(1);
    expect(requests.filter((r) => r.asks)).toEqual([]);
  });

  it("does not stop a page load that already runs", async () => {
    await connect();
    window.dispatchEvent(new Event("beforeunload")); // the browser sends the form of the sign-out
    mockSockets[0].simulateClose(4001);
    await wait(1100);
    expect(loads).not.toHaveBeenCalled();
    expect(mockSockets).toHaveLength(2); // if the answer was a file, the page stays, and it is fresh
  });

  it("does not stop a page load that began before the page had a connection", async () => {
    const connected = connect();
    window.dispatchEvent(new Event("beforeunload"));
    await connected;
    mockSockets[0].simulateClose(4001);
    await wait(1100);
    expect(loads).not.toHaveBeenCalled();
  });

  it("loads again if the page stayed after a page load that was cancelled long ago", async () => {
    await connect();
    window.dispatchEvent(new Event("beforeunload"));
    await wait(40_000);
    mockSockets[mockSockets.length - 1].simulateClose(4001);
    await wait(1100);
    expect(loads).toHaveBeenCalledTimes(1);
  });

  it("keeps the page of the same user, with the text, the cursor and what waits", async () => {
    who = same;
    await connect();
    document.title = "Mail";
    type("pass", "secret");
    client.send({ action: "save", data: { pass: "secret" } }); // the value stays in the tab
    type("title", "a long text");
    field("title")!.setSelectionRange(2, 4);
    const main = document.querySelector("main");
    mockSockets[0].simulateClose(4001);
    client.send({ action: "save", data: { title: "a long text" } });
    expect(isHidden()).toBe(false); // the answer comes so fast that the user sees nothing
    await wait(0);
    expect(mockSockets).toHaveLength(2);
    mockSockets[1].simulateOpen();
    await wait(0);
    mockSockets[1].simulateMessage(first(`${NAME}!${NEXT}and_a_user1${ID}`)); // it is in the new session now
    await wait(5000);
    expect(loads).not.toHaveBeenCalled();
    expect(document.querySelector("main")).toBe(main);
    expect([field("title")!.value, field("pass")!.value, document.title]).toEqual(["a long text", "secret", "Mail"]);
    expect(document.activeElement).toBe(field("title"));
    expect([field("title")!.selectionStart, field("title")!.selectionEnd]).toEqual([2, 4]);
    expect(everythingSent()).toContain("a long text");
    expect(requests.filter((r) => r.asks)).toHaveLength(1);
  });

  it("shows and sends nothing while nobody knows who is there", async () => {
    who = later;
    await connect();
    document.title = "Mail of Alice";
    type("title", "SECRET");
    mockSockets[0].simulateClose(4001);
    client.send({ action: "save", data: { title: "SECRET" } });
    client.sendHTTPMultipart(document.createElement("form"), "save", new FormData());
    await wait(400);
    expect([isHidden(), document.title]).toEqual([true, ""]);
    expect(getComputedStyle(document.querySelector("b")!).visibility).toBe("hidden");
    for (const event of ["visibilitychange", "online"]) (event === "online" ? window : document).dispatchEvent(new Event(event));
    await wait(10_000);
    expect(mockSockets).toHaveLength(1);
    expect(requests.every((r) => r.method === "HEAD")).toBe(true);
    who = same;
    await wait(3000);
    expect([isHidden(), document.title]).toEqual([false, "Mail of Alice"]);
    expect(field("title")!.value).toBe("SECRET");
    expect(document.activeElement).toBe(field("title"));
    expect(requests.filter((r) => r.method === "POST")).toHaveLength(3); // all waited, also the save of the typed text
  });

  it("drops what waits if a different person is there", async () => {
    who = later;
    await connect();
    document.title = "Mail of Alice";
    type("title", "SECRET");
    mockSockets[0].simulateClose(4001);
    client.send({ action: "save", data: { title: "SECRET" } });
    client.sendHTTPMultipart(document.createElement("form"), "save", new FormData());
    await wait(3000);
    who = other;
    await wait(3000);
    expect(loads).toHaveBeenCalledTimes(1);
    expect(document.querySelector("[data-lvt-id]")!.childNodes).toHaveLength(0);
    expect(document.title).toBe("");
    expect(requests.every((r) => r.method === "HEAD")).toBe(true);
  });

  it("does not take the answer of a different server for a yes", async () => {
    const answers: [() => Response | Promise<Response>, "goes" | "waits"][] = [
      [() => respond("", 200), "goes"], // a login page of the app
      [() => respond("", 401, HERE), "waits"], // it can be a fault of the login
      [() => ({ ...respond("", 0), type: "opaqueredirect" }) as Response, "goes"],
      [() => respond("", 502), "waits"],
      [() => respond("", 429), "waits"],
      [() => Promise.reject(new TypeError("no network")), "waits"],
    ];
    for (const [answers1, does] of answers) {
      who = answers1 as () => Response;
      await connect();
      mockSockets[0].simulateClose(4001);
      await wait(5000);
      expect([loads.mock.calls.length, isHidden()]).toEqual(does === "goes" ? [1, false] : [0, true]);
      client.disconnect();
      expect(isHidden()).toBe(false);
      mockSockets = [];
      document.body.replaceChildren();
    }
  });

  it("does not ask without a pause if one server says yes and the other one no", async () => {
    who = same;
    await connect();
    mockSockets[0].simulateClose(4001);
    for (let i = 0; i < 100; i++) {
      await wait(50);
      const last = mockSockets[mockSockets.length - 1];
      if (last.readyState !== MockWebSocket.CONNECTING) continue;
      last.simulateOpen();
      await wait(0);
      last.simulateClose(4001);
    }
    expect(requests.filter((r) => r.asks).length).toBeLessThan(8);
  });

  it("asks one time for each new session of the same user", async () => {
    who = same;
    await connect();
    for (const session of [NEXT, NEXT, "third_login"]) say(session);
    await wait(10);
    mockSockets[1].simulateOpen();
    await wait(0);
    document.dispatchEvent(new Event("visibilitychange")); // before the first message
    await wait(10);
    expect(requests.filter((r) => r.asks)).toHaveLength(1);
    mockSockets[1].simulateMessage(first(`${NAME}!third_loginand_a_user1${ID}`));
    say("4th_session");
    await wait(1100);
    expect(requests.filter((r) => r.asks)).toHaveLength(2);
  });

  it("goes to the address of the answer that ended the session, and does not load the page", async () => {
    for (const [headers, to] of [
      [{ "X-Lvt-Location": "/inbox" }, "http://localhost/inbox"],
      [{ "X-Lvt-Address": "?left=1" }, "http://localhost/test?left=1"],
    ] as const) {
      await connect();
      const goes = jest.spyOn(client as any, "performFullNavigation").mockImplementation(() => {});
      mockSockets[0].simulateClose(1006);
      answer = () => respond("{}", 200, { ...headers, "X-Lvt-Ended": NEXT });
      client.send({ action: "signIn", data: {} });
      await wait(0);
      expect(goes.mock.calls).toEqual([[to]]);
      expect(localStorage.getItem(SHARED)).toBe(NEXT);
      expect(document.querySelector("[data-lvt-id]")!.childNodes).toHaveLength(0);
      const before = mockSockets.length;
      await wait(1100);
      expect(loads).not.toHaveBeenCalled();
      expect(mockSockets).toHaveLength(before + 1); // the address was a file, so the page stays and is fresh
      client.disconnect();
      mockSockets = [];
      document.body.replaceChildren();
    }
  });

  it("asks a second time if middleware says no", async () => {
    const answers = [() => respond("", 303), same];
    who = () => answers.shift()!();
    await connect();
    type("title", "mine");
    mockSockets[0].simulateClose(4001);
    await wait(300);
    expect([isHidden(), field("title")!.value, mockSockets.length]).toEqual([false, "mine", 2]);
  });

  it.each([
    [303, 900, 1500],
    [401, 14_000, 17_000],
  ])("goes after the answer %i of the app only if it stays", async (status, waits, goes) => {
    who = () => respond("", status);
    await connect();
    type("title", "mine");
    mockSockets[0].simulateClose(4001);
    await wait(waits);
    expect([isHidden(), loads.mock.calls.length]).toEqual([true, 0]);
    await wait(goes - waits);
    expect(loads).toHaveBeenCalledTimes(1);
  });

  it("counts the time of an error 401 from the start of the question", async () => {
    who = later;
    await connect();
    mockSockets[0].simulateClose(4001);
    await wait(12_000);
    who = () => respond("", 401);
    await wait(1500);
    expect(loads).not.toHaveBeenCalled();
    await wait(4500);
    expect(loads).toHaveBeenCalledTimes(1);
  });

  it("keeps the page if the login works again after an error 401", async () => {
    who = () => respond("", 401);
    await connect();
    type("title", "mine");
    mockSockets[0].simulateClose(4001);
    await wait(10_000);
    who = same;
    await wait(2100);
    expect([isHidden(), field("title")!.value, loads.mock.calls.length]).toEqual([false, "mine", 0]);
  });

  describe("a request that core did not do, because it did not know the person yet", () => {
    const posts = () => requests.filter((r) => r.method === "POST");
    const started = { upload_name: "doc", entries: [{ entry_id: "e1", client_name: "a.txt", valid: true, auto_upload: true, mode: "proxied" }] };
    const kinds: [string, () => void][] = [
      ["a click", () => client.send({ action: "save", data: { title: "mine" } })],
      ["a form with a file", () => client.sendHTTPMultipart(document.createElement("form"), "save", new FormData())],
      ["a file", () => void (client as any).uploadHandler.handleUploadStartResponse(started)],
    ];

    async function refuses(does: () => void, name: string): Promise<void> {
      await connect();
      (client as any).useHTTP = true;
      if (name === "a file") (client as any).uploadHandler.starts = [{ uploadName: "doc", files: [new File(["x"], "a.txt")], isShown: false, replaced: new Set(), takenOut: new Set(), overHTTP: false }];
      answer = later;
      who = later;
      does();
      await wait(1000);
      expect(posts()).toHaveLength(1);
    }

    it.each(kinds)("goes out again one time: %s", async (name, does) => {
      await refuses(does, name);
      answer = () => respond("{}");
      who = same;
      await wait(5000);
      expect(posts()).toHaveLength(2);
      expect(posts()[1].body).toBe(posts()[0].body);
      expect(loads).not.toHaveBeenCalled();
    });

    it.each(kinds)("does not go out for a different person: %s", async (name, does) => {
      await refuses(does, name);
      who = other;
      await wait(5000);
      expect(posts()).toHaveLength(1);
      expect(loads).toHaveBeenCalledTimes(1);
    });
  });

  it("waits for the answer to its own sign-in before it asks", async () => {
    await connect();
    (client as any).useHTTP = true;
    let arrive!: () => void;
    const signsIn = new Promise<Response>((resolve) => (arrive = () => resolve(respond("{}", 200, { "X-Lvt-Location": "/inbox", "X-Lvt-Ended": NEXT }))));
    answer = () => signsIn as unknown as Response;
    const goes = jest.spyOn(client as any, "performFullNavigation").mockImplementation(() => {});
    client.send({ action: "signIn", data: {} });
    await wait(0);
    say("a_different"); // of a tab that loaded in the meantime
    await wait(5000);
    expect([requests.filter((r) => r.asks).length, loads.mock.calls.length, isHidden()]).toEqual([0, 0, true]);
    arrive();
    await wait(0);
    expect(goes.mock.calls).toEqual([["http://localhost/inbox"]]);
    await wait(200);
    expect(loads).not.toHaveBeenCalled();
  });

  it("follows its link to a page that signs out", async () => {
    await connect();
    document.querySelector("[data-lvt-id]")!.insertAdjacentHTML("beforeend", '<a href="/out">Sign out</a>');
    let arrive!: () => void;
    const signsOut = new Promise<Response>((resolve) => (arrive = () => resolve(respond('<div data-lvt-id="w1"><p>Bye</p></div>'))));
    answer = () => signsOut as unknown as Response;
    document.querySelector<HTMLElement>('a[href="/out"]')!.click();
    await wait(0);
    mockSockets[0].simulateClose(4001);
    await wait(5000);
    expect([requests.filter((r) => r.asks).length, isHidden()]).toEqual([0, true]);
    arrive();
    await wait(200);
    expect([location.pathname, document.querySelector("p")?.textContent, isHidden(), loads.mock.calls.length]).toEqual(["/out", "Bye", false, 0]);
  });

  it("hears the other tabs also if its first connection failed", async () => {
    createWrapper();
    client = new LiveTemplateClient({ logLevel: "error" });
    loads = jest.spyOn(client as any, "loadAgain").mockImplementation(() => {});
    answer = () => respond("", 502);
    void client.connect();
    await wait(0);
    mockSockets[0].simulateClose(1006);
    if (mockSockets[1]) mockSockets[1].simulateClose(1006); // the address without the name
    await wait(10);
    say(NEXT);
    await wait(10);
    expect(requests.filter((r) => r.asks)).toHaveLength(1);
    expect(document.querySelector("[data-lvt-id]")!.childNodes).toHaveLength(0);
  });

  it("does not open a sign-out page again without a WebSocket", async () => {
    const goesUp = jest.spyOn(LiveTemplateClient.prototype as any, "goUp").mockImplementation(() => {});
    createWrapper(NAME + NEW + "~end");
    client = new LiveTemplateClient({ logLevel: "error" });
    loads = jest.spyOn(client as any, "loadAgain").mockImplementation(() => {});
    (globalThis as any).fetch.mockImplementationOnce(() => Promise.resolve(respond("", 200, { "X-LiveTemplate-WebSocket": "disabled" })));
    answer = () => respond(JSON.stringify(first(NAME + NEW + "~end" + ID)));
    void client.connect();
    await wait(0);
    const gets = () => requests.filter((r) => r.method === "GET").length;
    const before = gets();
    answer = refused;
    client.send({ action: "save", data: {} });
    await wait(1100);
    expect(goesUp).toHaveBeenCalledTimes(1);
    expect([gets(), loads.mock.calls.length]).toEqual([before, 0]);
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
