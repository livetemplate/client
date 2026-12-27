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

  send(_data: string) {}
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

function installFetchStub() {
  if (typeof (globalThis as any).fetch !== "function") {
    (globalThis as any).fetch = () => {};
  }
  jest.spyOn(globalThis as any, "fetch").mockImplementation((...args: unknown[]) => {
    const opts = args[1] as any;
    if (opts?.method === "HEAD") {
      return Promise.resolve(
        new Response(null, {
          status: 200,
          headers: { "X-LiveTemplate-WebSocket": "enabled" },
        })
      );
    }
    return Promise.resolve(new Response("{}", { status: 200 }));
  });
}

function createWrapper(): HTMLDivElement {
  const wrapper = document.createElement("div");
  wrapper.setAttribute("data-lvt-id", "test-session");
  document.body.appendChild(wrapper);
  return wrapper;
}

describe("The end of a session (close code 4001)", () => {
  let client: LiveTemplateClient;
  let loads: jest.SpyInstance;

  beforeEach(() => {
    jest.useFakeTimers();
    document.body.replaceChildren();
    installMockWebSocket();
    installFetchStub();
    history.replaceState(null, "", "/test?q=1#dialog");
  });

  afterEach(() => {
    client?.disconnect();
    jest.useRealTimers();
    jest.restoreAllMocks();
  });

  async function connect(options: LiveTemplateClientOptions = {}): Promise<void> {
    createWrapper();
    client = new LiveTemplateClient({ logLevel: "error", ...options });
    (client as any).heartbeatMs = 0;
    loads = jest.spyOn(client as any, "loadAgain").mockImplementation(() => {});
    const connected = client.connect();
    await jest.advanceTimersByTimeAsync(0);
    mockSockets[0].simulateOpen();
    await connected;
  }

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
