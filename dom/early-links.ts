import { elementPath } from "./cancelled";
import { matches } from "./form-methods";
import { insertBefore } from "../utils/read-node";

/**
 * The browser runs the fetch of a link before the click. So these links are not for it: one that
 * asks a question first, one that perhaps changes data, and one that opens no page here.
 */
const NOT_EARLY = [
  "[data-confirm]", "[onclick]", "[rel~=nofollow]", "[download]", "[target]",
  "[lvt-nav\\:no-intercept]", "[lvt-nav\\:no-intercept] a",
  ...["logout", "signout", "log-out", "sign-out"].map((word) => `[href*="${word}" i]`),
].join();

/** These characters have a meaning in the address pattern of a rule. */
const exactly = (path: string): string => path.replace(/[\\:*+?{}()]/g, "\\$&");

/**
 * The browser fetches the page of a link when the button goes down. It keeps this page for some
 * minutes, for this document. So a page from before an action can be old, or of a user who signed
 * out, and `isOld` knows it. Without speculation rules, the browser loads the page at the click.
 */
export class EarlyLinks {
  private rule: HTMLScriptElement | null = null;
  private listener: AbortController | null = null;
  /** By address: the last action before the browser fetched the page. */
  private readonly fetched = new Map<string, number>();

  /** newest gives the number of the last action, or NaN while one waits for its answer. */
  constructor(private readonly newest: () => number) {}

  /** For the links in `root`, a selector. The client changes the page of the own path itself. */
  start(root: string): void {
    // On plain http, the browser does not fetch a page before the click.
    if (this.listener || !window.isSecureContext || !HTMLScriptElement.supports?.("speculationrules")) return;
    this.listener = new AbortController();
    const isHere = { href_matches: `${location.origin}${exactly(location.pathname)}\\?*` };
    const isHereAlone = { href_matches: location.origin + exactly(location.pathname) };
    const where = {
      and: [
        { href_matches: `${location.origin}/*` },
        { selector_matches: `${root} a:not(${root} [data-lvt-id] a)` },
        ...[isHere, isHereAlone, { selector_matches: NOT_EARLY }].map((not) => ({ not })),
      ],
    };
    // With the tag, a server knows this fetch from others: nothing more comes at the click.
    this.rule = document.createElement("script");
    this.rule.type = "speculationrules";
    this.rule.nonce = document.querySelector<HTMLScriptElement>("script[nonce]")?.nonce;
    this.rule.textContent = JSON.stringify({ tag: "lvt", prefetch: [{ where, eagerness: "conservative" }] });
    insertBefore(document.head, this.rule, null);
    window.addEventListener("pointerdown", (e) => {
      const link = elementPath(e).find((el) => matches(el, "a[href]")) as HTMLAnchorElement | undefined;
      // The browser does not fetch a page again, so the second press finds the old one.
      if (link) this.fetched.set(link.href, this.fetched.has(link.href) ? NaN : this.newest());
    }, { signal: this.listener.signal, capture: true });
  }

  /** Did an action start after the browser fetched this page, or did one run at that time? */
  isOld(address: string): boolean {
    return this.rule !== null && this.fetched.has(address) && this.fetched.get(address) !== this.newest();
  }

  /**
   * The browser drops its pages with the rule. It would use them also for an address that the
   * client opens. The rule does not come back, because a new one brings the old pages back.
   */
  stop(): void {
    this.listener?.abort();
    this.rule?.remove();
    this.rule = null;
  }
}
