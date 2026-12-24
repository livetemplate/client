import type { ResponseMetadata } from "../types";
import { holdAttr, releaseAttr } from "../dom/client-owned-state";
import { formElements, resetControl, resetForm } from "../dom/form-methods";

/**
 * Tracks form submission lifecycle for LiveTemplate actions.
 */
export class FormLifecycleManager {
  private activeForm: HTMLFormElement | null = null;
  // The submitted form's controls. A render can move a control into a form
  // element the morph rebuilt, so a success resets each one where it is.
  private activeControls: Element[] = [];
  private activeFieldset: HTMLFieldSetElement | null = null;
  private activeButton: HTMLButtonElement | null = null;
  private originalButtonText: string | null = null;
  private submission = 0;
  // The submission that waits for the answer to its own HTTP request.
  private request: number | undefined;

  constructor() {}

  /**
   * The socket dropped, so the response this submission waits for will not arrive: unlock.
   * Without this the holds below would outlive the reconnect and the form would stay locked
   * until a reload. `lvt:disconnected` does not bubble, so it is caught in the capture phase
   * and matched to the wrapper that contains the active form (a page can hold several).
   */
  private readonly onDisconnected = (event: Event): void => {
    const wrapper = event.target;
    if (this.activeForm && wrapper instanceof Node && wrapper.contains(this.activeForm)) {
      this.connectionLost();
    }
  };

  /** Unlocks the form, but not when it waits for the answer to an HTTP request. */
  connectionLost(): void {
    if (this.request === undefined) this.restoreFormState();
  }

  /** From now on only the answer to this submission's own HTTP request opens the form. */
  waitForRequest(submission: number): void {
    if (submission === this.submission) this.request = submission;
  }

  /** Returns the number of this submission. */
  setActiveSubmission(
    form: HTMLFormElement | null,
    button: HTMLButtonElement | null,
    originalButtonText: string | null
  ): number {
    // The same lvt-form:disable-with button submitted again while its earlier submission is
    // still tracked. The caller has already locked and relabelled it, so the restore below
    // must leave it alone, and the text to restore later is the earlier original — what the
    // caller read off the button this time is the disable-with label.
    if (
      button !== null &&
      button === this.activeButton &&
      originalButtonText !== null &&
      this.originalButtonText !== null
    ) {
      originalButtonText = this.originalButtonText;
      this.activeButton = null;
    }

    // Only one submission is tracked. Unlock the previous one first: its holds would
    // otherwise never be released, and a hold outlives every later render.
    this.restoreFormState();

    this.activeForm = form;
    this.activeControls = form ? Array.from(formElements(form)) : [];
    this.activeButton = button;
    this.originalButtonText = originalButtonText;

    // Auto aria-busy + fieldset disabled for loading states, held across renders.
    if (form) {
      holdAttr(form, "aria-busy", "true");
      this.activeFieldset = form.querySelector("fieldset");
      if (this.activeFieldset) {
        holdAttr(this.activeFieldset, "disabled", "");
      }
      form.ownerDocument.addEventListener("lvt:disconnected", this.onDisconnected, true);
    }
    return ++this.submission;
  }

  /** Opens the form of a submission whose request failed, if no later one took its place. */
  handleFailedRequest(submission: number, meta: ResponseMetadata): void {
    if (submission === this.submission) this.handleResponse(meta, submission);
  }

  /** submission is set for the answer to an HTTP request of a form. */
  handleResponse(meta: ResponseMetadata, submission?: number): void {
    if (this.request !== undefined && this.request !== submission) return;
    if (this.activeForm) {
      this.activeForm.dispatchEvent(
        new CustomEvent("lvt:done", { detail: meta })
      );
    }

    // Unlock whatever happens: a throw here must not leave the form locked,
    // because a held lock outlives every later render.
    try {
      if (meta.success) {
        this.handleSuccess(meta);
      } else {
        this.handleError(meta);
      }
    } finally {
      this.restoreFormState();
    }
  }

  reset(): void {
    this.restoreFormState();
  }

  private handleSuccess(meta: ResponseMetadata): void {
    if (!this.activeForm) {
      return;
    }

    this.activeForm.dispatchEvent(
      new CustomEvent("lvt:success", { detail: meta })
    );

    // Close parent <dialog> using native API instead of ModalManager
    const dialogParent = this.activeForm.closest("dialog");
    if (dialogParent && dialogParent.open) {
      dialogParent.close();
    }

    if (!this.activeForm.hasAttribute("lvt-form:preserve")) {
      resetForm(this.activeForm);
      // A control the render moved into a rebuilt form is no longer this
      // form's, so form.reset() above missed it. A removed one is gone, and
      // a control the server sent anew has its rendered value already.
      const form = this.activeForm;
      for (const control of this.activeControls) {
        if (control.isConnected && (control as HTMLInputElement).form !== form) {
          resetControl(control);
        }
      }
    }
  }

  private handleError(meta: ResponseMetadata): void {
    if (!this.activeForm) {
      return;
    }

    this.activeForm.dispatchEvent(
      new CustomEvent("lvt:error", { detail: meta })
    );
  }

  private restoreFormState(): void {
    // `aria-busy` on a submitting form belongs to the framework: always removed at the end.
    // `disabled` goes back to what the server last rendered; an element with no hold (a
    // fieldset the server swapped in mid-submit, say) is enabled directly.
    if (this.activeForm) {
      this.activeForm.ownerDocument.removeEventListener(
        "lvt:disconnected",
        this.onDisconnected,
        true
      );
      releaseAttr(this.activeForm, "aria-busy");
      this.activeForm.removeAttribute("aria-busy");
      // The locked fieldset is not always in this form any more: a render that rebuilds
      // the form moves a keyed fieldset into the new one.
      for (const fieldset of new Set([this.activeFieldset, this.activeForm.querySelector("fieldset")])) {
        if (fieldset && !releaseAttr(fieldset, "disabled")) {
          fieldset.disabled = false;
        }
      }
    }

    if (this.activeButton && this.originalButtonText !== null) {
      if (!releaseAttr(this.activeButton, "disabled")) {
        this.activeButton.disabled = false;
      }
      this.activeButton.textContent = this.originalButtonText;
    }

    this.request = undefined;
    this.activeForm = null;
    this.activeControls = [];
    this.activeFieldset = null;
    this.activeButton = null;
    this.originalButtonText = null;
  }
}
