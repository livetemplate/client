import { LinkInterceptor, type LinkInterceptorContext } from "../dom/link-interceptor";

const HERE = "/claude?s=initial";
const tick = () => new Promise((done) => setTimeout(done));
const at = () => location.pathname + location.search + location.hash;

let wrapper: HTMLElement;
let isOpen: boolean;
let ownsPage: boolean;
let calls: string[];
let saves: (() => void)[] | undefined;
let interceptor: LinkInterceptor;

const path = (href: string) => href.replace(location.origin, "");
const context: LinkInterceptorContext = {
  getWrapperElement: () => wrapper,
  ownsPage: () => ownsPage,
  sendNavigate: (href) => isOpen && calls.push(`navigate ${path(href)}`) > 0,
  leaving: () => saves && new Promise<void>((done) => saves!.push(done)),
  loadPage: (href) => void calls.push(`load ${path(href)}`),
  reload: () => void calls.push(`reload ${at()}`),
};

beforeEach(() => {
  history.replaceState(null, "", HERE);
  document.body.innerHTML = `<div data-lvt-id="links"></div>`;
  wrapper = document.body.firstElementChild as HTMLElement;
  [isOpen, ownsPage, calls, saves] = [true, true, [], undefined];
  interceptor = new LinkInterceptor(context);
  interceptor.setup(wrapper);
});
afterEach(() => interceptor.teardown("links"));

/** Clicks the last link of the HTML. "browser" if the browser goes on with the click. */
function click(html: string, init: MouseEventInit = {}): string {
  wrapper.insertAdjacentHTML("beforeend", html);
  const link = Array.from(wrapper.querySelectorAll("a, area")).pop()!;
  let result = "";
  window.addEventListener("click", (e) => {
    result = e.defaultPrevented ? "client" : "browser";
    e.preventDefault(); // jsdom cannot open a page
  }, { once: true });
  link.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true, ...init }));
  return result;
}
const link = (href: string, more = "") => `<a href="${href}" ${more}>x</a>`;

/** What Back does: the browser changes the address, and then tells the page. */
function back(to: string): void {
  history.replaceState(null, "", to);
  window.dispatchEvent(new PopStateEvent("popstate"));
}
const frame = () => new Promise((done) => setTimeout(() => requestAnimationFrame(() => setTimeout(done))));

describe("a link in the page", () => {
  it.each(["/claude?s=new", "/claude"])("to %s changes only the query, over the WebSocket", (href) => {
    const { length } = history;
    expect(click(link(href))).toBe("client");
    expect([calls, at(), history.length]).toEqual([[`navigate ${href}`], href, length + 1]);
  });

  it.each([
    ["a different path", link("/other")],
    ["a different site", link("https://example.com/claude?s=foo")],
    ["a new tab", link("/claude?s=2", `target="_blank"`)],
    ["a download", link("/claude?s=2", "download")],
    ["no-intercept", link("/claude?s=2", "lvt-nav:no-intercept")],
    ["mail", link("mailto:user@example.com")],
    ["a script", link("javascript:void(0)")],
    ["a part of the page", link("#part")],
    ["a part of a different page", link("/other#part")],
  ])("is for the browser: %s", (_, html) => {
    expect(click(html)).toBe("browser");
    expect([calls, at()]).toEqual([[], HERE]);
  });

  it("is for the browser without a WebSocket", () => {
    isOpen = false;
    expect([click(link("/claude?s=2")), click(link(HERE))]).toEqual(["browser", "browser"]);
    expect([calls, at()]).toEqual([[], HERE]);
  });

  it('with target="_self" is as one without', () => {
    expect(click(link("/claude?s=2", `target="_self"`))).toBe("client");
  });
});

describe("a link to the address of the page", () => {
  it.each([HERE, "", "?s=initial"])("%j runs Mount again, without a new entry in the history", (href) => {
    const { length } = history;
    expect(click(link(href))).toBe("client");
    expect([calls, at(), history.length]).toEqual([[`navigate ${HERE}`], HERE, length]);
  });

  it.each([
    ["the button of a script", link("#")],
    ["the button of an action", link("", `lvt-on:click="save"`)],
    ["in the button of an action", `<p lvt-on:click="save">${link("")}</p>`],
  ])("does nothing if it is %s", (_, html) => {
    expect(click(html)).toBe("client");
    expect([calls, at()]).toEqual([[], HERE]);
  });

  it("is for the browser in a page that belongs to somebody else", () => {
    ownsPage = false;
    expect(click(link(HERE))).toBe("browser");
    expect(calls).toEqual([]);
  });
});

describe("Back and Forward", () => {
  it.each([true, false])("load the page if the query or the path changes (WebSocket: %s)", async (open) => {
    click(link("/claude?s=2"));
    isOpen = open;
    for (const address of [`${HERE}#part`, "/claude", "/other?a=1"]) {
      back(address);
      await frame();
    }
    expect(calls).toEqual(["navigate /claude?s=2", `reload ${HERE}#part`, "reload /claude", "reload /other?a=1"]);
  });

  it("do nothing between two parts of the page", async () => {
    back(`${HERE}#part`);
    back(HERE);
    await frame();
    expect(calls).toEqual([]);
  });

  it("load the page after a redirect changed the address", async () => {
    history.pushState(null, "", "/claude?s=saved");
    interceptor.addressChanged();
    back(HERE);
    await frame();
    expect(calls).toEqual([`reload ${HERE}`]);
  });

  it("keep the page after a link to ?, which adds nothing to the address", async () => {
    back("/claude");
    interceptor.setup(wrapper);
    expect(click(link("?"))).toBe("client");
    back("/claude#part");
    await frame();
    expect(calls).toEqual(["navigate /claude?"]);
  });

  it("load the page that the browser kept only if a link stopped the load", async () => {
    history.pushState(null, "", "/claude?box=1"); // of a script
    expect(interceptor.cameBack()).toBe(false);
    back(HERE);
    expect(interceptor.cameBack()).toBe(false);
    click(link("/claude?s=2"));
    back(HERE);
    click(link("/other"));
    await frame();
    expect(calls).toEqual(["navigate /claude?s=2"]);
    expect(interceptor.cameBack()).toBe(true);
    await frame();
    expect(calls).toEqual(["navigate /claude?s=2", `reload ${HERE}`]);
  });

  it("keep the page that the browser kept if a link loaded its query after Back", () => {
    click(link("/claude?s=2"));
    back(HERE);
    click(link("/other"));
    click(link("/claude?s=3"));
    history.pushState(null, "", "/claude?box=1"); // of a script
    expect(interceptor.cameBack()).toBe(false);
  });

  it("load the page again for each step during the load", async () => {
    click(link("/claude?s=2"));
    for (const address of [`${HERE}#part`, HERE, "/claude?s=2"]) {
      back(address);
      await frame();
    }
    expect(calls.slice(1)).toEqual([`reload ${HERE}#part`, `reload ${HERE}`, "reload /claude?s=2"]);
  });
});

it.each([true, false])("the entry of the page keeps its address and state, and no script sees the change (own page: %s)", (own) => {
  interceptor.teardown("links");
  history.replaceState({ n: 1 }, "", `${HERE}#part`);
  const [real, script] = [jest.spyOn(History.prototype, "replaceState"), jest.fn()];
  history.replaceState = script;
  ownsPage = own;
  interceptor.setup(wrapper);
  const { length } = real.mock.calls;
  delete (history as Partial<History>).replaceState;
  real.mockRestore();
  expect([length, script.mock.calls, at(), history.state]).toEqual([own ? 1 : 0, [], `${HERE}#part`, { n: 1 }]);
});

describe("the entry of the page", () => {
  const nav = window as any;
  afterEach(() => { delete nav.navigation; jest.restoreAllMocks(); });

  it.each([[{ draft: "a" }, 1], [undefined, 0]])("keeps the state %j of the Navigation API", (state, times) => {
    interceptor.teardown("links");
    const updateCurrentEntry = jest.fn();
    let kept: unknown = state;
    nav.navigation = { currentEntry: { getState: () => kept }, updateCurrentEntry };
    jest.spyOn(History.prototype, "replaceState").mockImplementation(() => { kept = undefined; });
    interceptor.setup(wrapper);
    expect(updateCurrentEntry.mock.calls).toEqual(Array(times).fill([{ state }]));
  });

  it("has its address in the call, and Back works if a script of the page fails there", async () => {
    interceptor.teardown("links");
    const seen: unknown[] = [];
    jest.spyOn(History.prototype, "replaceState").mockImplementation((_state, _title, url) => {
      seen.push(url);
      throw new Error("script");
    });
    interceptor.setup(wrapper);
    jest.restoreAllMocks();
    expect(seen).toEqual([location.href]);
    back("/claude?s=2");
    await frame();
    expect(calls).toEqual(["reload /claude?s=2"]);
  });
});

describe("while a save waits for its answer", () => {
  const end = () => (saves!.forEach((done) => done()), frame());
  beforeEach(() => void (saves = []));

  it("the page opens after the answer", async () => {
    expect(click(link("/other"))).toBe("client");
    await tick();
    expect(calls).toEqual([]);
    await end();
    expect(calls).toEqual(["load /other"]);
  });

  it("Back loads the page after the answer, and Forward before it ends this", async () => {
    click(link("/claude?s=2"));
    back(HERE);
    await frame();
    expect(calls).toEqual(["navigate /claude?s=2"]);
    back("/claude?s=2");
    await end();
    expect(calls).toEqual(["navigate /claude?s=2"]);
    back(HERE);
    await end();
    expect(calls).toEqual(["navigate /claude?s=2", `reload ${HERE}`]);
  });

  it.each([
    ["a different page", link("/two"), ["load /two"]],
    ["the same page", link("/claude?s=2"), ["navigate /claude?s=2"]],
    ["a different site", link("https://example.com/x"), []],
    ["a mail", link("mailto:a@example.com"), ["load /one"]],
    ["a new tab", link("/two", `target="_blank"`), ["load /one"]],
  ])("the last link wins: %s", async (_, second, expected) => {
    click(link("/one"));
    click(second);
    await end();
    expect(calls).toEqual(expected);
  });
});
