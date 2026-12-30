import { holdAttr } from "../dom/client-owned-state";
import { giveFocus, isGivingFocus } from "../dom/focus";
import { formElements } from "../dom/form-methods";
import type { FormLifecycleManager } from "../state/form-lifecycle-manager";
import type { ResponseMetadata } from "../types";
import type { Act } from "./act";
import { attr, formOf, isSubmit, sentForm } from "./forms";
import { contains, findOne, hasAttribute, removeAttribute, setAttribute, textOf } from "../utils/read-node";

/** The answer to an act. A lost one has none. */
export type End = ResponseMetadata | "lost";

/** Locks a form, and opens it with the answer. */
export interface Forms extends Pick<FormLifecycleManager, "handleResponse" | "release"> {
  /** `act` is the number of the act, which the client knows from `send`. Returns the number for the answer. */
  setActiveSubmission(form: HTMLFormElement | null, button: HTMLButtonElement | null, text: string | null, act: number): number;
}

interface Lock {
  submission: number;
  form: HTMLFormElement | null;
  /** Only a button with `lvt-form:disable-with`. */
  button: HTMLButtonElement | null;
  /** What a button outside a form showed before, if it is more than a text, for example an icon. */
  content?: Node[];
  /** The client locked it, and not the server. */
  fieldset: Element | null;
  /** The values of the fields that went out. */
  sent: string;
  /** The user typed in the form after the submit. */
  isTyped?: boolean;
}

/** What the page shows while an act waits for its answer. */
export class Marks {
  private readonly locks = new Map<number, Lock>();
  /** The last button outside a form that lost the focus because the client locked it. */
  private focused: HTMLButtonElement | null = null;
  constructor(private readonly forms: Forms) {}

  /**
   * Is this submit or click a second one of an act that waits? The fields in the locked <fieldset>
   * are missing in it. If the user typed after the first one, or the form shows something new, it is a new act.
   */
  isSecond(form: HTMLFormElement | null, button: Element | null, fields: () => string): boolean {
    return Array.from(this.locks.values()).some(
      (lock) =>
        (lock.button !== null && lock.button === button) ||
        (form !== null && lock.form === form && !!lock.fieldset && !lock.isTyped && hasFields(form, lock.fieldset) && lock.sent === fields())
    );
  }

  typed(field: Element): void {
    this.locks.forEach((lock) => {
      if (lock.form && lock.form === formOf(field)) lock.isTyped = true;
    });
  }

  /** Reads the values of a form also from the <fieldset> that the client locked. */
  withFields<T>(form: Element, read: () => T): T {
    const fieldset = this.lockOf(form)?.fieldset;
    if (!(fieldset && hasAttribute(fieldset, "disabled"))) return read();
    removeAttribute(fieldset, "disabled");
    try {
      return read();
    } finally {
      setAttribute(fieldset, "disabled", "");
    }
  }

  has(id: number): boolean {
    return this.locks.has(id);
  }

  lock(id: number, act: Omit<Act, "id" | "data">, sent: string): void {
    const { element, submitter } = act;
    const form = isSubmit(act) ? (element as HTMLFormElement) : null;
    // A type="button" in a form keeps its text, as before.
    const isOwn = act.event === "click" && element instanceof HTMLButtonElement && (!element.form || sentForm(element));
    const clicked = form ? submitter : isOwn ? (element as HTMLButtonElement) : null;
    const label = clicked ? attr(clicked, "lvt-form:disable-with") : null;
    const button = clicked && label !== null ? clicked : null;
    if (!form && !button) return;
    const text = button && button.textContent;
    const content = button && !button.form && button.firstElementChild ? Array.from(button.childNodes) : undefined;
    const fieldset = form && findOne(form, "fieldset");
    const isOurs = !(fieldset && hasAttribute(fieldset, "disabled")) || this.lockOf(form)?.fieldset === fieldset;
    if (button) {
      if (!button.form && document.activeElement === button) this.focused = button;
      holdAttr(button, "disabled", "");
      button.textContent = label;
    }
    const submission = this.forms.setActiveSubmission(form, button, text, id);
    this.locks.set(id, { submission, form, button, content, fieldset: isOurs ? fieldset : null, sent });
  }

  end(id: number, result: End): void {
    const lock = this.locks.get(id);
    if (!lock) return;
    this.locks.delete(id);
    if (result === "lost") this.forms.release(lock.submission);
    else this.forms.handleResponse(result, lock.submission);
    showContent(lock);
    this.giveFocusBack(lock.button);
  }

  /** The user moved on, so the button does not get the focus back. */
  leave(): void {
    if (!isGivingFocus) this.focused = null;
  }

  private lockOf = (form: Element | null): Lock | undefined =>
    Array.from(this.locks.values()).reverse().find((lock) => lock.form && lock.form === form);

  /** A locked button loses the focus. Without this, a second Enter on a button such as "+1" does nothing. */
  private giveFocusBack(button: HTMLButtonElement | null): void {
    if (!button || button !== this.focused) return;
    this.focused = null;
    const now = document.activeElement;
    if (now && now !== document.body) return; // a click into an <iframe> tells this page nothing
    giveFocus(button, { preventScroll: true });
  }
}

/** The forms give only the text back, also when the connection ended before this. A script can hold a part of the button. */
function showContent({ button, content }: Lock): void {
  // The server can have written something else.
  const isText = !button?.firstElementChild && button?.textContent === content?.map((node) => textOf(node)).join("");
  if (content && isText) button!.replaceChildren(...content);
}

const hasFields = (form: HTMLFormElement, fieldset: Element): boolean =>
  Array.from(formElements(form)).some((el) => attr(el, "name") && !(el instanceof HTMLButtonElement) && contains(fieldset, el));
