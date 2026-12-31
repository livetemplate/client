import { matches } from "./form-methods";
import { elementPath, isCancelled, listenLast } from "./cancelled";
import { isHashLinkTarget, activateHashTarget } from "./hash-link";
import { getAttribute, hasAttribute } from "../utils/read-node";

export interface LinkInterceptorContext {
  getWrapperElement(): Element | null;
  /** False for an app inside a page that is not its own: the address stays, and Back is for that page. */
  ownsPage?(): boolean;
  /** Runs Mount with the query of this address over the open WebSocket. False if none is open. */
  sendNavigate(href: string): boolean;
  /** Before a different page: the saves that wait go out. */
  leaving?(): Promise<void> | undefined;
  loadPage(href: string): void;
  /** Loads the page of the address that the browser shows, as its reload button does. */
  reload(): void;
}

/** Without the hash. "/a" and "/a?" are the same address here. */
const addressOf = ({ pathname, search }: Location | HTMLAnchorElement): string => pathname + search;

/**
 * Follows the links in the wrapper that change only the query: Mount runs again over the open
 * WebSocket, and the page stays. A link to the address of the page also runs Mount, as a new load
 * does. All other links are for the browser. Back and Forward load the page if the query changes:
 * the state of the open page can have more than its address, and can be of a different user.
 */
export class LinkInterceptor {
  private popstateListener: (() => void) | null = null;
  private abortController: AbortController | null = null;
  /** The address of the state that the page shows. "" while the page loads again. */
  private shown = addressOf(window.location);
  /** Back changed the address, and the page of this address did not come yet. */
  private isBehind = false;

  constructor(
    private readonly context: LinkInterceptorContext
  ) {}

  teardownForWrapper(wrapperId: string | null): void {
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

  /** The page now has the address of the browser, without a link. */
  addressChanged(): void {
    this.shown = addressOf(window.location);
  }

  /** The browser shows the page that it kept. Loads it if a link stopped the load of Back. */
  cameBack(): boolean {
    return this.isBehind && this.wentBack();
  }

  setup(wrapper: Element): void {
    this.addressChanged();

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

      const isOwnPath = target.pathname === window.location.pathname;
      const isHere = isOwnPath && target.search === window.location.search;
      if (target.hasAttribute("lvt-nav:no-intercept")) return isHere ? undefined : this.leave(e, target.href);

      if (!this.ownsPage) {
        if (isOwnPath && addressOf(target) !== this.shown && this.changeQuery(target)) e.preventDefault();
        else if (!isHere) this.leave(e, target.href);
        return;
      }

      // Many scripts use a link to "#" as a button.
      if (isHere && target.href.includes("#")) {
        const hashId = target.hash.slice(1);
        if (hashId && isHashLinkTarget(hashId)) {
          e.preventDefault();
          activateHashTarget(hashId);
        } else if (!hashId) e.preventDefault();
        return;
      }
      if (isHere && path.some((el) => hasAttribute(el, "lvt-on:click"))) {
        e.preventDefault(); // this link is the button of an action
        return;
      }

      if (isOwnPath && this.changeQuery(target)) {
        e.preventDefault();
        if (!isHere) window.history.pushState(null, "", target.href);
      } else this.leave(e, target.href);
    };

    (document as any)[listenerKey] = listenLast("click", listener);

    if (!this.popstateListener && this.ownsPage) {
      this.popstateListener = () => this.wentBack();
      window.addEventListener("popstate", this.popstateListener);
      this.makeEntryOfGet();
    }
  }

  /**
   * If the page is the answer to a form, Back to it must not send the form again. This makes its
   * entry one of a GET. A script that replaced history.replaceState, to count pages, does not see it.
   */
  private makeEntryOfGet(): void {
    try {
      // The Navigation API has a second state for the entry, and the call empties it.
      const { navigation } = window as any;
      const state = navigation?.currentEntry?.getState();
      History.prototype.replaceState.call(window.history, window.history.state, "", window.location.href);
      if (state !== undefined) navigation.updateCurrentEntry({ state });
    } catch {
      // A script replaced one of the methods, and it fails. The page works without this.
    }
  }

  /** Back or Forward, between two addresses of this document. A new hash alone loads nothing. */
  private wentBack(): boolean {
    const signal = this.start();
    this.isBehind = addressOf(window.location) !== this.shown;
    if (!this.isBehind) return false;
    const saved = this.context.leaving?.() ?? Promise.resolve();
    // The browser scrolls to the old place in the next frame, and a reload after it keeps this place.
    void saved.then(() => requestAnimationFrame(() => setTimeout(() => {
      if (signal.aborted) return;
      this.shown = ""; // one more step back during the load must load again
      this.context.reload();
    })));
    return true;
  }

  private changeQuery(link: HTMLAnchorElement): boolean {
    if (!this.context.sendNavigate(link.href)) return false;
    this.start();
    this.shown = addressOf(link);
    this.isBehind = false;
    return true;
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
    void saved.then(() => signal.aborted || this.context.loadPage(href));
  }

  /** The last link wins, so one that waits ends. */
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
}
