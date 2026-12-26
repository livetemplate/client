import { holdAttr } from "../dom/client-owned-state";
import { FormLifecycleManager } from "../state/form-lifecycle-manager";
import type { ResponseMetadata } from "../types";
import { isSubmit } from "./forms";
import type { Held } from "./hold";

/** The answer to an act. A lost one has none. */
export type End = ResponseMetadata | "lost";

/** Locks a form, and opens it with the answer. */
export type Forms = Pick<FormLifecycleManager, "setActiveSubmission" | "handleResponse" | "release">;

interface Lock {
  submission: number;
  /** Only a button with `lvt-form:disable-with`. */
  button: HTMLButtonElement | null;
  /** While it is locked, its fields are missing in a second submit. */
  fieldset: Element | null;
}

const fieldsetOf = (form: Element): Element | null => Element.prototype.querySelector.call(form, "fieldset");

/** What the page shows while an act waits for its answer. */
export class Marks {
  /** The acts without an end. An act that locks nothing has null. */
  private readonly open = new Map<number, Lock | null>();

  constructor(private readonly forms: Forms = new FormLifecycleManager()) {}

  /** Does the page wait for the answer to an earlier act of this button, or are the fields of this form locked? */
  isLocked(form: HTMLFormElement | null, button: Element | null): boolean {
    const fieldset = form && fieldsetOf(form);
    return Array.from(this.open.values()).some(
      (lock) =>
        lock &&
        ((lock.button !== null && lock.button === button) ||
          (lock.fieldset !== null && lock.fieldset === fieldset && fieldset.hasAttribute("disabled")))
    );
  }

  starts(id: number): void {
    this.open.set(id, null);
  }

  isOpen(id: number): boolean {
    return this.open.has(id);
  }

  lock(id: number, act: Held["act"]): void {
    const { element, submitter } = act;
    const form = isSubmit(act) ? (element as HTMLFormElement) : null;
    const clicked = (submitter ?? element) as HTMLButtonElement;
    const label = clicked.getAttribute("lvt-form:disable-with");
    const button = label !== null && (submitter || element instanceof HTMLButtonElement) ? clicked : null;
    if (!form && !button) return;
    const text = button && button.textContent;
    if (button) {
      holdAttr(button, "disabled", "");
      button.textContent = label;
    }
    const submission = this.forms.setActiveSubmission(form, button, text);
    this.open.set(id, { submission, button, fieldset: form && fieldsetOf(form) });
  }

  end(id: number, result: End): void {
    const lock = this.open.get(id);
    this.open.delete(id);
    if (!lock) return;
    if (result === "lost") this.forms.release(lock.submission);
    else this.forms.handleResponse(result, lock.submission);
  }
}
