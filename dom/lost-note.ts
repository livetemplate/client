import { call, dispatch, get, isInPage, namesOf, parentElementOf, removeAttribute } from "../utils/read-node";

/**
 * What the user must know. Only one note shows: the first of this list that is on.
 * "unknown" comes before "unsent": after a break, one action has no answer and those behind it did
 * not go out. "Try again" alone could then start a payment for the second time.
 */
const TEXTS = {
  moved: "This page is not available any more. Copy your text, and then open the new page.",
  waits: "A new page is ready. Send or copy your text, and then open it.",
  unknown: "No answer came. Look at the page before you try again.",
  unsent: "Not sent, because there is no connection. Try again.",
  old: "New data did not arrive. This page can show old data.",
};

export type LostState = keyof typeof TEXTS;

/** `lvt:lost` bubbles. It comes from the element that started the action, or from the document. */
export type LostEvent = CustomEvent<{ state: LostState; action?: string; href?: string }>;

const STATES = Object.keys(TEXTS) as LostState[];
const isClick = (state: LostState) => state === "unknown" || state === "unsent";

// A rule of the page always wins over :host, also one in a @layer or for *. So a reset of the page
// takes margin, border and padding away: the place and the line need none, and `build` brings the
// padding back. All lengths are in em, because a page can make rem very small.
const LOOK = `:host{position:fixed;inset:auto auto max(1em,env(safe-area-inset-bottom)) calc(50% - min(13em,50% - 1em));z-index:2147483647;box-sizing:border-box;width:min(26em,100% - 2em);max-height:calc(100% - 2em);overflow:auto;margin:0;border:0;padding:.75em 1em;border-radius:4px;background:Canvas;color:CanvasText;box-shadow:0 0 0 1px,0 2px 8px rgb(0 0 0/.3);line-height:1.4;text-align:start;white-space:normal;overflow-wrap:break-word;pointer-events:auto}
.row{display:flex;flex-wrap:wrap;gap:.75em;align-items:flex-start}
.text{flex:1 1 min-content;min-width:0}
a{display:block;margin-top:.5em;color:inherit}
button{flex:none;margin-inline-start:auto;min-width:2em;min-height:2em;font:inherit}
@media (forced-colors:active){:host{outline:1px solid}}
@media print{:host{display:none}}`;

/** A strict Content Security Policy permits a constructed sheet, but not a <style> element. */
function dress(root: ShadowRoot): void {
  try {
    const sheet = new CSSStyleSheet();
    sheet.replaceSync(LOOK);
    root.adoptedStyleSheets = [sheet];
  } catch {
    root.append(make("style", {}, LOOK)); // a browser from before 2023
  }
}

/** An element that `make` made. It is no form, so no field hides its properties. */
type Own = HTMLElement & { readonly isOwn: true };

function make(tag: string, attributes: Record<string, string>, ...children: (Node | string)[]): Own {
  const el = document.createElement(tag) as Own;
  for (const [name, value] of Object.entries(attributes)) el.setAttribute(name, value);
  el.append(...children);
  return el;
}

/** The element of the app for this state, or the one for both clicks. */
const ofApp = (state: LostState): HTMLElement | null =>
  document.querySelector<HTMLElement>(`[data-lvt-lost="${state}"]`) ??
  (isClick(state) ? document.querySelector<HTMLElement>(`[data-lvt-lost=""]`) : null);

/** Its content without what must be on the page one time, and without actions. */
function copyOf(el: HTMLElement): DocumentFragment {
  const range = document.createRange();
  range.selectNodeContents(el instanceof HTMLTemplateElement ? el.content : el);
  const copy = range.cloneContents();
  copy.querySelectorAll("*").forEach((el) => {
    if (el instanceof HTMLScriptElement) el.remove();
    for (const name of namesOf(el)) if (/^(id|name|autofocus|(data-)?lvt-.*)$/.test(name)) removeAttribute(el, name);
  });
  return copy;
}

const isEmpty = (copy: DocumentFragment) => !copy.firstElementChild && !copy.textContent!.trim();

/**
 * The small message for an action that is lost, for a new page and for old data. The app changes
 * the text and the look with an element `data-lvt-lost`, and an empty one turns the note off.
 */
export class LostNote {
  /** The states that are on, each with the address of the new page. */
  private readonly on = new Map<LostState, string | undefined>();
  private shown: LostState | undefined;
  private host: Own | undefined;
  /** Where the focus was before the user went into the note. */
  private back: EventTarget | null = null;
  private readonly observer = new MutationObserver((records) => {
    // If the page removed the note itself, it stays away. Else two scripts could fight without an end.
    if (!this.host?.parentNode) return;
    if (!this.host.isConnected || records.some((r) => r.type === "attributes")) this.place(this.host);
  });

  /** `from` is the element that started the action, `href` the address of the new page. */
  show(state: LostState, { from, action, href }: { from?: Element | null; action?: string; href?: string } = {}): void {
    if (!isClick(state) && this.on.has(state) && this.on.get(state) === href) return;
    this.on.set(state, href);
    const event: LostEvent = new CustomEvent("lvt:lost", { bubbles: true, detail: { state, action, href } });
    dispatch(from && isInPage(from) ? from : document, event);
    this.draw(state);
  }

  /** The states end, for example because a later action worked. */
  hide(...states: LostState[]): void {
    for (const state of states) this.on.delete(state);
    this.draw();
  }

  /** `news`: this state came again, so a screen reader speaks again. */
  private draw(news?: LostState): void {
    let app: HTMLElement | null = null;
    let copy: DocumentFragment | null = null;
    const state = STATES.find((s) => {
      if (!this.on.has(s)) return false;
      app = ofApp(s);
      copy = app && copyOf(app);
      return !copy || !isEmpty(copy);
    });
    const isNews = news && state && (news === state || (isClick(news) && isClick(state)));
    if (state === this.shown && !isNews) return;
    this.remove();
    this.shown = state;
    if (state) this.build(state, app, copy);
  }

  private build(state: LostState, app: HTMLElement | null, content: DocumentFragment | null): void {
    const isStatus = state === "old" || state === "waits";
    // The rules of a page for div do not know this tag.
    const host = (this.host = make(
      "lvt-note",
      { "data-lvt-note": state, role: isStatus ? "status" : "alert", popover: "manual" },
      content ?? TEXTS[state]
    ));
    const [className, lang, dir] = app ? [get(app, "className"), get(app, "lang"), get(app, "dir")] : ["", "en", "ltr"];
    Object.assign(host, { className, lang, dir });
    if (app) host.style.cssText = get(app, "style").cssText;

    const text = make("div", { class: "text" }, make("slot", {}));
    const row = make("div", { class: "row" }, text);
    const href = this.on.get(state);
    const link = host.querySelector<HTMLAnchorElement>("a:not([href])");
    if (href && link) link.href = href;
    else if (href) text.append(make("a", { href, part: "link" }, "Open the new page"));
    if (isClick(state) && !host.querySelector("button")) row.append(make("button", { type: "button", "aria-label": "Close", part: "close" }, "\u00d7"));
    const root = host.attachShadow({ mode: "open" });
    dress(root);
    root.append(row);

    // In a dialog, a click must not start an action of an element around it.
    host.addEventListener("click", (e) => {
      e.stopPropagation();
      const path = e.composedPath();
      if (path.slice(0, path.indexOf(host)).some((el) => el instanceof HTMLButtonElement)) this.hide(state, ...(isClick(state) ? (["unknown", "unsent"] as const) : []));
    });
    host.addEventListener("focusin", ({ relatedTarget }) => {
      if (!host.contains(relatedTarget as Node | null)) this.back = relatedTarget;
    });
    this.place(host);
    if (getComputedStyle(host).padding === "0px") row.style.padding = ".75em 1em";
    this.observer.observe(document, { subtree: true, childList: true, attributeFilter: ["open"] });
  }

  /**
   * Puts the note where a click finds it. With a modal dialog, this is only in the dialog that
   * opened last, and a screen reader finds nothing else too.
   */
  private place(host: Own): void {
    const homes: (Element | null)[] = [parentElementOf(host), document.body, ...Array.from(document.querySelectorAll("dialog[open]"))];
    for (const home of homes) {
      if (!home || !isInPage(home)) continue;
      if (host.parentNode !== home) {
        call(home, "append", host);
        host.showPopover?.();
      }
      const { left, top, width, height } = host.getBoundingClientRect();
      if (host.contains(document.elementFromPoint?.(left + width / 2, top + height / 2))) return;
    }
  }

  private remove(): void {
    const { host, back } = this;
    const hadFocus = host?.contains(document.activeElement);
    this.observer.disconnect();
    host?.remove();
    this.host = undefined;
    this.back = null;
    if (hadFocus && back instanceof HTMLElement && isInPage(back)) call(back, "focus", { preventScroll: true });
  }
}
