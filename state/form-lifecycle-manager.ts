import type { ResponseMetadata } from "../types";
import { holdAttr, releaseAttr } from "../dom/client-owned-state";

/**
 * Tracks form submission lifecycle for LiveTemplate actions.
 */
export class FormLifecycleManager {
  private activeForm: HTMLFormElement | null = null;
  private activeButton: HTMLButtonElement | null = null;
  private originalButtonText: string | null = null;

  constructor() {}

  setActiveSubmission(
    form: HTMLFormElement | null,
    button: HTMLButtonElement | null,
    originalButtonText: string | null
  ): void {
    // Only one submission is tracked. Unlock the previous one first: its holds would
    // otherwise never be released, and a hold outlives every later render.
    this.restoreFormState();

    this.activeForm = form;
    this.activeButton = button;
    this.originalButtonText = originalButtonText;

    // Auto aria-busy + fieldset disabled for loading states, held across renders.
    if (form) {
      holdAttr(form, "aria-busy", "true");
      const fieldset = form.querySelector("fieldset");
      if (fieldset) {
        holdAttr(fieldset, "disabled", "");
      }
    }
  }

  handleResponse(meta: ResponseMetadata): void {
    if (this.activeForm) {
      this.activeForm.dispatchEvent(
        new CustomEvent("lvt:done", { detail: meta })
      );
    }

    if (meta.success) {
      this.handleSuccess(meta);
    } else {
      this.handleError(meta);
    }

    this.restoreFormState();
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
      this.activeForm.reset();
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
      releaseAttr(this.activeForm, "aria-busy");
      this.activeForm.removeAttribute("aria-busy");
      const fieldset = this.activeForm.querySelector("fieldset");
      if (fieldset && !releaseAttr(fieldset, "disabled")) {
        fieldset.disabled = false;
      }
    }

    if (this.activeButton && this.originalButtonText !== null) {
      if (!releaseAttr(this.activeButton, "disabled")) {
        this.activeButton.disabled = false;
      }
      this.activeButton.textContent = this.originalButtonText;
    }

    this.activeForm = null;
    this.activeButton = null;
    this.originalButtonText = null;
  }
}
