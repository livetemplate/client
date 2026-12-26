import type { FieldRule } from "../state/patch";
import type { KeptBecause } from "../state/update-record";
import { nameOf } from "../utils/read-node";
import type { UserState } from "./user-state";

/** What an update does with a field, a <details>, a dialog and a popover. */
export class UserFields implements FieldRule {
  constructor(private readonly user: UserState) {}

  /**
   * Why an update leaves this element and all that is in it alone, if it does. A list of
   * suggestions closes when its <datalist> changes.
   */
  keeps(live: Element): KeptBecause | undefined {
    const active = document.activeElement;
    return nameOf(live) === "DATALIST" && active instanceof HTMLInputElement && active.list === live ? "datalist" : undefined;
  }

  update(live: Element, to: Element, write: () => void): boolean {
    return this.user.update(live, to, write);
  }

  /** A new element is in the page. */
  added(el: Element): void {
    this.user.added(el);
  }
}
