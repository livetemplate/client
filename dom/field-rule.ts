import type { FieldRule } from "../state/patch";
import { keepElement, type KeptBecause } from "../state/update-record";
import { hasAttribute, isEqual, nameOf, removeAttribute, setAttribute } from "../utils/read-node";
import { keepChoice } from "../utils/select-choice";
import { kindOf } from "./controls";
import { safeMatchesPopoverOpen } from "./hash-link";
import type { UserState } from "./user-state";

/**
 * The checked state that the server last rendered for each checkbox and radio. It
 * tells "the server changed its mind" from "the server rendered again what it had",
 * and the user's pick from the server's.
 */
const lastRenderedChecked = new WeakMap<Element, boolean>();

/** With no record yet, the attribute is still the server's first render. */
function renderedChecked(el: HTMLInputElement): boolean {
  return lastRenderedChecked.get(el) ?? el.hasAttribute("checked");
}

/**
 * Whether the user changed the control since the server last rendered it. A radio
 * group is one choice, so a radio counts as picked when the user chose any radio of
 * its group.
 */
function userPicked(el: HTMLInputElement): boolean {
  if (el.type !== "radio" || !el.name) return el.checked !== renderedChecked(el);
  const root = el.getRootNode() as ParentNode;
  return Array.from(root.querySelectorAll<HTMLInputElement>('input[type="radio"]:checked')).some(
    (radio) => radio.name === el.name && radio.form === el.form && !renderedChecked(radio)
  );
}

/** The list of a select with the focus can be open. */
const isOpenSelect = (el: Element) => el instanceof HTMLSelectElement && el === document.activeElement;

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

  /** Whether an update leaves this element alone now, also if it did not take its last one. */
  waits(live: Element): boolean {
    return isOpenSelect(live) || this.keeps(live) !== undefined;
  }

  update(live: Element, to: Element, write: () => void): boolean {
    if (kindOf(live)) return this.user.update(live, to, write);
    if (isOpenSelect(live)) {
      // Without a write, the element is behind if something differs.
      keepElement(live, "focus");
    } else if (live instanceof HTMLInputElement && to instanceof HTMLInputElement) {
      this.updateInput(live, to, write);
    } else if (live instanceof HTMLSelectElement && !isEqual(live, to)) {
      keepChoice(live, write);
    } else {
      this.keepOpen(live, to);
      write();
    }
    return true;
  }

  private updateInput(live: HTMLInputElement, to: HTMLInputElement, write: () => void): void {
    if (live.type === "checkbox" || live.type === "radio") this.updateTick(live, to);
    if (isEqual(live, to)) return write();
    const { value } = to;
    write();
    if (live.value !== value) live.value = value;
  }

  /**
   * The user's pick wins, because these controls lose the focus on a click, and the
   * server does not know the pick yet.
   *
   * Exception: a control with a lvt-on:click handler sends its own toggle to the
   * server, which answers with the state that counts.
   *
   * A control also takes the server's state when the server renders a DIFFERENT checked
   * value than last time: the server changed it on its own (another tab saved, a
   * keyboard shortcut). A control that the user has picked since the last render keeps
   * the pick, unless lvt-on:change, on it or on an ancestor such as its form, told the
   * server.
   *
   * Known limitation: one radio that takes the server's state can uncheck another one of
   * its group that came before it. To reset a radio group, the server must send the
   * state of ALL its radios.
   */
  private updateTick(live: HTMLInputElement, to: HTMLInputElement): void {
    const rendered = to.hasAttribute("checked");
    const serverChanged =
      rendered !== renderedChecked(live) &&
      (live.closest("[lvt-on\\:change]") !== null || !userPicked(live));
    lastRenderedChecked.set(live, rendered);
    const isBox = live.type === "checkbox";
    if (to.hasAttribute("lvt-on:click") || serverChanged) {
      live.checked = to.checked;
      if (isBox) live.indeterminate = to.indeterminate;
      return;
    }
    const picked = live.checked;
    to.checked = picked;
    // The checked attribute stays the server's: it is the default that form.reset()
    // goes back to. This write marks the live control dirty, so the attribute no
    // longer changes what the user picked, and a radio does not uncheck another one.
    live.checked = picked;
    if (isBox) to.indeterminate = live.indeterminate;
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
