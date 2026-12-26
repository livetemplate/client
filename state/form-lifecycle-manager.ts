import type { ResponseMetadata } from "../types";
import { holdAttr, releaseAttr } from "../dom/client-owned-state";
import { closest, formElements, resetControl, resetForm } from "../dom/form-methods";

/** A form or a button that is locked until the reply to its action arrives. */
interface Submission {
  form: HTMLFormElement | null;
  // The form's controls at the submit. A render can move a control into a form
  // element the morph rebuilt, so a success resets each one where it is.
  controls: Element[];
  fieldset: HTMLFieldSetElement | null;
  button: HTMLButtonElement | null;
  originalButtonText: string | null;
  /** It waits for the answer to its own HTTP request, and takes no other reply. */
  overHTTP?: boolean;
  /** The name of its action, until the client sends its message. */
  action?: string;
}

/**
 * Tracks form submission lifecycle for LiveTemplate actions.
 */
export class FormLifecycleManager {
  /** In the sequence of the submits. */
  private readonly submissions = new Map<number, Submission>();
  private last = 0;

  constructor() {}

  /**
   * The socket dropped, so the responses these submissions wait for will not arrive: unlock.
   * Without this the holds below would outlive the reconnect and the form would stay locked
   * until a reload. `lvt:disconnected` does not bubble, so it is caught in the capture phase
   * and matched to the wrapper that contains the form (a page can hold several).
   */
  private readonly onDisconnected = (event: Event): void => {
    const wrapper = event.target;
    if (wrapper instanceof Node) this.connectionLost((form) => wrapper.contains(form));
  };

  /** Unlocks the forms, but not one that waits for the answer to an HTTP request. */
  connectionLost(isIn: (form: HTMLFormElement | null) => boolean = () => true): void {
    this.releaseEach((s) => !s.overHTTP && isIn(s.form));
  }

  /** Opens the form of a lost action. It keeps its text. */
  release(submission: number | undefined): void {
    this.releaseEach((_, n) => n === submission);
  }

  /** The message of this submission goes to `send`, which a page can replace. */
  hasAction(submission: number, action: string | undefined): void {
    const s = this.submissions.get(submission);
    if (s) s.action = action;
  }

  /** The client sends the message, so from now on only its reply opens the form. */
  isSent(submission: number): void {
    this.hasAction(submission, undefined);
  }

  /** The submission whose message the client did not send yet, if its action has this name, or 0. */
  named(action: string | undefined): number {
    return action === undefined ? 0 : this.find((s) => s.action === action);
  }

  /** Opens the forms whose message the page kept. They keep their text. */
  releaseUnsent(): void {
    this.releaseEach((s) => s.action !== undefined);
  }

  /** The form of this submission, if it still waits. */
  form(submission: number): HTMLFormElement | undefined {
    return this.submissions.get(submission)?.form ?? undefined;
  }

  /** From now on only the answer to this submission's own HTTP request opens the form. */
  waitForRequest(submission: number): void {
    const s = this.submissions.get(submission);
    if (s) s.overHTTP = true;
  }

  /**
   * The submission that opens with a reply if nobody knows the action of the reply, or 0.
   * It is the oldest one, because the replies of a socket come in the sequence of sending.
   */
  get waiting(): number {
    return this.find((s) => !s.overHTTP);
  }

  /** Returns the number of this submission. */
  setActiveSubmission(
    form: HTMLFormElement | null,
    button: HTMLButtonElement | null,
    originalButtonText: string | null
  ): number {
    for (const [n, earlier] of this.submissions) {
      if (!(form && form === earlier.form) && !(button && button === earlier.button)) continue;
      // The same lvt-form:disable-with button submitted again while its earlier submission is
      // still tracked. The caller has already locked and relabelled it, so the restore below
      // must leave it alone, and the text to restore later is the earlier original — what the
      // caller read off the button this time is the disable-with label.
      if (button === earlier.button && originalButtonText !== null && earlier.originalButtonText !== null) {
        originalButtonText = earlier.originalButtonText;
        earlier.button = null;
      }
      // The later submission takes the place of the earlier one. Unlock that one first: its
      // holds would otherwise never be released, and a hold outlives every later render.
      this.release(n);
    }

    const fieldset = form?.querySelector("fieldset") ?? null;
    this.submissions.set(++this.last, {
      form,
      controls: form ? Array.from(formElements(form)) : [],
      fieldset,
      button,
      originalButtonText,
    });

    // Auto aria-busy + fieldset disabled for loading states, held across renders.
    if (form) {
      holdAttr(form, "aria-busy", "true");
      if (fieldset) holdAttr(fieldset, "disabled", "");
      form.ownerDocument.addEventListener("lvt:disconnected", this.onDisconnected, true);
    }
    return this.last;
  }

  /** Opens the form of the submission, if no later one took its place. */
  handleResponse(meta: ResponseMetadata, submission = this.waiting): void {
    const s = this.submissions.get(submission);
    if (!s) return;
    s.form?.dispatchEvent(new CustomEvent("lvt:done", { detail: meta }));

    // Unlock whatever happens: a throw here must not leave the form locked,
    // because a held lock outlives every later render.
    try {
      if (s.form && meta.success) this.handleSuccess(s.form, s.controls, meta);
      else s.form?.dispatchEvent(new CustomEvent("lvt:error", { detail: meta }));
    } finally {
      this.release(submission);
    }
  }

  reset(): void {
    this.releaseEach(() => true);
  }

  private handleSuccess(form: HTMLFormElement, controls: Element[], meta: ResponseMetadata): void {
    form.dispatchEvent(new CustomEvent("lvt:success", { detail: meta }));

    // Close parent <dialog> using native API instead of ModalManager
    const dialogParent = closest(form, "dialog") as HTMLDialogElement | null;
    if (dialogParent && dialogParent.open) {
      dialogParent.close();
    }

    if (!form.hasAttribute("lvt-form:preserve")) {
      resetForm(form);
      // A control the render moved into a rebuilt form is no longer this
      // form's, so form.reset() above missed it. A removed one is gone, and
      // a control the server sent anew has its rendered value already.
      for (const control of controls) {
        if (control.isConnected && (control as HTMLInputElement).form !== form) {
          resetControl(control);
        }
      }
    }
  }

  private find(fits: (s: Submission) => boolean): number {
    for (const [n, s] of this.submissions) if (fits(s)) return n;
    return 0;
  }

  private releaseEach(fits: (s: Submission, n: number) => boolean): void {
    for (const [n, s] of this.submissions) {
      if (!fits(s, n)) continue;
      this.submissions.delete(n);
      this.unlock(s);
    }
  }

  private unlock({ form, fieldset: locked, button, originalButtonText }: Submission): void {
    // `aria-busy` on a submitting form belongs to the framework: always removed at the end.
    // `disabled` goes back to what the server last rendered; an element with no hold (a
    // fieldset the server swapped in mid-submit, say) is enabled directly.
    if (form) {
      if (this.submissions.size === 0) {
        form.ownerDocument.removeEventListener("lvt:disconnected", this.onDisconnected, true);
      }
      releaseAttr(form, "aria-busy");
      form.removeAttribute("aria-busy");
      // The locked fieldset is not always in this form any more: a render that rebuilds
      // the form moves a keyed fieldset into the new one.
      for (const fieldset of new Set([locked, form.querySelector("fieldset")])) {
        if (fieldset && !releaseAttr(fieldset, "disabled")) {
          fieldset.disabled = false;
        }
      }
    }

    if (button && originalButtonText !== null) {
      if (!releaseAttr(button, "disabled")) {
        button.disabled = false;
      }
      button.textContent = originalButtonText;
    }
  }
}
