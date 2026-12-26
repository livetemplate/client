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
  form: HTMLFormElement | null;
  /** Only a button with `lvt-form:disable-with`. */
  button: HTMLButtonElement | null;
  /** While it is locked, the client drops a second submit. */
  fieldset: Element | null;
  /** The client locked it, and not the server. */
  isOurs: boolean;
  /** The user typed outside the <fieldset> after the submit, for example a second message. So the next submit is a new one. */
  isTyped: boolean;
}

const fieldsetOf = (form: Element): Element | null => Element.prototype.querySelector.call(form, "fieldset");

/** What the page shows while an act waits for its answer. */
export class Marks {
  /** The acts without an end. An act that locks nothing has null. */
  private readonly open = new Map<number, Lock | null>();
  /** The last button that had the focus when it was locked. */
  private focused: HTMLButtonElement | null = null;
  /** The button gets its focus back now. The user did not do it. */
  isFocusing = false;

  constructor(private readonly forms: Forms = new FormLifecycleManager()) {}

  /** Does the page wait for the answer to an earlier act of this button, or are the fields of this form locked? */
  isLocked(form: HTMLFormElement | null, button: Element | null): boolean {
    const fieldset = form && fieldsetOf(form);
    return this.locks.some(
      (lock) =>
        (lock.button !== null && lock.button === button) ||
        (lock.fieldset !== null && lock.fieldset === fieldset && fieldset.hasAttribute("disabled") && !lock.isTyped)
    );
  }

  /** The user typed or chose something in this field. */
  typed(field: Element): void {
    for (const lock of this.locks) {
      if (lock.form && lock.form === (field as HTMLInputElement).form) lock.isTyped = true;
    }
  }

  /** Reads the values of a form also from the <fieldset> that the client locked. Without this, they are missing. */
  withFields<T>(form: Element, read: () => T): T {
    const fieldset = this.locks.find((lock) => lock.form === form && lock.isOurs)?.fieldset;
    if (!fieldset?.hasAttribute("disabled")) return read();
    fieldset.removeAttribute("disabled");
    try {
      return read();
    } finally {
      fieldset.setAttribute("disabled", "");
    }
  }

  private get locks(): Lock[] {
    return Array.from(this.open.values()).filter((lock): lock is Lock => lock !== null);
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
    // A key or the focus locks nothing: a locked button gets no keyup.
    const isPressed = submitter || (act.event === "click" && element instanceof HTMLButtonElement);
    const button = label !== null && isPressed ? clicked : null;
    if (!form && !button) return;
    const text = button && button.textContent;
    const fieldset = form && fieldsetOf(form);
    const isOurs = !fieldset?.hasAttribute("disabled") || this.locks.some((lock) => lock.fieldset === fieldset && lock.isOurs);
    if (button) {
      if (document.activeElement === button) this.focused = button;
      holdAttr(button, "disabled", "");
      button.textContent = label;
    }
    const submission = this.forms.setActiveSubmission(form, button, text);
    this.open.set(id, { submission, form, button, fieldset, isOurs, isTyped: false });
  }

  end(id: number, result: End): void {
    const lock = this.open.get(id);
    this.open.delete(id);
    if (!lock) return;
    if (result === "lost") this.forms.release(lock.submission);
    else this.forms.handleResponse(result, lock.submission);
    this.giveFocusBack(lock.button);
  }

  /** A locked button loses the focus. Without this, the next Enter or Tab of the user starts at the top of the page. */
  private giveFocusBack(button: HTMLButtonElement | null): void {
    if (!button || button !== this.focused) return;
    this.focused = null;
    const now = document.activeElement;
    if (now && now !== document.body) return;
    this.isFocusing = true;
    button.focus({ preventScroll: true });
    this.isFocusing = false;
  }
}
