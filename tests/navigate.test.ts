import { LinkInterceptor, type LinkInterceptorContext } from "../dom/link-interceptor";

const HERE = "/claude?s=initial";
const tick = () => new Promise((done) => setTimeout(done));
const at = () => location.pathname + location.search + location.hash;

let wrapper: HTMLElement;
let isOpen: boolean;
let ownsPage: boolean;
let old: string[];
let calls: string[];
let saves: (() => void)[] | undefined;
let interceptor: LinkInterceptor;

const path = (href: string) => href.replace(location.origin, "");
const context: LinkInterceptorContext = {
  getWrapperElement: () => wrapper,
  ownsPage: () => ownsPage,
  sendNavigate: (href) => isOpen && calls.push(`navigate ${path(href)}`) > 0,
  leaving: () => saves && new Promise<void>((done) => saves!.push(done)),
  isOld: (href) => old.includes(path(href)),
  loadPage: (href) => void calls.push(`load ${path(href)}`),
  loadAgain: () => void calls.push(`again ${at()}`),
};

beforeEach(() => {
  history.replaceState(null, "", HERE);
  document.body.innerHTML = `<div data-lvt-id="links"></div>`;
  wrapper = document.body.firstElementChild as HTMLElement;
  [isOpen, ownsPage, old, calls, saves] = [true, true, [], [], undefined];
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

  it("to an address that the browser fetched too early opens a new page", () => {
    old = ["/other"];
    expect([click(link("/third")), click(link("/other"))]).toEqual(["browser", "client"]);
    expect(calls).toEqual(["load /other"]);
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
  it("run Mount with the query of the address", () => {
    click(link("/claude?s=2"));
    back(HERE);
    back("/claude?s=2");
    back("/claude?s=2");
    expect(calls).toEqual(["navigate /claude?s=2", `navigate ${HERE}`, "navigate /claude?s=2"]);
  });

  it("do nothing between two parts of the page", () => {
    back(`${HERE}#part`);
    expect(calls).toEqual([]);
  });

  it("run Mount after a redirect changed the address", () => {
    history.pushState(null, "", "/claude?s=saved");
    interceptor.shows(location.href);
    back(HERE);
    expect(calls).toEqual([`navigate ${HERE}`]);
  });

  it("load the page if it has a different path, or without a WebSocket", async () => {
    back("/other?a=1");
    await tick();
    isOpen = false;
    back("/other");
    await tick();
    expect(calls).toEqual(["again /other?a=1", "again /other"]);
  });
});

describe("while a save waits for its answer", () => {
  const end = () => (saves!.forEach((done) => done()), tick());
  beforeEach(() => void (saves = []));

  it("the page opens after the answer", async () => {
    expect(click(link("/other"))).toBe("client");
    await tick();
    expect(calls).toEqual([]);
    await end();
    expect(calls).toEqual(["load /other"]);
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
