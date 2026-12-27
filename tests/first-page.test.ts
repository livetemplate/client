import { LiveTemplateClient } from "../livetemplate-client";

/** Without a WebSocket, a request brings the first page, and the slow data of a page with "Loading". */
describe("a failed request for the first page", () => {
  const LOADING = `<noscript><meta http-equiv="refresh" content="0;url=?lvt-wait=1"></noscript>`;
  let client: LiveTemplateClient;

  const loads = async (head: string, { address = "/", options = {}, ok = false, leaves = false } = {}) => {
    history.replaceState(null, "", address);
    document.body.innerHTML = `${head}<div data-lvt-id="lvt-1"><p>Loading</p></div>`;
    (globalThis as any).fetch = jest.fn(async (_: string, { method }: RequestInit) => ({
      ok: ok || method === "HEAD",
      status: ok ? 200 : 500,
      headers: { get: (name: string) => (name === "X-LiveTemplate-WebSocket" ? "disabled" : null) },
      text: async () => JSON.stringify({ tree: { s: ["<p>report</p>"] }, meta: { success: true, errors: {} } }),
    }));
    client = new LiveTemplateClient({ logLevel: "silent" as any, ...options });
    const load = jest.spyOn(client as any, "loadAgain").mockImplementation(() => {});
    if (leaves) (client as any).leftAt = Date.now();
    await client.connect();
    return load.mock.calls;
  };
  afterEach(() => {
    client.disconnect();
    history.replaceState(null, "", "/");
    document.body.innerHTML = "";
  });

  it("loads the full page in place of Loading", async () => {
    expect(await loads(LOADING)).toEqual([["lvt-wait=1"]]);
  });

  it.each([
    ["the page has all its data", "", {}],
    ["the page has a noscript of its own", "<noscript>Please turn on JavaScript</noscript>", {}],
    ["the request worked", LOADING, { ok: true }],
    ["the browser asked for the full page before", LOADING, { address: "/?lvt-wait=1" }],
    ["the app does not own the page", LOADING, { options: { updateDocumentTitle: false } }],
    ["the browser goes to a different page", LOADING, { leaves: true }],
  ])("loads nothing if %s", async (_, head, options) => {
    expect(await loads(head, options)).toEqual([]);
  });
});
