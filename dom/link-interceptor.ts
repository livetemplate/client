import { matches } from "./form-methods";
import { elementPath, isCancelled, listenLast } from "./cancelled";
import { isHashLinkTarget, activateHashTarget } from "./hash-link";
import { getAttribute, hasAttribute } from "../utils/read-node";

export interface LinkInterceptorContext {
  getWrapperElement(): Element | null;
  /** False for an app inside a page that is not its own: the address stays, and Back is for that page. */
  ownsPage?(): boolean;
  handleNavigationResponse(html: string, destinationHref: string): void;
  // Send an in-band navigate message over the existing WebSocket.
  // Returns true if the message was sent, false if it was dropped
  // (e.g. WS not open). The caller uses this to decide whether to push
  // browser history state — only advancing the URL when the server will
  // actually receive the navigate eliminates the TOCTOU window where
  // the WS could close between canSendNavigate() and the actual send.
  sendNavigate(href: string): boolean;
  /** Before the client fetches a different page: the saves that wait go out. */
  leaving?(): Promise<void> | undefined;
  // Returns true when an in-band navigate message can be sent (i.e.
  // WebSocket mode is active and the socket is OPEN). In HTTP mode or
  // when the WS is not yet open, this is false and the same-pathname
  // fast path must fall through to a normal fetch.
  canSendNavigate(): boolean;
  // Headers for the fetch of a page to which the client then connects.
  pageHeaders?(href: string): Record<string, string>;
}

/**
 * Intercepts <a> clicks within the LiveTemplate wrapper for SPA navigation.
 *
 * - Same pathname (query-string change only) -> sends __navigate__ over WS;
 *   no fetch, no DOM replace, no reconnect.
 * - Different pathname (cross-handler or just different route) -> fetches
 *   new HTML and hands it to handleNavigationResponse, which decides
 *   between same-handler DOM replace and cross-handler reconnect.
 * - External links, target="_blank", download, and lvt-nav:no-intercept
 *   are skipped, and so is a click with a modifier key.
 *
 * Uses AbortController to cancel in-flight fetches when a new navigation
 * starts (rapid clicks, back/forward during fetch).
 */
export class LinkInterceptor {
  private popstateListener: (() => void) | null = null;
  private abortController: AbortController | null = null;
  /** The links whose page is on its way. */
  loading = 0;
  // Tracks the URL that was last successfully navigated to (or the initial
  // page URL). Updated after each in-band __navigate__ push and after each
  // fetch-based navigation. The popstate handler uses this to compare the
  // target URL against the URL we were actually at *before* the browser
  // changed window.location, because by the time popstate fires, the browser
  // has already moved window.location to the target — making a naive
  // window.location comparison always look like a same-URL no-op.
  private currentHref: string = window.location.href;

  constructor(
    private readonly context: LinkInterceptorContext
  ) {}

  /**
   * Remove the click listener registered by setup() for a specific
   * wrapper ID. Call this before cross-handler navigation changes the
   * wrapper's data-lvt-id, to prevent orphaned listeners.
   *
   * Also aborts any in-flight navigate() fetch so it cannot call
   * handleNavigationResponse after teardown and trigger a duplicate
   * or out-of-date navigation.
   */
  teardownForWrapper(wrapperId: string | null): void {
    // Abort any in-flight fetch — whether or not a wrapper ID is passed.
    // The caller may be tearing down before a cross-handler transition,
    // and we don't want a pending fetch to land post-teardown.
    this.abortController?.abort();
    this.abortController = null;

    if (!wrapperId) return;
    const listenerKey = `__lvt_link_intercept_${wrapperId}`;
    (document as any)[listenerKey]?.();
    delete (document as any)[listenerKey];
  }

  /** The client ended: a link and Back are for the browser. */
  teardown(wrapperId: string | null): void {
    this.teardownForWrapper(wrapperId);
    if (this.popstateListener) window.removeEventListener("popstate", this.popstateListener);
    this.popstateListener = null;
  }

  setup(wrapper: Element): void {
    // Refresh currentHref so the popstate handler compares against the URL
    // that is actually showing when this setup runs, not a stale value from
    // a previous navigation or from construction time (which may predate the
    // first history.replaceState in tests and cross-handler nav re-setups).
    this.currentHref = window.location.href;

    const wrapperId = getAttribute(wrapper, "data-lvt-id");
    const listenerKey = `__lvt_link_intercept_${wrapperId}`;
    (document as any)[listenerKey]?.();

    const listener = (e: Event) => {
      const currentWrapper = this.context.getWrapperElement();
      if (!currentWrapper) return;

      const path = elementPath(e, currentWrapper);
      const target = path.find((el) => matches(el, "a[href]")) as HTMLAnchorElement | undefined;
      // A link in an app inside this one is of that app.
      if (!target || path.find((el) => hasAttribute(el, "data-lvt-id")) !== currentWrapper) return;

      if (isCancelled(e)) return;

      if (this.shouldSkip(target, e as MouseEvent)) return;
      if (target.origin !== window.location.origin) {
        // The browser opens it. A mailto: link leaves the page here, and a different link can still wait.
        if (/^https?:$/.test(target.protocol)) this.start();
        return;
      }

      const isHere = target.pathname === window.location.pathname && target.search === window.location.search;
      if (target.hasAttribute("lvt-nav:no-intercept")) return isHere ? undefined : this.leave(e, target.href);

      if (!this.ownsPage) {
        const isOwn = target.pathname === window.location.pathname && target.search !== new URL(this.currentHref).search;
        if (isOwn && this.context.canSendNavigate() && this.context.sendNavigate(target.href)) {
          e.preventDefault();
          this.start();
          this.currentHref = target.href;
        } else if (!isHere) this.leave(e, target.href);
        return;
      }

      if (isHere && target.hash) {
        const hashId = target.hash.slice(1);
        if (hashId && isHashLinkTarget(hashId)) {
          e.preventDefault();
          activateHashTarget(hashId);
        }
        return;
      }

      e.preventDefault();
      this.navigate(target.href);
    };

    (document as any)[listenerKey] = listenLast("click", listener);

    // Handle back/forward navigation
    if (!this.popstateListener && this.ownsPage) {
      this.popstateListener = () => {
        // Capture the URL we were at *before* the browser moved to the new
        // history entry. This lets navigate() compare pathname+search against
        // the previous URL rather than window.location (which already reflects
        // the target after popstate fires).
        const prevHref = this.currentHref;
        this.currentHref = window.location.href;
        this.navigate(window.location.href, false, prevHref);
      };
      window.addEventListener("popstate", this.popstateListener);
    }
  }

  /**
   * The browser opens the page of a link. A save goes over a different connection than the request
   * for the page, so the browser waits for its answer. Else the page can have the old text.
   */
  private leave(e: Event, href: string): void {
    const signal = this.start();
    const saved = this.context.leaving?.();
    if (!saved) return;
    e.preventDefault();
    void saved.then(() => signal.aborted || window.location.assign(href));
  }

  /** The last link wins, so one that waits or loads ends. */
  private start(): AbortSignal {
    this.abortController?.abort();
    this.abortController = new AbortController();
    return this.abortController.signal;
  }

  private get ownsPage(): boolean {
    return this.context.ownsPage?.() ?? true;
  }

  private shouldSkip(link: HTMLAnchorElement, click: MouseEvent): boolean {
    // A new tab, a new window or a download
    if (click.button || click.ctrlKey || click.metaKey || click.shiftKey || click.altKey) return true;
    // target="_blank" or other targets
    if (link.target && link.target !== "_self") return true;
    // Download links
    if (link.hasAttribute("download")) return true;
    // mailto/tel/javascript
    const protocol = link.protocol;
    if (protocol !== "http:" && protocol !== "https:") return true;

    return false;
  }

  // The address of the page that a fetch returned. When the server redirected,
  // that is where the redirect ended, not the link's target: the live
  // connection must open for the page that is shown. A browser carries the
  // link's #fragment over a redirect, and response.url never has one.
  private finalHref(response: Response, target: URL): string {
    if (!response.redirected || !response.url) return target.href;
    const final = new URL(response.url);
    final.hash = target.hash;
    return final.href;
  }

  // prevHref is the URL the client was at *before* this navigation.
  // For link clicks (pushState=true) it defaults to window.location.href,
  // which is correct because pushState hasn't run yet. For popstate
  // (pushState=false) the popstate listener supplies the saved currentHref
  // so the same-pathname comparison reflects the real previous entry, not
  // window.location (which the browser already updated to the target).
  private async navigate(
    href: string,
    pushState: boolean = true,
    prevHref: string = window.location.href
  ): Promise<void> {
    const targetURL = new URL(href, window.location.origin);
    const refURL = new URL(prevHref, window.location.origin);
    const samePath =
      targetURL.origin === refURL.origin &&
      targetURL.pathname === refURL.pathname;

    if (samePath) {
      const sameSearch = targetURL.search === refURL.search;
      if (sameSearch) {
        // Hash-only change or exact same URL — the browser handles scroll
        // to the anchor; no server round-trip is needed. This also correctly
        // handles popstate for hash-only back/forward because the popstate
        // listener passes prevHref (the previous entry), so refURL reflects
        // where we came from rather than the already-updated window.location.
        //
        // Still abort any in-flight cross-path fetch: if a fetch was in
        // progress when the user clicked a hash anchor, we don't want it
        // to resolve and call handleNavigationResponse unexpectedly.
        this.abortController?.abort();
        this.abortController = null;
        return;
      }

      // __navigate__ fast path: same pathname, different search, WS mode.
      // Only for explicit forward navigation (pushState=true / link clicks).
      // For popstate (pushState=false) the search difference is real (it
      // compares against the previous entry via prevHref), but back/forward
      // must restore prior page state via a full fetch, not a WS message
      // that only forwards query data to Mount.
      if (pushState && this.context.canSendNavigate()) {
        // Abort any in-flight fetch even on the fast path: a user could
        // click a cross-path link (starting a fetch) and quickly click a
        // same-pathname link. Without aborting, the earlier fetch can
        // still resolve and call handleNavigationResponse, racing with the
        // in-band __navigate__ update.
        this.abortController?.abort();
        this.abortController = null;
        // sendNavigate returns true if the WS message was actually sent.
        // Push history state ONLY on success to keep window.location
        // consistent with what the server received.
        // If sent === false (defensive path — normally unreachable since
        // canSendNavigate() already checked readyState), fall through to
        // the normal fetch so the navigation isn't silently dropped.
        const sent = this.context.sendNavigate(href);
        if (sent) {
          window.history.pushState(null, "", href);
          this.currentHref = href;
          return;
        }
        // sendNavigate returned false — fall through to fetch as recovery.
      }
      // HTTP mode, WS not OPEN, sendNavigate returned false, or popstate:
      // fall through to normal fetch. pushState is handled downstream.
    }

    // Cancel any in-flight navigation fetch
    const signal = this.start();
    const saved = this.context.leaving?.();
    if (saved) await saved;
    if (signal.aborted) return;

    this.loading++;
    try {
      const response = await fetch(href, {
        credentials: "include",
        headers: { Accept: "text/html", ...this.context.pageHeaders?.(href) },
        signal,
      });

      if (!response.ok) {
        window.location.href = href;
        return;
      }

      const html = await response.text();
      const finalHref = this.finalHref(response, targetURL);

      // Push state BEFORE handling response so that cross-handler
      // navigation reconnects the WebSocket to the correct URL.
      // connect() derives the WebSocket path from window.location.
      if (pushState) {
        window.history.pushState(null, "", finalHref);
      } else if (finalHref !== targetURL.href) {
        // Back/forward: the browser already shows the history entry's URL,
        // and the server sent that one elsewhere.
        window.history.replaceState(null, "", finalHref);
      }

      this.currentHref = finalHref;
      this.context.handleNavigationResponse(html, finalHref);
    } catch (e: unknown) {
      // AbortError means a new navigation superseded this one — ignore
      if (e instanceof DOMException && e.name === "AbortError") return;
      window.location.href = href;
    } finally {
      this.loading--;
    }
  }
}
