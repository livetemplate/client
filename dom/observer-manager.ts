import type { Logger } from "../utils/logger";
import { call, findOne } from "../utils/read-node";

export interface ObserverContext {
  getWrapperElement(): Element | null;
  send(message: any): void;
}

/**
 * Manages LiveTemplate observers such as infinite scroll and DOM mutations.
 */
export class ObserverManager {
  private infiniteScrollObserver: IntersectionObserver | null = null;
  private mutationObserver: MutationObserver | null = null;
  private observedSentinel: Element | null = null;
  private updatedListener: ((e: Event) => void) | null = null;
  private updatedListenerWrapper: Element | null = null;

  // Throttles infinite-scroll dispatches: one in-flight load_more at a time.
  // Without this, rapid observer re-fires stack concurrent actions and the
  // server's per-response diffs compose into duplicate rows on the client.
  //
  // Cleared precisely when the server confirms the load_more response has
  // been applied (via the `lvt:updated` event with `action === "load_more"`),
  // NOT on every DOM mutation — an unrelated mutation (e.g. a flash message
  // toggling, a highlight flashing) between the dispatch and the response
  // would otherwise clear the flag early and allow a concurrent send.
  private loadMorePending = false;
  // Safety net: if the server never responds with an lvt:updated event
  // for load_more (network error, server-side exception, server just
  // dropped the message), the flag above would stay true forever and
  // infinite scroll would be silently deadlocked until page reload.
  // This timeout releases the throttle after 30s so the next sentinel
  // intersection can re-trigger the load.
  private loadMoreTimeoutId: number | null = null;
  private static readonly LOAD_MORE_TIMEOUT_MS = 30000;
  private static readonly FIRST_PAUSE_MS = 1000;
  /**
   * The last load_more failed, and the end of the list is still in view. The client tries
   * again after a pause, or as soon as the end of the list comes into view again.
   */
  private pauses = false;
  /** How often load_more failed since the end of the list came into view. */
  private failures = 0;
  /** What the browser reported last about the end of the list. */
  private inView = false;

  constructor(
    private readonly context: ObserverContext,
    private readonly logger: Logger
  ) {}

  setupInfiniteScrollObserver(): void {
    const wrapperElement = this.context.getWrapperElement();
    if (!wrapperElement) return;

    // Attach the lvt:updated listener once per wrapper. The event fires
    // after every tree update carrying the dispatched action's name in
    // its detail; we use action === "load_more" as the precise signal
    // that the throttle can be lifted.
    this.ensureUpdatedListener(wrapperElement);

    const sentinel = findOne(wrapperElement, "[lvt-scroll-sentinel]");
    if (!sentinel) {
      // Sentinel removed (HasMore flipped false): release the old observer
      // AND clear any in-flight load_more throttle. Without releaseLoadMore
      // here, a HasMore flip-flop (server removes sentinel, then restores
      // it moments later without dispatching an lvt:updated action=load_more
      // in between) would leave loadMorePending=true with a 30s safety
      // timer armed — silently dropping the next intersection until the
      // timer fires.
      if (this.infiniteScrollObserver) {
        this.infiniteScrollObserver.disconnect();
        this.infiniteScrollObserver = null;
        this.observedSentinel = null;
      }
      this.releaseLoadMore();
      this.endPause();
      return;
    }

    // Reuse the existing observer when the sentinel node is the same —
    // avoids allocating a fresh IntersectionObserver per DOM mutation.
    if (this.infiniteScrollObserver && this.observedSentinel === sentinel) {
      return;
    }

    if (this.infiniteScrollObserver) {
      this.infiniteScrollObserver.disconnect();
    }

    this.infiniteScrollObserver = new IntersectionObserver(
      (entries) => {
        if (!this.comesIntoView(entries)) return;
        if (this.loadMorePending) {
          this.logger.debug("Sentinel visible but load_more already pending, skipping");
          return;
        }
        this.loadMorePending = true;
        this.armLoadMoreTimeout();
        this.logger.debug("Sentinel visible, sending load_more action");
        this.context.send({ action: "load_more" });
      },
      {
        rootMargin: "200px",
      }
    );

    this.infiniteScrollObserver.observe(sentinel);
    this.observedSentinel = sentinel;
    this.logger.debug("Observer set up successfully");
  }

  /** The browser can report in one call that the end of the list left the view and came back. */
  private comesIntoView(entries: IntersectionObserverEntry[]): boolean {
    let comes = false;
    for (const { isIntersecting } of entries) {
      this.inView = isIntersecting;
      if (!isIntersecting) this.endPause();
      else if (!this.pauses) comes = true;
    }
    return comes;
  }

  private ensureUpdatedListener(wrapper: Element): void {
    if (this.updatedListener && this.updatedListenerWrapper === wrapper) return;
    // Detach any listener from the previous wrapper (e.g. after cross-
    // handler navigation swaps the wrapper element).
    if (this.updatedListener && this.updatedListenerWrapper) {
      call(this.updatedListenerWrapper, "removeEventListener", "lvt:updated", this.updatedListener);
    }
    this.updatedListener = (e: Event) => {
      const detail = (e as CustomEvent).detail;
      if (detail?.action !== "load_more") return;
      this.releaseLoadMore();
      if (detail.success === false) {
        if (this.inView) this.pause();
        return;
      }
      this.endPause();
      // Force a fresh IntersectionObserver so its immediate callback fires
      // with the post-mutation intersection state — lets the auto-advance
      // cascade continue if the sentinel is still visible after the new
      // rows are appended.
      this.observeAgain();
    };
    call(wrapper, "addEventListener", "lvt:updated", this.updatedListener);
    this.updatedListenerWrapper = wrapper;
  }

  private armLoadMoreTimeout(): void {
    this.clearLoadMoreTimeout();
    this.loadMoreTimeoutId = window.setTimeout(() => {
      this.logger.warn(
        `load_more response not received within ${ObserverManager.LOAD_MORE_TIMEOUT_MS}ms; releasing throttle`
      );
      this.loadMoreTimeoutId = null;
      this.loadMorePending = false;
      // Force the next intersection to re-trigger by rebuilding the
      // observer, since the sentinel may still be visible.
      this.observeAgain();
    }, ObserverManager.LOAD_MORE_TIMEOUT_MS);
  }

  /** The browser tells a new observer at once if the end of the list is in view. */
  private observeAgain(): void {
    this.observedSentinel = null;
    this.setupInfiniteScrollObserver();
  }

  private pause(): void {
    const time = ObserverManager.FIRST_PAUSE_MS * 2 ** this.failures++;
    this.pauses = true;
    this.loadMoreTimeoutId = window.setTimeout(() => {
      this.pauses = false;
      this.observeAgain();
    }, Math.min(time, ObserverManager.LOAD_MORE_TIMEOUT_MS));
  }

  private endPause(): void {
    if (this.pauses) this.clearLoadMoreTimeout();
    this.pauses = false;
    this.failures = 0;
  }

  private releaseLoadMore(): void {
    this.loadMorePending = false;
    this.clearLoadMoreTimeout();
  }

  private clearLoadMoreTimeout(): void {
    if (this.loadMoreTimeoutId !== null) {
      clearTimeout(this.loadMoreTimeoutId);
      this.loadMoreTimeoutId = null;
    }
  }

  setupInfiniteScrollMutationObserver(): void {
    const wrapperElement = this.context.getWrapperElement();
    if (!wrapperElement) return;

    if (this.mutationObserver) {
      this.mutationObserver.disconnect();
    }

    // The mutation observer catches structural changes that replace the
    // sentinel DOM node (e.g. an update recreating it on a page-level
    // restructure). setupInfiniteScrollObserver's identity check makes
    // the common case — same sentinel, new mutation — a cheap no-op.
    this.mutationObserver = new MutationObserver(() => {
      this.setupInfiniteScrollObserver();
    });

    this.mutationObserver.observe(wrapperElement, {
      childList: true,
      subtree: true,
    });

    this.logger.debug("MutationObserver set up successfully");
  }

  teardown(): void {
    if (this.infiniteScrollObserver) {
      this.infiniteScrollObserver.disconnect();
      this.infiniteScrollObserver = null;
    }
    if (this.mutationObserver) {
      this.mutationObserver.disconnect();
      this.mutationObserver = null;
    }
    if (this.updatedListener && this.updatedListenerWrapper) {
      call(this.updatedListenerWrapper, "removeEventListener", "lvt:updated", this.updatedListener);
    }
    this.updatedListener = null;
    this.updatedListenerWrapper = null;
    this.observedSentinel = null;
    this.releaseLoadMore();
    this.endPause();
    this.inView = false;
  }
}
