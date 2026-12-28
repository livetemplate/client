/**
 * A page can replace updateDOM: to measure it, to do something before or after it, or to
 * wait with it. The updates of the server go through it, and the fields count them right.
 */
import { LiveTemplateClient } from "../livetemplate-client";
import { installFetchStub, installMockWebSocket, mockSockets } from "./helpers/mock-connect";

const STATICS = ['<form name="save"><input name="note" value="', '"><button>Save</button></form><p>', "</p>"];
const ok = { success: true, errors: {}, action: "save" };
const tick = (ms = 2) => new Promise((done) => setTimeout(done, ms));

type Update = (element: Element, tree: any, meta?: any) => unknown;
const WRAPPERS: [string, (update: Update) => Update][] = [
  ["plain", (update) => (...args) => update(...args)],
  ["without its result", (update) => (...args) => void update(...args)],
  ["async", (update) => async (...args) => update(...args)],
  ["later", (update) => async (...args) => (await tick(0), update(...args))],
  ["with a copy of the tree", (update) => (el, tree, meta) => void update(el, JSON.parse(JSON.stringify(tree)), meta)],
];

describe.each(WRAPPERS)("a page that replaces updateDOM: %s", (_, replace) => {
  let client: any;
  let wrapper: HTMLElement;
  const note = () => wrapper.querySelector<HTMLInputElement>("input")!;
  const socket = () => mockSockets[mockSockets.length - 1];
  const receive = async (message: object) => {
    client.receive(JSON.stringify(message));
    await tick();
  };
  const type = (text: string) => {
    note().focus();
    note().value = text;
    note().dispatchEvent(new Event("input", { bubbles: true }));
  };
  const submit = () => wrapper.querySelector("form")!.dispatchEvent(new SubmitEvent("submit", { bubbles: true, cancelable: true }));

  beforeEach(async () => {
    installMockWebSocket();
    installFetchStub();
    history.replaceState(null, "", "/test");
    wrapper = document.createElement("div");
    wrapper.setAttribute("data-lvt-id", "w");
    document.body.replaceChildren(wrapper);
    client = new LiveTemplateClient({ logLevel: "silent" } as any);
    client.updateDOM = replace(client.updateDOM.bind(client));
    const connecting = client.connect();
    await tick();
    socket().simulateOpen();
    await connecting;
    await receive({ tree: { s: STATICS, 0: "", 1: "one" }, meta: { success: true, errors: {} } });
  });
  afterEach(() => client.disconnect());

  it("shows the updates, and asks for no full page", async () => {
    await receive({ tree: { 1: "two" } });
    await receive({ tree: { 1: "three" } });
    expect(wrapper.querySelector("p")!.textContent).toBe("three");
    expect(socket().sent.map((text) => JSON.parse(text).action)).not.toContain("__resync__");
  });

  it("the answer to a submit still replaces the text, and a push does not", async () => {
    type("mine");
    await receive({ tree: { 0: "theirs" } });
    expect(note().value).toBe("mine");
    submit();
    await receive({ tree: { 0: "clean" }, meta: ok, answers: 1 });
    expect(note().value).toBe("clean");
  });
});

it("a page that never calls the updateDOM of the client stays as it is, without an error", async () => {
  installMockWebSocket();
  installFetchStub();
  document.body.innerHTML = '<div data-lvt-id="w"><p>old</p></div>';
  const client: any = new LiveTemplateClient({ logLevel: "silent" } as any);
  client.updateDOM = () => undefined;
  const connecting = client.connect();
  await tick();
  mockSockets[mockSockets.length - 1].simulateOpen();
  await connecting;
  expect(() => client.receive(JSON.stringify({ tree: { s: ["<p>new</p>"] }, meta: { success: true, errors: {} } }))).not.toThrow();
  expect(document.querySelector("p")!.textContent).toBe("old");
  client.disconnect();
});
