import { LiveTemplateClient } from "../livetemplate-client";

const NAME = "N".repeat(22);

/** Without a WebSocket, a request brings the first page. It can wait for slow work of Mount. */
describe("the first page over HTTP", () => {
  let client: LiveTemplateClient;
  let first: Array<(answer?: object) => void>; // ends a request for the first page, as failed without an answer
  let clicks: Array<(answer: object) => void>;
  let errors: jest.Mock;

  const response = (body: object) => ({
    ok: true,
    status: 200,
    headers: { get: (name: string) => (name === "X-LiveTemplate-WebSocket" ? "disabled" : null) },
    text: async () => JSON.stringify(body),
  });
  const page = (text: string, more: object = {}) => ({ tree: { s: ["<p>", "</p>"], 0: text }, meta: { success: true, errors: {}, ...more } });
  const text = () => document.querySelector("p")?.textContent;
  const soon = () => jest.advanceTimersByTimeAsync(0);

  beforeEach(async () => {
    jest.useFakeTimers();
    first = [];
    clicks = [];
    (globalThis as any).fetch = jest.fn((_: string, { method }: RequestInit) => {
      if (method === "HEAD") return Promise.resolve(response({}));
      return new Promise((done, fail) => {
        (method === "POST" ? clicks : first).push((answer?: object) => (answer ? done(response(answer)) : fail(new TypeError("no network"))));
      });
    });
    document.cookie = "lvt-wait=1; Path=/";
    document.body.innerHTML = `<div data-lvt-id="lvt-1" data-lvt-page="${NAME}"><p>Loading</p><form><button>Add</button></form></div>`;
    client = new LiveTemplateClient({ logLevel: "silent" as any });
    (client as any).formDisabler.disable(document.querySelector("div")); // as at the start of a page
    errors = jest.fn();
    document.querySelector("div")!.addEventListener("lvt:error", (e) => errors((e as CustomEvent).detail.code));
    void client.connect();
    client.send({ action: "add" });
    await soon();
  });
  afterEach(() => {
    client.disconnect();
    jest.useRealTimers();
    document.body.innerHTML = "";
  });

  it("holds no click, and does not replace a newer answer", async () => {
    expect([first.length, clicks.length]).toEqual([1, 1]);
    expect(document.querySelector("button")!.disabled).toBe(false);
    clicks[0](page("count 1", { action: "add" }));
    await soon();
    expect(text()).toBe("count 1");
    first[0]({ ...page("count 0", { capabilities: ["change"] }), page: `${NAME}.id`, title: "old" });
    await soon();
    expect(text()).toBe("count 1");
    expect((client as any).pageToken.text).toBe(`${NAME}.id`);
    expect((client as any).changeAutoWirer).toMatchObject({ enabled: true, wireAll: false });
  });

  it("shows the page if no answer came before", async () => {
    first[0](page("report"));
    await soon();
    expect(text()).toBe("report");
    clicks[0](page("report, count 1", { action: "add" }));
    await soon();
    expect(text()).toBe("report, count 1");
  });

  it("asks again after a failure, with growing pauses, and then gives up", async () => {
    const waits: number[] = [];
    for (let n = 1; n <= 6; n++) {
      expect(errors).not.toHaveBeenCalled();
      first[n - 1]();
      await soon();
      for (let s = 1; n < 6 && first.length === n; s++) {
        await jest.advanceTimersByTimeAsync(1000);
        waits[n - 1] = s;
      }
    }
    expect(waits).toEqual([1, 2, 4, 8, 16]);
    await jest.advanceTimersByTimeAsync(120_000);
    expect(first).toHaveLength(6);
    expect(errors.mock.calls).toEqual([["update_failed"]]);
  });

  it("does not ask again after an answer brought the page", async () => {
    first[0]();
    await soon();
    clicks[0](page("count 1", { action: "add" }));
    await jest.advanceTimersByTimeAsync(120_000);
    expect(first).toHaveLength(1);
    expect(errors).not.toHaveBeenCalled();
  });

  it("holds no reconnect, and an old request says nothing about the new connection", async () => {
    void (client as any).performVisibilityReconnect();
    await soon();
    expect(first).toHaveLength(2);
    expect((client as any).reconnecting).toBe(false);
    client.send({ action: "add" });
    expect(clicks).toHaveLength(2);
    first[0](page("old"));
    await soon();
    expect(text()).toBe("Loading");
    first[1](page("new"));
    await soon();
    expect(text()).toBe("new");
  });

  it("ignores an old request after a reconnect with a WebSocket", async () => {
    jest.spyOn((client as any).webSocketManager, "connect").mockResolvedValue({ usingWebSocket: true });
    await (client as any).performVisibilityReconnect();
    first[0]({ ...page("old"), page: `${NAME}.old` });
    await soon();
    expect(text()).toBe("Loading");
    expect((client as any).pageToken.text).toBe(NAME);
    expect(first).toHaveLength(1);
  });

  it("removes the cookie of a browser without JavaScript", () => {
    expect(document.cookie).not.toContain("lvt-wait");
  });
});
