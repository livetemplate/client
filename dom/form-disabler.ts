import { holdAttr, releaseAttr } from "./client-owned-state";
import { closest, findAll, removeAttribute } from "../utils/read-node";

// `:scope` keeps the match to forms INSIDE the wrapper; a bare `form input` would also match
// when the wrapper itself sits inside a form.
const CONTROLS = ["input", "textarea", "select", "button"]
  .map((tag) => `:scope form ${tag}`)
  .join(", ");

/**
 * Enables and disables all form controls inside the LiveTemplate wrapper. The lock is a held
 * attribute (dom/client-owned-state.ts), so it survives a render.
 */
export class FormDisabler {
  private readonly locked = new Set<Element>();

  disable(wrapper: Element | null): void {
    this.eachControl(wrapper, (control) => {
      holdAttr(control, "disabled", "");
      this.locked.add(control);
    });
  }

  /**
   * Unlock the controls. A control this class locked goes back to what the server last rendered
   * for it; any other control is enabled. A form that waits for its answer keeps the locks that
   * are not from this class. The server can also write aria-busy, so that attribute alone does
   * not say who made a lock.
   */
  enable(wrapper: Element | null): void {
    this.eachControl(wrapper, (control) => {
      if (!this.locked.has(control) && closest(control, 'form[aria-busy="true"]')) return;
      if (!releaseAttr(control, "disabled")) {
        removeAttribute(control, "disabled");
      }
    });
    this.locked.clear();
  }

  private eachControl(wrapper: Element | null, fn: (control: Element) => void): void {
    if (wrapper) findAll(wrapper, CONTROLS).forEach(fn);
  }
}
