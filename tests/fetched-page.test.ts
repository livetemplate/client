import { LiveTemplateClient } from "../livetemplate-client";

const NAME = "N".repeat(22);

/** The header says to core: this page gets a connection, so do not wait for slow work. */
describe("the request for the page of a link", () => {
  let fetches: jest.SpyInstance;

  const click = async (href: string, { useHTTP = false, name = NAME } = {}) => {
    document.body.innerHTML = `<div data-lvt-id="lvt-1"><a href="${href}">go</a></div>`;
    const client = new LiveTemplateClient({ logLevel: "error" }) as any;
    client.wrapperElement = document.querySelector("[data-lvt-id]");
    client.pageToken.connectTo(name || null);
    client.useHTTP = useHTTP;
    client.handleNavigationResponse = jest.fn();
    client.linkInterceptor.setup(client.wrapperElement);
    document.querySelector("a")!.click();
    await new Promise((done) => setTimeout(done));
    client.linkInterceptor.teardownForWrapper("lvt-1");
    expect(fetches).toHaveBeenCalledTimes(1);
    return fetches.mock.calls[0][1].headers;
  };

  beforeEach(() => {
    history.replaceState(null, "", "/here");
    (globalThis as any).fetch ??= () => {};
    fetches = jest.spyOn(globalThis as any, "fetch").mockImplementation(async () => new Response("<p>", { status: 200 }));
  });
  afterEach(() => {
    jest.restoreAllMocks();
    document.body.innerHTML = "";
  });

  it("names the page of the client if a connection follows", async () => {
    expect(await click("/there")).toEqual({ Accept: "text/html", "X-Lvt-Page": NAME });
  });

  it("does not name it without a WebSocket, because nothing would bring the result", async () => {
    expect(await click("/there", { useHTTP: true })).toEqual({ Accept: "text/html" });
  });

  it("is as before with an older core", async () => {
    expect(await click("/there", { name: "" })).toEqual({ Accept: "text/html" });
  });
});
