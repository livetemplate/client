/**
 * Tests for in-band navigate message (same-handler SPA navigation).
 *
 * Same-pathname link clicks must bypass fetch() entirely and send a
 * {action: "__navigate__", data: <query params>} message over the
 * existing WebSocket. The server's event loop special-cases this
 * action name to re-run Mount with the new query data without
 * tearing down the connection — the in-band equivalent of Phoenix
 * LiveView's live_patch / handle_params.
 *
 * The regression these tests guard against is the devbox-dash bug
 * where clicking between same-handler variants (/claude?s=A vs
 * /claude?s=B) would swap DOM but leave the server's per-connection
 * state pinned to the original query params, so the next server-driven
 * refresh clobbered the DOM with stale content.
 */

import { LinkInterceptor, LinkInterceptorContext } from "../dom/link-interceptor";

describe("LinkInterceptor same-pathname navigate bypass", () => {
  let wrapper: HTMLElement;
  let sendNavigateSpy: jest.Mock<boolean, [string]>;
  let handleNavigationResponseSpy: jest.Mock<void, [string]>;
  let fetchMock: jest.SpyInstance;
  let interceptor: LinkInterceptor;

  beforeEach(() => {
    document.body.replaceChildren();
    wrapper = document.createElement("div");
    wrapper.setAttribute("data-lvt-id", "nav-test-wrapper");
    document.body.appendChild(wrapper);

    sendNavigateSpy = jest.fn().mockReturnValue(true);
    handleNavigationResponseSpy = jest.fn();
    // jsdom doesn't ship a global fetch; define a no-op stub so jest.spyOn
    // has something to wrap. jest.restoreAllMocks() in afterEach then cleans
    // up the spy automatically, even if beforeEach throws after this point.
    if (typeof (globalThis as any).fetch !== "function") {
      (globalThis as any).fetch = () => {};
    }
    fetchMock = jest
      .spyOn(globalThis as any, "fetch")
      .mockImplementation(() =>
        Promise.resolve(new Response("<html></html>", { status: 200 }))
      );

    const ctx: LinkInterceptorContext = {
      getWrapperElement: () => wrapper,
      handleNavigationResponse: handleNavigationResponseSpy,
      sendNavigate: sendNavigateSpy,
      canSendNavigate: () => true,
    };
    interceptor = new LinkInterceptor(ctx);
    interceptor.setup(wrapper);

    // Pin the current location so test navigations have something to
    // compare their pathname against. jsdom defaults to about:blank,
    // which has no useful pathname.
    history.replaceState(null, "", "/claude?s=initial");
  });

  afterEach(() => {
    jest.restoreAllMocks();
    // Tear down any listeners the interceptor added to document.
    interceptor.teardownForWrapper(wrapper.getAttribute("data-lvt-id"));
  });

  it("same-pathname link click sends navigate message, no fetch", async () => {
    // Build a link whose href shares the current pathname but has
    // a different query string.
    const link = document.createElement("a");
    link.href = "/claude?s=new-session";
    link.textContent = "switch";
    wrapper.appendChild(link);

    // Simulate a real user click.
    link.click();

    // Give the async navigate path a microtask to run.
    await Promise.resolve();

    expect(sendNavigateSpy).toHaveBeenCalledTimes(1);
    expect(sendNavigateSpy.mock.calls[0][0]).toContain("s=new-session");
    expect(fetchMock).not.toHaveBeenCalled();
    expect(handleNavigationResponseSpy).not.toHaveBeenCalled();

    // History state should have been updated so a subsequent
    // reload picks up the new URL.
    expect(window.location.search).toBe("?s=new-session");
  });

  describe("with a save that waits for its answer", () => {
    let saved: () => void;
    let isWaiting: boolean;
    const tick = () => new Promise((done) => setTimeout(done));
    const link = (html: string) => {
      wrapper.insertAdjacentHTML("beforeend", html);
      return wrapper.lastElementChild as HTMLAnchorElement;
    };
    const isLeft = (el: HTMLElement) => {
      const click = new MouseEvent("click", { bubbles: true, cancelable: true });
      const stay = (e: Event) => setTimeout(() => e.preventDefault());
      el.addEventListener("click", stay);
      return el.dispatchEvent(click);
    };
    beforeEach(() => {
      isWaiting = true;
      (interceptor as any).context.leaving = () => (isWaiting ? new Promise<void>((done) => (saved = done)) : undefined);
      jest.spyOn(console, "error").mockImplementation(() => {}); // jsdom cannot load a page
    });

    it("the client asks for the next page after the answer", async () => {
      link(`<a href="/other">o</a>`).click();
      await tick();
      expect(fetchMock).not.toHaveBeenCalled();
      saved();
      await tick();
      expect(fetchMock.mock.calls.map(([href]: [string]) => new URL(href).pathname)).toEqual(["/other"]);
    });

    it("a second link in this time takes the place of the first one", async () => {
      link(`<a href="/one">1</a>`).click();
      const first = saved;
      link(`<a href="/two">2</a>`).click();
      [first, saved].forEach((end) => end());
      await tick();
      expect(fetchMock.mock.calls.map(([href]: [string]) => new URL(href).pathname)).toEqual(["/two"]);
    });

    describe("the last link wins, also one that the browser opens", () => {
      const app = (path: string) => `<a href="${path}">a</a>`;
      const browser = (path: string) => `<a href="${path}" lvt-nav:no-intercept>b</a>`;
      let opened: string[];
      let ends: (() => void)[];
      beforeEach(() => {
        [opened, ends] = [[], []];
        const all = ends;
        fetchMock.mockResolvedValue({ ok: true, text: async () => "" });
        (interceptor as any).context.leaving = () => new Promise<void>((done) => all.push(done));
        // jsdom has no way to watch location.assign, but it says which page it cannot open.
        jest.spyOn(console, "error").mockImplementation((error: any) => void opened.push(String(error?.message ?? error)));
      });
      const go = async (...html: string[]) => {
        html.map(link).forEach((el) => el.click());
        ends.forEach((end) => end());
        await tick();
        await tick();
        return [fetchMock.mock.calls.map(([href]: [string]) => new URL(href).pathname), opened.filter((text) => /navigation/.test(text)).length];
      };

      it("both of the browser", async () => expect(await go(browser("/one"), browser("/two"))).toEqual([[], 1]));
      it("first the browser", async () => expect(await go(browser("/one"), app("/two"))).toEqual([["/two"], 0]));
      it("first the client", async () => expect(await go(app("/one"), browser("/two"))).toEqual([[], 1]));
      it("the second one is of a different site", async () => {
        const out = link(`<a href="https://example.com/x">x</a>`);
        out.addEventListener("click", (e) => setTimeout(() => e.preventDefault()));
        link(browser("/one")).click();
        out.click();
        await tick();
        const before = opened.length; // jsdom also tries to open this one
        ends.forEach((end) => end());
        await tick();
        expect(opened.length).toBe(before);
      });
      it.each(["mailto:a@example.com", "tel:123"])("%s does not end the first one", async (href) => {
        link(browser("/one")).click();
        const other = link(`<a href="${href}">m</a>`);
        other.addEventListener("click", (e) => setTimeout(() => e.preventDefault()));
        other.click();
        await tick();
        const before = opened.length;
        ends.forEach((end) => end());
        await tick();
        expect(opened.length).toBe(before + 1);
      });
      it("a new tab does not end the first one", async () => {
        expect(await go(browser("/one"), `<a href="/two" target="_blank">t</a>`)).toEqual([[], 1]);
      });
    });

    it("the browser also waits with a link that it opens itself", async () => {
      const el = link(`<a href="/other" lvt-nav:no-intercept>o</a>`);
      expect(isLeft(el)).toBe(false);
      expect(isLeft(link(`<a href="${window.location.pathname}${window.location.search}#part" lvt-nav:no-intercept>part</a>`))).toBe(true);
      expect(fetchMock).not.toHaveBeenCalled();
      isWaiting = false;
      expect(isLeft(el)).toBe(true);
    });
  });

  it("different-pathname link click goes through fetch, not navigate", async () => {
    const link = document.createElement("a");
    link.href = "/other-page";
    link.textContent = "other";
    wrapper.appendChild(link);

    link.click();

    // Give the sync portion of LinkInterceptor.navigate a microtask.
    // We're only asserting that fetch() was invoked (the key branch
    // point) and sendNavigate was NOT — not that the post-fetch chain
    // completed.
    await Promise.resolve();

    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(sendNavigateSpy).not.toHaveBeenCalled();
  });

  it("external-origin link click is not intercepted at all", async () => {
    const link = document.createElement("a");
    link.href = "https://example.com/claude?s=foo";
    link.textContent = "external";
    wrapper.appendChild(link);

    link.click();
    await Promise.resolve();

    expect(sendNavigateSpy).not.toHaveBeenCalled();
    expect(fetchMock).not.toHaveBeenCalled();
    expect(handleNavigationResponseSpy).not.toHaveBeenCalled();
  });

  it("target=\"_blank\" link click is skipped", async () => {
    const link = document.createElement("a");
    link.href = "/claude?s=blank-target";
    link.target = "_blank";
    wrapper.appendChild(link);

    link.click();
    await Promise.resolve();

    expect(sendNavigateSpy).not.toHaveBeenCalled();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("target=\"_self\" link click is intercepted (treated like default)", async () => {
    const link = document.createElement("a");
    link.href = "/claude?s=self-target";
    link.target = "_self";
    wrapper.appendChild(link);

    link.click();
    await Promise.resolve();

    expect(sendNavigateSpy).toHaveBeenCalledTimes(1);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("download link click is skipped", async () => {
    const link = document.createElement("a");
    link.href = "/claude?file=report.csv";
    link.setAttribute("download", "report.csv");
    wrapper.appendChild(link);

    link.click();
    await Promise.resolve();

    expect(sendNavigateSpy).not.toHaveBeenCalled();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("lvt-nav:no-intercept link click is skipped", async () => {
    const link = document.createElement("a");
    link.href = "/claude?s=opt-out";
    link.setAttribute("lvt-nav:no-intercept", "");
    wrapper.appendChild(link);

    link.click();
    await Promise.resolve();

    expect(sendNavigateSpy).not.toHaveBeenCalled();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it.each([
    ["mailto:user@example.com", "mailto"],
    ["tel:+1234567890", "tel"],
    ["javascript:void(0)", "javascript"],
  ])("non-http protocol %s is skipped", async (href, _name) => {
    const link = document.createElement("a");
    link.href = href;
    wrapper.appendChild(link);

    link.click();
    await Promise.resolve();

    expect(sendNavigateSpy).not.toHaveBeenCalled();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("same-pathname click aborts any in-flight cross-path fetch", async () => {
    // Regression: if a cross-path fetch is in flight and the user then
    // clicks a same-pathname link, the earlier fetch must be aborted so
    // it cannot later call handleNavigationResponse and race with the
    // in-band __navigate__ update.

    // First, initiate a cross-path fetch that never resolves until aborted.
    let capturedSignal: AbortSignal | null = null;
    fetchMock.mockImplementation((_url: string, opts: RequestInit) => {
      capturedSignal = opts.signal as AbortSignal;
      // Never resolve — the test controls when this settles via the signal.
      return new Promise((_resolve, _reject) => {
        opts.signal?.addEventListener("abort", () => {
          _reject(new DOMException("AbortError", "AbortError"));
        });
      });
    });

    const crossPathLink = document.createElement("a");
    crossPathLink.href = "/other-page?x=1";
    wrapper.appendChild(crossPathLink);
    crossPathLink.click();
    await Promise.resolve();

    // Cross-path click should have started a fetch and captured the signal.
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(capturedSignal).not.toBeNull();
    expect((capturedSignal as unknown as AbortSignal).aborted).toBe(false);

    // Now click a same-pathname link — this must abort the in-flight fetch.
    const samePathLink = document.createElement("a");
    samePathLink.href = "/claude?s=fast-nav";
    wrapper.appendChild(samePathLink);
    samePathLink.click();
    await Promise.resolve();

    expect(sendNavigateSpy).toHaveBeenCalledTimes(1);
    expect((capturedSignal as unknown as AbortSignal).aborted).toBe(true);
  });

  it("same-pathname with no query string still sends navigate (empty data)", async () => {
    // User clicks a link that drops all query params ("back to list").
    const link = document.createElement("a");
    link.href = "/claude";
    link.textContent = "all sessions";
    wrapper.appendChild(link);

    link.click();
    await Promise.resolve();

    expect(sendNavigateSpy).toHaveBeenCalledTimes(1);
    expect(fetchMock).not.toHaveBeenCalled();
    // The sendNavigate URL should be /claude (no query).
    const arg = sendNavigateSpy.mock.calls[0][0];
    expect(arg).not.toContain("s=");
  });

  it("HTTP mode: same-pathname click uses fetch, not navigate (canSendNavigate=false)", async () => {
    // When canSendNavigate() returns false (HTTP mode), the interceptor
    // must NOT enter the same-pathname fast path, because pushState would
    // fire before sendNavigate is called and sendNavigate would bail early
    // — leaving the URL permanently ahead of server state with no WS
    // reconnect to recover it. The fix: fall through to a normal fetch.
    interceptor.teardownForWrapper(wrapper.getAttribute("data-lvt-id"));

    const httpCtx: LinkInterceptorContext = {
      getWrapperElement: () => wrapper,
      handleNavigationResponse: handleNavigationResponseSpy,
      sendNavigate: sendNavigateSpy,
      canSendNavigate: () => false, // HTTP mode
    };
    const httpInterceptor = new LinkInterceptor(httpCtx);
    httpInterceptor.setup(wrapper);

    const link = document.createElement("a");
    link.href = "/claude?s=new-session";
    wrapper.appendChild(link);

    link.click();
    await Promise.resolve();

    // Must use fetch (not sendNavigate) even though pathname matches.
    expect(sendNavigateSpy).not.toHaveBeenCalled();
    expect(fetchMock).toHaveBeenCalledTimes(1);

    httpInterceptor.teardownForWrapper(wrapper.getAttribute("data-lvt-id"));
  });

  it("hash-only popstate does not trigger sendNavigate (regression: spurious Mount re-run)", async () => {
    // Regression guard: the popstate listener calls navigate() directly,
    // bypassing shouldSkip(). Without the pushState=true guard on the
    // __navigate__ fast path, a popstate (pushState=false) to the same
    // pathname+search with a different hash would fire sendNavigate({}) —
    // a spurious server-side Mount re-run with no query change.
    //
    // The critical assertion is that sendNavigate is NOT called. A fetch
    // may occur (popstate restoring prior page state via a full round-trip
    // is correct behaviour). We cannot guarantee fetch is skipped here
    // because LinkInterceptor tracks currentHref as a live field: the
    // beforeEach replaceState runs *after* setup(), so on the popstate
    // currentHref may reflect the previous test entry rather than
    // "?s=initial". The same-search optimisation therefore cannot fire
    // reliably in unit-test sequence, but that is a test-ordering
    // artefact — the production invariant (no spurious sendNavigate on
    // hash-only popstate) is what matters.
    history.pushState(null, "", "/claude?s=initial#section");
    expect(window.location.search).toBe("?s=initial"); // search unchanged

    // Dispatch popstate as the browser would on back/forward navigation.
    window.dispatchEvent(new PopStateEvent("popstate", { state: null }));
    await Promise.resolve();

    // sendNavigate must NOT be called — this is the actual regression.
    expect(sendNavigateSpy).not.toHaveBeenCalled();

    // Restore location for other tests.
    history.replaceState(null, "", "/claude?s=initial");
  });

  describe("a link whose server answer is a redirect", () => {
    const answer = (url: string, redirected: boolean) => {
      // jsdom has no Response.
      fetchMock.mockResolvedValue({
        ok: true,
        url,
        redirected,
        text: () => Promise.resolve("<html></html>"),
      });
    };
    const follow = async (href: string) => {
      const link = document.createElement("a");
      link.href = href;
      wrapper.appendChild(link);
      link.click();
      await new Promise((resolve) => setTimeout(resolve, 0));
    };
    const at = () => window.location.href.slice(window.location.origin.length);

    // The live connection opens for window.location, so the address must be
    // the page that is shown: at the link's own address the server would
    // render the page that the redirect left.
    it("shows the address where the redirect ended", async () => {
      answer(`${window.location.origin}/card/42?from=poster`, true);
      await follow("/card");

      expect(at()).toBe("/card/42?from=poster");
      expect(handleNavigationResponseSpy).toHaveBeenCalledWith(
        "<html></html>",
        window.location.href
      );
    });

    it("keeps the link's fragment, as the browser does", async () => {
      answer(`${window.location.origin}/card/42`, true);
      await follow("/card#stamps");

      expect(at()).toBe("/card/42#stamps");
    });

    it("corrects the history entry on back and forward, and adds none", async () => {
      answer(`${window.location.origin}/card/42`, true);
      history.pushState(null, "", "/card");
      const entries = history.length;
      window.dispatchEvent(new PopStateEvent("popstate", { state: null }));
      await new Promise((resolve) => setTimeout(resolve, 0));

      expect(at()).toBe("/card/42");
      expect(history.length).toBe(entries);
    });

    // The browser refuses another origin's address in the history, and the
    // link then opens as a normal navigation, which may go there.
    it("does not show a page of another origin in place", async () => {
      const before = at();
      const consoleError = jest.spyOn(console, "error").mockImplementation(() => {});
      answer("https://login.example.com/start", true);
      await follow("/card");

      expect(at()).toBe(before);
      expect(handleNavigationResponseSpy).not.toHaveBeenCalled();
      // jsdom cannot navigate and says so: the full navigation was tried.
      expect(String(consoleError.mock.calls[0]?.[0])).toContain("navigation");
    });

    it("keeps the link's address when there was no redirect", async () => {
      answer(`${window.location.origin}/card`, false);
      await follow("/card#stamps");

      expect(at()).toBe("/card#stamps");
    });
  });
});
