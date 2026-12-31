import { LiveTemplateClient } from "../livetemplate-client";
import type { LiveTemplateClientOptions } from "../types";
import { installFetchStub, installMockWebSocket, mockSockets } from "./helpers/mock-connect";

/** Two apps on one page: the app that owns the page, and one inside it or beside it (M5e decision 21). */
const APP = `<button name="go">go</button><a id="to" href="?page=2">2</a><a id="far" href="/far">far</a><a id="hash" href="#box">box</a><dialog id="box">b</dialog>`;
const clients: LiveTemplateClient[] = [];

beforeEach(() => {
  installMockWebSocket();
  installFetchStub();
  HTMLDialogElement.prototype.showModal ??= function (this: HTMLDialogElement) { this.open = true; };
  history.replaceState(null, "", "/host");
});
afterEach(() => {
  clients.splice(0).forEach((client) => client.disconnect());
  document.body.replaceChildren();
  jest.restoreAllMocks();
});

async function open(id: string, options: LiveTemplateClientOptions = {}) {
  const client = new LiveTemplateClient({ logLevel: "silent", ...options });
  clients.push(client);
  const connecting = client.connect(`[data-lvt-id="${id}"]`);
  await new Promise((done) => setTimeout(done));
  const socket = mockSockets[mockSockets.length - 1];
  socket.simulateOpen();
  await connecting;
  return { client, sent: () => socket.sent.map((m) => JSON.parse(m).action) };
}

const at = (selector: string) => document.querySelector<HTMLElement>(selector)!;
/** Clicks, and says if the browser follows the link. */
function follows(selector: string): boolean {
  let isLeft = false;
  const last = (e: Event) => ((isLeft = !e.defaultPrevented), e.preventDefault());
  window.addEventListener("click", last);
  at(selector).click();
  window.removeEventListener("click", last);
  return isLeft;
}

describe.each([
  ["side by side", `<div data-lvt-id="host">${APP}</div><div data-lvt-id="app">${APP}</div>`],
  ["one in the other", `<div data-lvt-id="host">${APP}<div lvt-ignore><div data-lvt-id="app">${APP}</div></div></div>`],
])("two apps %s", (_, html) => {
  const both = async () => {
    document.body.innerHTML = html;
    return { host: await open("host"), app: await open("app", { liveUrl: "/app", embedded: true }) };
  };

  it("gives each click to one app, one time", async () => {
    const { host, app } = await both();
    at("[data-lvt-id=app] [name=go]").click();
    expect([host.sent(), app.sent()]).toEqual([[], ["go"]]);
    at("[data-lvt-id=host] [name=go]").click();
    expect([host.sent(), app.sent()]).toEqual([["go"], ["go"]]);
  });

  it("the other app works after one ends", async () => {
    const { host, app } = await both();
    app.client.disconnect();
    at("[data-lvt-id=host] [name=go]").click();
    expect(host.sent()).toEqual(["go"]);
    expect(follows("[data-lvt-id=host] #hash")).toBe(false);
    expect(location.hash).toBe("#box");
  });

  it("a link of the app with a new query shows in the app, and the address stays", async () => {
    const { host, app } = await both();
    expect(follows("[data-lvt-id=app] #to")).toBe(false);
    expect([host.sent(), app.sent(), location.search]).toEqual([[], ["__navigate__"], ""]);
  });

  it("the browser opens each other link of the app", async () => {
    await both();
    const fetched = (globalThis.fetch as unknown as jest.Mock).mock.calls.length;
    expect([follows("[data-lvt-id=app] #far"), follows("[data-lvt-id=app] #hash")]).toEqual([true, true]);
    expect((globalThis.fetch as unknown as jest.Mock).mock.calls.length).toBe(fetched);
    expect([location.pathname, location.hash, at("[data-lvt-id=app] #box").hasAttribute("open")]).toEqual(["/host", "", false]);
  });
});

it("after a link with a new query, an embedded app without a connection sends its actions to its own address", async () => {
  document.body.innerHTML = `<div data-lvt-id="app">${APP}</div>`;
  await open("app", { liveUrl: "/app?page=1", embedded: true });
  expect(follows("#to")).toBe(false);
  mockSockets[mockSockets.length - 1].readyState = 3; // closed
  at("[name=go]").click();
  const [url, request] = (globalThis.fetch as unknown as jest.Mock).mock.calls.pop();
  expect([url, request.method]).toEqual(["/app?page=2", "POST"]);
});

it("Back and # do nothing in an embedded app", async () => {
  document.body.innerHTML = `<div data-lvt-id="app">${APP}</div>`;
  history.replaceState(null, "", "/host?error=no#box");
  const app = await open("app", { liveUrl: "/app", embedded: true });
  const fetched = (globalThis.fetch as unknown as jest.Mock).mock.calls.length;
  history.replaceState(null, "", "/other#box");
  window.dispatchEvent(new PopStateEvent("popstate"));
  expect([(globalThis.fetch as unknown as jest.Mock).mock.calls.length, app.sent(), at("#box").hasAttribute("open"), location.hash]).toEqual([fetched, [], false, "#box"]);
});

it("the flash in the address of the page stays", async () => {
  document.body.innerHTML = `<div data-lvt-id="app">${APP}</div>`;
  history.replaceState(null, "", "/host?error=no");
  await open("app", { liveUrl: "/app", embedded: true });
  expect(location.search).toBe("?error=no");
});

/** All listeners of document and window, with those that a client left. */
function listeners() {
  const same = (type: string, fn: unknown, options: unknown) => (at: { type: string; fn: unknown; capture: boolean }) =>
    at.type === type && at.fn === fn && at.capture === (typeof options === "object" ? !!(options as any)?.capture : !!options);
  const lists: { type: string; fn: unknown; capture: boolean }[] = [];
  for (const target of [document, window, document.body]) {
    const { addEventListener, removeEventListener } = target;
    jest.spyOn(target, "addEventListener").mockImplementation(function (this: EventTarget, type: string, fn: any, options?: any) {
      if (!lists.some(same(type, fn, options))) lists.push({ type, fn, capture: typeof options === "object" ? !!options?.capture : !!options });
      options?.signal?.addEventListener("abort", () => target.removeEventListener(type, fn, options));
      addEventListener.call(this, type, fn, options);
    } as any);
    jest.spyOn(target, "removeEventListener").mockImplementation(function (this: EventTarget, type: string, fn: any, options?: any) {
      const i = lists.findIndex(same(type, fn, options));
      if (i >= 0) lists.splice(i, 1);
      removeEventListener.call(this, type, fn, options);
    } as any);
  }
  return () => lists.map(({ type, fn }) => `${type} ${(fn as Function).name}`);
}

it("a client that ends leaves only the listeners that all clients share, also if a save waits", async () => {
  const shared = ["click dismissToasts", ...["pending", "success", "error", "done"].map((name) => `lvt:${name} onLifecycle`)];
  const left = listeners();
  for (const _ of [1, 2]) {
    document.body.innerHTML = `<div data-lvt-id="app">${APP}<form lvt-change="save"><input name="a"></form><div lvt-el:addClass:on:click-away="x"></div><div lvt-on:window:keydown="key"></div></div>`;
    const { client } = await open("app");
    const field = at("[name=a]") as HTMLInputElement;
    field.value = "b";
    field.dispatchEvent(new Event("input", { bubbles: true }));
    expect(left().length).toBeGreaterThan(shared.length);
    client.disconnect();
    expect(left().sort()).toEqual(shared.sort());
  }
});
