/**
 * Registration paths that do not go through a render: the pre-load queue, the
 * connect pass, and the events of a custom element.
 *
 * Each exists because of a load-order fact, not a preference. An inline
 * `<script>` ignores `defer`, so it runs before the client and must queue; a
 * queued handler registers before any client exists, and a page load hydrates
 * without a changing render, so it must run at connect; and a custom element's
 * event reaches no server action unless the client listens for its name.
 */

import {
  attachRegistryRoot,
  detachRegistryRoot,
  getRegisteredAttributes,
  installAttributeQueue,
  registerAttribute,
  __resetRegistryForTesting,
  type AttributeHandler,
  type RegistryRoot,
  type SendFn,
} from "../attribute-registry";
import { Delegation as EventDelegator, type DelegationContext as EventDelegationContext } from "./helpers/delegation";
import { createLogger } from "../utils/logger";

const noopSend: SendFn = () => {};
let warn: jest.SpyInstance;
let roots: RegistryRoot[] = [];

function makeWrapper(html: string, id = "lvt-test"): Element {
  document.body.innerHTML = `<div data-lvt-id="${id}">${html}</div>`;
  return document.body.firstElementChild as Element;
}

function attach(root: Element, extra: Partial<RegistryRoot> = {}): RegistryRoot {
  const r: RegistryRoot = { root: () => root, send: noopSend, ...extra };
  roots.push(r);
  attachRegistryRoot(r);
  return r;
}

beforeEach(() => {
  __resetRegistryForTesting();
  delete window.lvtAttributes;
  warn = jest.spyOn(console, "warn").mockImplementation(() => {});
});

afterEach(() => {
  for (const r of roots) detachRegistryRoot(r);
  roots = [];
  warn.mockRestore();
  delete window.lvtAttributes;
  document.body.innerHTML = "";
});

describe("window.lvtAttributes queue", () => {
  const copy = (): AttributeHandler => ({ attribute: "lvt-x:copy", onElementAdded: () => {} });

  it("registers entries pushed before the client evaluated", () => {
    const handler = copy();
    (window.lvtAttributes ||= []).push(handler);
    installAttributeQueue();
    expect(getRegisteredAttributes()).toContain(handler);
  });

  it("registers entries pushed after install immediately", () => {
    installAttributeQueue();
    const handler = copy();
    (window.lvtAttributes ||= []).push(handler);
    expect(getRegisteredAttributes()).toContain(handler);
  });

  it("returns a running count from push, like Array#push", () => {
    (window.lvtAttributes ||= []).push(copy());
    installAttributeQueue();
    expect(window.lvtAttributes!.push({ attribute: "lvt-x:a", onElementAdded: () => {} })).toBe(2);
    expect(window.lvtAttributes!.push({ attribute: "lvt-x:b", onElementAdded: () => {} })).toBe(3);
  });

  it("isolates a queued handler that throws, so later entries and start-up survive", () => {
    const error = jest.spyOn(console, "error").mockImplementation(() => {});
    const throwing = {
      get attribute(): string {
        throw new Error("boom");
      },
    } as unknown as AttributeHandler;
    const after = copy();
    (window.lvtAttributes ||= []).push(throwing, after);
    expect(() => installAttributeQueue()).not.toThrow();
    expect(getRegisteredAttributes()).toContain(after);
    expect(error.mock.calls.map((a) => a.join(" ")).join("\n")).toMatch(/queued handler threw/);
    error.mockRestore();
  });

  it("isolates a throwing handler pushed after install too", () => {
    const error = jest.spyOn(console, "error").mockImplementation(() => {});
    installAttributeQueue();
    const throwing = {
      get attribute(): string {
        throw new Error("boom");
      },
    } as unknown as AttributeHandler;
    const after = copy();
    expect(window.lvtAttributes!.push(throwing, after)).toBe(2);
    expect(getRegisteredAttributes()).toContain(after);
    expect(error).toHaveBeenCalled();
    error.mockRestore();
  });

  it("does not register the queue twice if the bundle evaluates twice", () => {
    (window.lvtAttributes ||= []).push(copy());
    installAttributeQueue();
    installAttributeQueue();
    expect(getRegisteredAttributes()).toHaveLength(1);
  });
});

describe("connect pass", () => {
  it("runs a pre-connect declarative handler over SSR'd markup with no render", () => {
    const added = jest.fn();
    registerAttribute({ attribute: "lvt-x:copy", onElementAdded: added });
    attach(makeWrapper(`<button lvt-x:copy="https://a">Copy</button>`));
    expect(added).toHaveBeenCalledTimes(1);
  });

  it("is idempotent for declarative handlers across reconnects", () => {
    const added = jest.fn();
    registerAttribute({ attribute: "lvt-x:copy", onElementAdded: added });
    const root = makeWrapper(`<button lvt-x:copy="https://a">Copy</button>`);
    const r = attach(root);
    detachRegistryRoot(r);
    attachRegistryRoot(r);
    expect(added).toHaveBeenCalledTimes(1);
  });

  it("runs a low-level handler only when it opts in with runOnConnect", () => {
    const optedIn = jest.fn();
    const notOptedIn = jest.fn();
    registerAttribute({ name: "a", selectors: ["[a]"], runOnConnect: true, setup: optedIn });
    registerAttribute({ name: "b", selectors: ["[b]"], setup: notOptedIn });
    attach(makeWrapper(""));
    expect(optedIn).toHaveBeenCalledTimes(1);
    expect(notOptedIn).not.toHaveBeenCalled();
  });

  it("hands runOnConnect handlers the server channel when they asked for it", () => {
    const send = jest.fn();
    let seen: SendFn | undefined;
    registerAttribute({
      name: "dispatcher",
      selectors: ["[x]"],
      needsServerChannel: true,
      runOnConnect: true,
      setup: (ctx) => {
        seen = ctx.send;
      },
    });
    attach(makeWrapper(""), { send });
    expect(seen).toBe(send);
  });

});

// M5e decision 3: the client listens to each event name that it finds in lvt-on:.
describe("an event name of lvt-on:", () => {
  function delegatorFor(wrapper: Element, send: jest.Mock): EventDelegator {
    const context: EventDelegationContext = {
      getWrapperElement: () => wrapper,
      send,
      sendHTTPMultipart: jest.fn(),
      setActiveSubmission: jest.fn(),
      triggerPendingUploads: jest.fn(),
      hasTransport: () => true,
    };
    return new EventDelegator(context, createLogger({ scope: "test", level: "silent" }));
  }

  const widget = `<my-widget id="w" lvt-on:my-widget-change="Save"></my-widget>`;
  const fire = () =>
    document.getElementById("w")!.dispatchEvent(new CustomEvent("my-widget-change", { bubbles: true }));

  it("routes a custom event without a declaration, and not after teardown", () => {
    const send = jest.fn();
    const delegator = delegatorFor(makeWrapper(widget), send);
    delegator.setupEventDelegation();
    fire();
    expect(send).toHaveBeenCalledWith(expect.objectContaining({ action: "Save" }));
    delegator.teardownForWrapper(null);
    fire();
    expect(send).toHaveBeenCalledTimes(1);
  });
});
