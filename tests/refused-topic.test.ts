import { LiveTemplateClient } from "../livetemplate-client";
import type { LiveTemplateClientOptions } from "../types";

const NAME = "N".repeat(22);
const REFUSAL = { type: "error", code: "topic_forbidden", topic: "room/1" };

/** What core sends for a new connection: the refusal comes before the first tree. */
describe("a topic that core refuses at a new connection", () => {
  let client: LiveTemplateClient;
  let loads: jest.SpyInstance;
  let errors: jest.Mock;

  const open = (options: LiveTemplateClientOptions = {}, name = NAME) => {
    document.body.innerHTML = `<div data-lvt-id="lvt-1" data-lvt-page="${name}">old</div>`;
    client = new LiveTemplateClient({ logLevel: "error", ...options });
    const wrapper = document.querySelector<HTMLElement>("[data-lvt-id]")!;
    (client as any).wrapperElement = wrapper;
    (client as any).pageToken.connectTo(name || null);
    loads = jest.spyOn(client as any, "loadAgain").mockImplementation(() => {});
    errors = jest.fn();
    wrapper.addEventListener("lvt:error", errors);
  };
  const feed = (message: unknown) => (client as any).receive(JSON.stringify(message));
  const connects = (refused: boolean, id = "i".repeat(22)) => {
    if (refused) feed(REFUSAL);
    feed({ tree: { s: ["page"] }, page: `${NAME}.${id}`, place: 1 });
  };

  afterEach(() => {
    jest.restoreAllMocks();
    document.body.innerHTML = "";
  });

  it("loads the page again if it had a connection before", () => {
    open();
    connects(false);
    expect(loads).not.toHaveBeenCalled();
    feed(REFUSAL);
    expect(loads).toHaveBeenCalledTimes(1);
    expect(errors).toHaveBeenCalledTimes(1);
  });

  it("keeps a page whose first connection had the refusal, also after breaks", () => {
    open();
    connects(true);
    connects(true);
    client.disconnect(); // as at the return to the tab
    (client as any).pageToken.connectTo(NAME);
    connects(true);
    expect(loads).not.toHaveBeenCalled();
    expect(errors).toHaveBeenCalledTimes(3);
  });

  it("counts a different page from zero", () => {
    open();
    connects(true);
    (client as any).goToPage(NAME);
    connects(false);
    feed(REFUSAL);
    expect(loads).toHaveBeenCalledTimes(1);
  });

  it.each([
    ["an app in a page that it does not own", { updateDocumentTitle: false }, false],
    ["a browser that already goes to a different page", {}, true],
  ])("does not load again for %s", (_, options, leaves) => {
    open(options);
    connects(false);
    if (leaves) (client as any).leftAt = Date.now();
    feed(REFUSAL);
    expect(loads).not.toHaveBeenCalled();
  });

  it("does nothing new with an older core, which gives no page name", () => {
    open({}, "");
    feed(REFUSAL);
    feed({ tree: { s: ["page"] } });
    feed(REFUSAL);
    expect(loads).not.toHaveBeenCalled();
  });
});
