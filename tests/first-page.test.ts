import { LiveTemplateClient } from "../livetemplate-client";

/** Without a WebSocket, a request brings the first page, and the slow data of a page with "Loading". */
describe("a failed request for the first page", () => {
  let client: LiveTemplateClient;
  let asked: number;

  const start = async (mark: string, { failures = 0, status = 502 } = {}) => {
    jest.useFakeTimers();
    asked = 0;
    document.body.innerHTML = `<div data-lvt-id="lvt-1" data-lvt-page="abc${mark}"><p>Loading</p><input></div>`;
    (globalThis as any).fetch = jest.fn(async (url: string, { method }: RequestInit) => {
      if (method !== "HEAD" && url.includes("lvt-page")) asked++; // a refused one is tried again without
      const ok = method === "HEAD" || asked > failures;
      return {
        ok,
        status: ok ? 200 : status,
        headers: { get: (name: string) => (name === "X-LiveTemplate-WebSocket" ? "disabled" : null) },
        text: async () => JSON.stringify({ tree: { s: ["<p>report</p><input>"] }, meta: { success: true, errors: {} } }),
      };
    });
    client = new LiveTemplateClient({ logLevel: "silent" as any });
    await client.connect();
    document.querySelector("input")!.value = "typed";
  };
  const page = () => document.querySelector("p")!.textContent;
  afterEach(() => {
    client.disconnect();
    jest.useRealTimers();
    document.body.innerHTML = "";
  });

  it("asks again with a growing pause, and keeps the page until a good answer", async () => {
    await start("~wait", { failures: 3 });
    const times: number[] = [];
    for (let second = 1; second <= 20; second++) {
      const before = asked;
      await jest.advanceTimersByTimeAsync(1000);
      if (asked > before) times.push(second);
      if (asked < 4) expect([page(), document.querySelector("input")!.value]).toEqual(["Loading", "typed"]);
    }
    expect(times).toEqual([1, 3, 7]); // pauses of 1 s, 2 s and 4 s
    expect(page()).toBe("report");
  });

  it.each([
    ["a 404 at once", 404, 1],
    ["a 500 after the third try", 500, 7],
    ["a 503 after the fifth try", 503, 31],
  ])("loads the page, so that the browser shows the error: %s", async (_, status, after) => {
    await start("~wait", { failures: 100, status });
    const load = jest.spyOn(client as any, "loadAgain").mockImplementation(() => {});
    await jest.advanceTimersByTimeAsync((after - 1) * 1000 + 500);
    expect(load.mock.calls).toEqual([]);
    await jest.advanceTimersByTimeAsync(500);
    expect(load.mock.calls[0]).toEqual(["lvt-wait=1"]);
  });

  it("keeps the page over a 500 that goes away", async () => {
    await start("~wait", { failures: 2, status: 500 });
    const load = jest.spyOn(client as any, "loadAgain").mockImplementation(() => {});
    await jest.advanceTimersByTimeAsync(10000);
    expect([page(), load.mock.calls]).toEqual(["report", []]);
  });

  it.each([
    ["the page has all its data", "~full", 1],
    ["the page has no mark", "", 1],
    ["the request worked", "~wait", 0],
  ])("does not ask again if %s", async (_, mark, failures) => {
    await start(mark, { failures });
    await jest.advanceTimersByTimeAsync(60000);
    expect(asked).toBe(1);
  });

  it("stops when the app disconnects", async () => {
    await start("~wait", { failures: 100 });
    client.disconnect();
    await jest.advanceTimersByTimeAsync(60000);
    expect(asked).toBe(1);
  });
});
