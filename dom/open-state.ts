import { call, getAttribute, hasAttribute, isInPage, localNameOf, matches, parentElementOf, removeAttribute, setAttribute } from "../utils/read-node";

/** An element that the user can open and close. The attribute `open` has its state, but not for a popover. */
type Opens = HTMLDetailsElement | HTMLDialogElement;

export const opens = (el: Element): el is Opens => el instanceof HTMLDetailsElement || el instanceof HTMLDialogElement;

/**
 * Whether a <details>, a dialog or a popover is open. If the server changes it, the server
 * wins. If not, the state of the user or of the page stays. It never goes to the server.
 */
export class OpenState {
  /** What the server said, for an element that the user or a script opened or closed after it. */
  private readonly server = new WeakMap<Element, boolean>();
  private readonly observer =
    typeof MutationObserver === "undefined" ? undefined : new MutationObserver((records) => this.note(records));

  private wrapper: Element | undefined;

  attach(wrapper: Element): void {
    this.wrapper = wrapper;
    this.end();
  }

  detach(): void {
    this.wrapper = undefined;
    this.observer?.disconnect();
  }

  /** Before the client changes the page. An observer makes each move of an element slower. */
  start(): void {
    this.note(this.observer?.takeRecords() ?? []);
    this.observer?.disconnect();
  }

  /** After it. */
  end(): void {
    if (this.wrapper) this.observer?.observe(this.wrapper, { subtree: true, attributeFilter: ["open"], attributeOldValue: true });
  }

  /** `isFirst`: a difference comes from the user, who was faster than the script of the page. */
  update(live: Element, to: Element, write: () => void, isFirst: boolean): void {
    if (!opens(live)) return write();
    const open = hasAttribute(live, "open");
    const wanted = hasAttribute(to, "open");
    if (isFirst && open !== wanted) this.server.set(live, wanted);
    // With lvt-ignore-attrs, the `open` of the server is only the state in which a <details> comes.
    const isOfUser = this.server.get(live) === wanted || (live instanceof HTMLDetailsElement && hasAttribute(live, "lvt-ignore-attrs"));
    if (isOfUser) copyOpen(live, to);
    else {
      this.server.delete(live);
      if (open && !wanted) close(live);
    }
    write();
  }

  /** Each open <details> around this element. Not if the element is in its <summary>, which stays in the page. */
  around(element: Element): HTMLDetailsElement[] {
    const found: HTMLDetailsElement[] = [];
    for (let el = parentElementOf(element), inside = element; el; inside = el, el = parentElementOf(el)) {
      if (el instanceof HTMLDetailsElement && localNameOf(inside) !== "summary" && hasAttribute(el, "open")) found.push(el);
    }
    return found;
  }

  /** Closes those that the user opened, and that are closed in the template. */
  close(menus: readonly Element[]): void {
    for (const el of menus) {
      if (this.server.get(el) !== false || hasAttribute(el, "lvt-ignore-attrs")) continue;
      this.server.delete(el);
      close(el as HTMLDetailsElement);
    }
  }

  /** Shows the state of the server again. False if the element is none that opens. */
  reset(el: Element): boolean {
    if (opens(el)) {
      const wanted = this.server.get(el) ?? hasAttribute(el, "open");
      this.server.delete(el);
      if (wanted) setAttribute(el, "open", "");
      else close(el);
      return true;
    }
    if (!hasAttribute(el, "popover")) return false;
    if (isOpenPopover(el)) call(el as HTMLElement, "hidePopover");
    return true;
  }

  private note(records: MutationRecord[]): void {
    for (const { target, oldValue } of records) {
      if (!this.server.has(target as Element)) this.server.set(target as Element, oldValue !== null);
    }
    for (const { target } of records) {
      const el = target as Element;
      if (this.server.get(el) === hasAttribute(el, "open")) this.server.delete(el);
    }
  }
}

function copyOpen(from: Element, to: Element): void {
  const open = getAttribute(from, "open");
  if (open === null) removeAttribute(to, "open");
  else setAttribute(to, "open", open);
}

/** A modal dialog without `open` would still block the page. */
function close(el: Opens): void {
  if (el instanceof HTMLDialogElement && el.open && isInPage(el)) HTMLDialogElement.prototype.close?.call(el);
  removeAttribute(el, "open");
}

export function isOpenPopover(el: Element): boolean {
  try {
    return matches(el, ":popover-open");
  } catch {
    return false; // a browser without popovers
  }
}
