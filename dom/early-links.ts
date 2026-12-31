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

/** What TypeScript does not know of the event `navigate` of the browser. */
interface NavigateEvent extends Event {
  readonly navigationType: string;
  readonly userInitiated: boolean;
  readonly formData: FormData | null;
  readonly downloadRequest?: string | null;
  readonly destination: { readonly url: string; readonly sameDocument: boolean };
}

interface Press {
  readonly page: string;
  /** The last action before the press, or NaN if one ran at that time. */
  readonly after: number;
  /** The browser goes to the page. It stays here if the answer is a file. */
  opens: boolean;
}

const pageOf = (address: string): string => address.split("#")[0];

/**
 * The browser fetches the page of a link when the button goes down. It then keeps this page for
 * some minutes, and shows it for each way to this address: a form, a script, the keyboard, a new
 * tab. At that time the page can be old, or of a user who signed out.
 *
 * So a fetched page serves one press. It is only for the click that ends the press. At each other
 * end the rule goes away, and the browser drops its pages with it. A new rule comes after the next
 * frame. In the same task as the end of the old rule, the browser would keep the pages.
 */
export class EarlyLinks {
  private static hadRule = false; // in this document, also from a client that ended
  private rule: HTMLScriptElement | null = null;
  private listener: AbortController | null = null;
  private press: Press | null = null;
  private text = "";
  private isRefused = false;

  /** newest gives the number of the last action, or NaN while one waits for its answer. */
  constructor(private readonly newest: () => number) {}

  /** For the links in `root`, a selector. The client changes the page of the own path itself. */
  start(root: string): void {
    const navigation = (window as { navigation?: Pick<Window, "addEventListener"> }).navigation;
    // On plain http, the browser does not fetch a page before the click.
    if (this.listener || !navigation || !window.isSecureContext || !HTMLScriptElement.supports?.("speculationrules")) return;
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
    this.text = JSON.stringify({ tag: "lvt", prefetch: [{ where, eagerness: "conservative" }] });

    const options = { signal: this.listener.signal, capture: true };
    window.addEventListener("pointerdown", (e) => this.pressed(e), options);
    for (const type of ["pointerup", "pointercancel"]) window.addEventListener(type, () => this.released(), options);
    navigation.addEventListener("navigate", (e) => this.leaves(e as NavigateEvent), options);
    window.addEventListener("pagehide", () => this.end(), options); // the browser can keep this page for Back
    if (EarlyLinks.hadRule) this.addLater();
    else this.add();
  }

  stop(): void {
    this.listener?.abort();
    this.listener = null;
    this.end();
  }

  /** The browser drops the pages that it fetched. */
  end(): void {
    this.press = null;
    if (!this.rule) return;
    this.rule.remove();
    this.rule = null;
    this.addLater();
  }

  /** Opens a page that is not from before this moment. */
  open(address: string, how: "assign" | "replace"): void {
    this.end();
    setTimeout(() => window.location[how](address)); // in the same task, the browser still uses a fetched page
  }

  private addLater(): void {
    requestAnimationFrame(() => setTimeout(() => this.add()));
  }

  private add(): void {
    if (!this.listener || this.rule || this.isRefused) return;
    const rule = document.createElement("script");
    rule.type = "speculationrules";
    rule.nonce = document.querySelector<HTMLScriptElement>("script[nonce]")?.nonce;
    // Each rule that a policy refuses is one more report, so no other rule comes.
    rule.addEventListener("securitypolicyviolation", () => (this.isRefused = true));
    try {
      rule.textContent = this.text;
    } catch { // of require-trusted-types-for: the browser loads each page at the click
      this.isRefused = true;
      return;
    }
    insertBefore(document.head, rule, null);
    this.rule = rule;
    EarlyLinks.hadRule = true;
  }

  private pressed(e: Event): void {
    const link = elementPath(e).find((el) => matches(el, "a[href]")) as HTMLAnchorElement | undefined;
    if (!link) return;
    if (this.press) this.end(); // the page is from the press before
    else this.press = { page: pageOf(link.href), after: this.newest(), opens: false };
  }

  /** On a screen with touch, the click is a later event. */
  private released(): void {
    const { press } = this;
    if (press) setTimeout(() => press === this.press && !press.opens && this.end(), 100);
  }

  private leaves(e: NavigateEvent): void {
    const { press } = this;
    if (!press || e.destination.sameDocument) return;
    if (e.userInitiated && !e.formData && !press.opens && press.after === this.newest()) {
      press.opens = true;
      return;
    }
    this.end();
    if (pageOf(e.destination.url) !== press.page || !e.cancelable || e.formData || typeof e.downloadRequest === "string") return;
    if (e.navigationType !== "push" && e.navigationType !== "replace") return;
    e.preventDefault();
    this.open(e.destination.url, e.navigationType === "push" ? "assign" : "replace");
  }
}
