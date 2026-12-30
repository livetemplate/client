import { LiveTemplateClient } from "../livetemplate-client";
import { installFetchStub, installMockWebSocket, mockSockets } from "./helpers/mock-connect";

/** `connect` reads the page for event names. The first update then reads only what is new since then. */
describe("lvt-on: with an event that has no listener yet", () => {
  let client: LiveTemplateClient;
  const at = (id: string) => document.getElementById(id)!;
  const actions = () => mockSockets[0].sent.map((m) => JSON.parse(m).action);
  const push = (tree: object) => mockSockets[0].onmessage!({ data: JSON.stringify({ tree, meta: { success: true, errors: {} } }) } as MessageEvent);

  beforeEach(async () => {
    installMockWebSocket();
    installFetchStub();
    document.body.innerHTML = `<div data-lvt-id="a"><p id="old" lvt-on:e1="old"></p><div id="own" lvt-ignore></div><p></p></div>`;
    client = new LiveTemplateClient({ logLevel: "silent" });
    const connecting = client.connect();
    await new Promise((done) => setTimeout(done));
    mockSockets[0].simulateOpen();
    await connecting;
  });
  afterEach(() => {
    client.disconnect();
    document.body.replaceChildren();
  });

  it.each(["old", "script", "attribute", "update", "handler"])("%s", (from) => {
    at("own").innerHTML = `<p id="script" lvt-on:e2="script"></p>`;
    at("own").setAttribute("lvt-on:e3", "attribute");
    document.addEventListener("lvt:updated", () => at("own").insertAdjacentHTML("beforeend", `<p id="handler" lvt-on:e5="handler"></p>`), { once: true, capture: true });
    push({ s: [`<p id="old" lvt-on:e1="old"></p><div id="own" lvt-ignore></div><p>`, "</p>"], 0: { s: [`<i id="update" lvt-on:e4="update"></i>`] } });
    if (from === "handler") push({ 0: { s: [`<i id="update">x</i>`] } });
    const event = { old: "e1", script: "e2", attribute: "e3", update: "e4", handler: "e5" }[from]!;
    at(from === "attribute" ? "own" : from).dispatchEvent(new Event(event, { bubbles: true }));
    expect(actions()).toEqual([from]);
  });

  it("a script sets it after the first update", async () => {
    push({ s: [`<p id="old"></p><div id="own" lvt-ignore></div><p>`, "</p>"], 0: "1" });
    at("own").setAttribute("lvt-on:e6", "late");
    await Promise.resolve(); // a message always comes in a later task
    push({ 0: "2" });
    at("own").dispatchEvent(new Event("e6", { bubbles: true }));
    expect(actions()).toEqual(["late"]);
  });
});
