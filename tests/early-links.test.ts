import { EarlyLinks } from "../dom/early-links";

const rules = () => document.querySelectorAll<HTMLScriptElement>("script[type=speculationrules]");
let newest: number;
let early: EarlyLinks;
let opened: string[];
let navigation: EventTarget;

const tell = (type: string, id = "away") => document.getElementById(id)!.dispatchEvent(new Event(type, { bubbles: true }));
const frame = () => jest.advanceTimersByTime(50);

/** The browser starts to open a page. It returns false if the client stopped that. */
function navigate(to: string, more: object = {}): boolean {
  const event = Object.assign(new Event("navigate", { cancelable: true }), {
    navigationType: "push", userInitiated: false, formData: null, downloadRequest: null,
    destination: { url: new URL(to, location.href).href, sameDocument: false }, ...more,
  });
  return navigation.dispatchEvent(event);
}
const click = (to: string) => navigate(to, { userInitiated: true });

beforeEach(() => {
  jest.useFakeTimers();
  history.replaceState(null, "", "/a(1)?q=1");
  document.head.innerHTML = "";
  document.body.innerHTML = `<div data-lvt-id="x"><a href="/b"><b id="b">b</b></a><a id="c" href="/c">c</a><p id="away">p</p></div>`;
  (HTMLScriptElement as any).supports = (type: string) => type === "speculationrules";
  (window as any).isSecureContext = true;
  (window as any).navigation = navigation = new EventTarget();
  newest = 5;
  early = new EarlyLinks(() => newest);
  opened = [];
  const open = early.open.bind(early);
  jest.spyOn(early, "open").mockImplementation((address, how) => {
    opened.push(`${how} ${address.replace(location.origin, "")}`);
    open("#", how); // jsdom cannot open a page
  });
});
afterEach(() => {
  early.stop();
  jest.useRealTimers();
  delete (HTMLScriptElement as any).supports;
  delete (window as any).isSecureContext;
  delete (window as any).navigation;
});

const start = () => {
  early.start(`[data-lvt-id="x"]`);
  frame();
};

describe("the rule", () => {
  it("is one, with the nonce of the scripts of the page", () => {
    document.head.innerHTML = `<script nonce="n1" type="text/plain"></script>`;
    start();
    start();
    expect(rules()).toHaveLength(1);
    expect(rules()[0].nonce).toBe("n1");
    const { tag, prefetch: [{ where, eagerness }] } = JSON.parse(rules()[0].textContent!);
    expect(tag).toBe("lvt");
    expect(eagerness).toBe("conservative");
    expect(JSON.stringify(where)).toContain(JSON.stringify(`${location.origin}/a\\(1\\)\\?*`));
  });

  it.each([
    ["without speculation rules", () => ((HTMLScriptElement as any).supports = () => false)],
    ["on plain http, where the browser does not fetch early", () => ((window as any).isSecureContext = false)],
    ["without the event navigate", () => delete (window as any).navigation],
  ])("does not come %s", (_, change) => {
    change();
    start();
    expect(rules()).toHaveLength(0);
  });

  it("comes at once, and after an old rule only when a frame passed", () => {
    const start = () => early.start(`[data-lvt-id="x"]`);
    (EarlyLinks as any).hadRule = false;
    start();
    expect(rules()).toHaveLength(1);
    early.stop();
    early = new EarlyLinks(() => newest); // of a second client in the same page
    start();
    expect(rules()).toHaveLength(0);
    frame();
    expect(rules()).toHaveLength(1);
  });

  it("does not come back after stop, and comes again with a new start", () => {
    start();
    early.stop();
    tell("pointerdown", "b");
    frame();
    expect(rules()).toHaveLength(0);
    start();
    expect(rules()).toHaveLength(1);
  });

  it("does not come at all if stop is faster than the frame", () => {
    early.start("x");
    early.stop();
    frame();
    expect(rules()).toHaveLength(0);
  });

  it("does not come back if a policy refused it, because each one is a report", () => {
    start();
    rules()[0].dispatchEvent(new Event("securitypolicyviolation"));
    early.end();
    frame();
    expect(rules()).toHaveLength(0);
  });

  it("stops nothing if the page allows no text in scripts", () => {
    const text = jest.spyOn(HTMLScriptElement.prototype, "textContent", "set").mockImplementation(() => { throw new TypeError("trusted types"); });
    try {
      start();
    } finally {
      text.mockRestore();
    }
    early.end();
    frame();
    expect(rules()).toHaveLength(0);
  });
});

describe("a fetched page serves one press", () => {
  beforeEach(start);

  /** The rule goes, and a new one comes after the next frame. */
  const renews = (old: Element) => {
    expect(rules()).toHaveLength(0);
    frame();
    expect([rules().length, rules()[0] === old]).toEqual([1, false]);
  };

  it.each(["pointerup", "pointercancel"])("no click comes after %s", (type) => {
    const [old] = rules();
    tell("pointerdown", "b");
    tell(type);
    jest.advanceTimersByTime(99);
    expect(rules()[0]).toBe(old);
    jest.advanceTimersByTime(1);
    renews(old);
  });

  it("the click uses it, and the rule stays until the page leaves", () => {
    const [old] = rules();
    tell("pointerdown", "b");
    tell("pointerup", "b");
    expect(click("/b#part")).toBe(true);
    jest.advanceTimersByTime(20_000); // a slow server
    expect(rules()[0]).toBe(old);
    window.dispatchEvent(new Event("pagehide"));
    renews(old); // after Back
    expect(opened).toEqual([]);
  });

  it("a press on nothing changes nothing", () => {
    const [old] = rules();
    tell("pointerdown");
    tell("pointerup");
    frame();
    frame();
    expect([rules()[0] === old, click("/b"), navigate("/b")]).toEqual([true, true, true]);
  });

  it("the second press ends the first one, if the browser stayed on the page", () => {
    const [old] = rules();
    tell("pointerdown", "b");
    click("/b"); // a file
    tell("pointerdown", "b");
    renews(old);
  });

  it.each([
    ["an action started since the press", () => newest++, { userInitiated: true }],
    ["a script opens the page while the button is down", () => {}, {}],
    ["a script opens the page after a file", () => click("/b"), {}],
  ])("the client opens a new page if %s", (_, change, more) => {
    const [old] = rules();
    tell("pointerdown", "b");
    change();
    expect(navigate("/b#part", more)).toBe(false);
    expect(opened).toEqual(["assign /b#part"]);
    renews(old);
    expect(click("/b")).toBe(true);
  });

  it("an action that ran at the press makes the page old", () => {
    newest = NaN;
    tell("pointerdown", "b");
    newest = 6;
    expect(click("/b")).toBe(false);
  });

  it("keeps how a script opens the page", () => {
    tell("pointerdown", "b");
    navigate("/b", { navigationType: "replace" });
    expect(opened).toEqual(["replace /b"]);
  });

  it.each([
    ["a different page", "/c", {}],
    ["a form", "/b", { formData: new FormData() }],
    ["a load again", "/b", { navigationType: "reload" }],
    ["Back", "/b", { navigationType: "traverse" }],
    ["a download", "/b", { downloadRequest: "" }],
  ])("the browser itself goes on with %s, without the old rule", (_, to, more) => {
    const [old] = rules();
    tell("pointerdown", "b");
    expect(navigate(to, more)).toBe(true);
    renews(old);
    expect(opened).toEqual([]);
  });

  it("a change of the address in the page is no end", () => {
    const [old] = rules();
    tell("pointerdown", "b");
    navigate("#part", { destination: { url: location.href, sameDocument: true } });
    expect(rules()[0]).toBe(old);
  });
});
