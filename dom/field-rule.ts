import type { FieldRule } from "../state/patch";
import type { KeptBecause } from "../state/update-record";
import { hasAttribute, nameOf, removeAttribute, setAttribute } from "../utils/read-node";
import { kindOf } from "./controls";
import { safeMatchesPopoverOpen } from "./hash-link";
import type { UserState } from "./user-state";

/** What an update does with a field, a <details>, a dialog and a popover. */
export class UserFields implements FieldRule {
  constructor(private readonly user: UserState) {}

  /**
   * Why an update leaves this element and all that is in it alone, if it does. An open
   * popover has its state only in the browser. A list of suggestions closes when its
   * <datalist> changes.
   */
  keeps(live: Element): KeptBecause | undefined {
    if (nameOf(live) === "DATALIST") {
      const active = document.activeElement;
      return active instanceof HTMLInputElement && active.list === live ? "datalist" : undefined;
    }
    return hasAttribute(live, "popover") && safeMatchesPopoverOpen(live as HTMLElement) ? "popover" : undefined;
  }

  update(live: Element, to: Element, write: () => void): boolean {
    if (live instanceof HTMLInputElement || kindOf(live)) return this.user.update(live, to, write);
    this.keepOpen(live, to);
    write();
    return true;
  }

  /** A new element is in the page. */
  added(el: Element): void {
    this.user.added(el);
  }

  /**
   * An open dialog stays open. A <details> with lvt-ignore-attrs belongs to the user in
   * BOTH directions: the server's `open` is only the state in which it comes. Without
   * lvt-ignore-attrs, the server wins.
   */
  private keepOpen(live: Element, to: Element): void {
    if (live instanceof HTMLDialogElement) {
      if (hasAttribute(live, "open")) setAttribute(to, "open", "");
    } else if (live instanceof HTMLDetailsElement && hasAttribute(live, "lvt-ignore-attrs")) {
      if (live.open) setAttribute(to, "open", "");
      else removeAttribute(to, "open");
    }
  }
}
