import type { ResponseMetadata } from "../types";
import { holdAttr, releaseAttr } from "../dom/client-owned-state";
import type { ActionEvent } from "../dom/reactive-attributes";
import { closest, formElements, resetControl, resetForm } from "../dom/form-methods";
import { contains, dispatch, documentOf, findOne, get, hasAttribute, isInPage, removeAttribute } from "../utils/read-node";

/** A form or a button that is locked until the reply to its action arrives. */
interface Submission {
  form: HTMLFormElement | null;
  // The form's controls at the submit. A render can move a control into a form
  // element the morph rebuilt, so a success resets each one where it is.
  controls: Element[];
  fieldset: HTMLFieldSetElement | null;
  button: HTMLButtonElement | null;
  originalButtonText: string | null;
  /** What the button shows while it waits. */
  waitingText?: string | null;
  /** The number of its action is this one or a higher one. */
  first: number;
  /** It waits for the answer to its own HTTP request, and takes no other reply. */
  overHTTP?: boolean;
  /** The name of its action, until the client sends its message. */
  action?: string;
  /** Its form and its button are locked. */
  isLocked?: boolean;
}

/** What the user does in the forms. */
interface User {
  /** The number of the last action that started. */
  newest(): number;
  /** The user changed the control after action n started. */
  isNewer(control: Element, n: number): boolean;
  /** Shows the value of the server again. */
  reset(control: Element): void;
  /** The form is open again, so the field or the button that the user was at can have the focus. */
  unlocked(): void;
}

const NOBODY: User = { newest: () => 0, isNewer: () => false, reset: resetControl, unlocked: () => {} };

/**
 * Tracks form submission lifecycle for LiveTemplate actions.
 */
export class FormLifecycleManager {
  /** In the sequence of the submits. */
  private readonly submissions = new Map<number, Submission>();
  private last = 0;

  /** `released` hears of each submission that ends, for whatever reason. */
  constructor(private readonly user: User = NOBODY, private readonly released: (submission: number) => void = () => {}) {}

  /**
   * The socket dropped, so the responses these submissions wait for will not arrive: unlock.
   * Without this the holds below would outlive the reconnect and the form would stay locked
   * until a reload. `lvt:disconnected` does not bubble, so it is caught in the capture phase
   * and matched to the wrapper that contains the form (a page can hold several).
   */
  private readonly onDisconnected = (event: Event): void => {
    const wrapper = event.target;
    if (wrapper instanceof Node) this.connectionLost((form) => contains(wrapper, form));
  };

  /** Unlocks the forms, but not one that waits for the answer to an HTTP request. */
  connectionLost(isIn: (locked: Element | null) => boolean = () => true): void {
    this.releaseEach((s) => !s.overHTTP && isIn(s.form ?? s.button));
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

  /**
   * A submission starts, and its message goes out now. `lock` follows. So the number of its
   * first action is the next one.
   */
  open(form: HTMLFormElement | null): number {
    this.submissions.set(++this.last, {
      form,
      controls: [],
      fieldset: null,
      button: null,
      originalButtonText: null,
      first: this.user.newest() + 1,
    });
    return this.last;
  }

  /** Locks the form and the button of this submission, if it still waits. */
  lock(
    n: number,
    form: HTMLFormElement | null,
    button: HTMLButtonElement | null,
    originalButtonText: string | null
  ): number {
    const submission = this.submissions.get(n);
    if (!submission) return n;
    for (const [m, earlier] of this.submissions) {
      if (m >= n || (!(form && form === earlier.form) && !(button && button === earlier.button))) continue;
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
      this.release(m);
    }

    const fieldset = form && findOne<HTMLFieldSetElement>(form, "fieldset");
    Object.assign(submission, {
      form,
      controls: form ? Array.from(formElements(form)) : [],
      fieldset,
      button,
      originalButtonText,
      waitingText: button?.textContent,
      isLocked: true,
    });

    // Auto aria-busy + fieldset disabled for loading states, held across renders.
    if (form) {
      holdAttr(form, "aria-busy", "true");
      if (fieldset) holdAttr(fieldset, "disabled", "");
    }
    const inPage = form ?? button;
    if (inPage) documentOf(inPage).addEventListener("lvt:disconnected", this.onDisconnected, true);
    return n;
  }

  /** Opens and locks in one step. Returns the number of this submission. */
  setActiveSubmission(
    form: HTMLFormElement | null,
    button: HTMLButtonElement | null,
    originalButtonText: string | null
  ): number {
    return this.lock(this.open(form), form, button, originalButtonText);
  }

  /** Opens the form of the submission, if no later one took its place. */
  handleResponse(meta: ResponseMetadata, submission = this.waiting): void {
    const s = this.submissions.get(submission);
    if (!s) return;
    if (s.form) dispatch(s.form, this.event("lvt:done", meta, s));

    // Unlock whatever happens: a throw here must not leave the form locked,
    // because a held lock outlives every later render.
    try {
      if (s.form && meta.success) this.handleSuccess(s.form, s, meta);
      else if (s.form) dispatch(s.form, this.event("lvt:error", meta, s));
    } finally {
      this.release(submission);
    }
  }

  reset(): void {
    this.releaseEach(() => true);
    document.removeEventListener("lvt:disconnected", this.onDisconnected, true);
  }

  private event(name: string, detail: ResponseMetadata, { first }: Submission): ActionEvent {
    const resetForm = (form: HTMLFormElement) => this.resetFields(form, first);
    return Object.assign(new CustomEvent(name, { detail }), { resetForm });
  }

  private handleSuccess(form: HTMLFormElement, submission: Submission, meta: ResponseMetadata): void {
    const { controls, first } = submission;
    dispatch(form, this.event("lvt:success", meta, submission));

    // Close parent <dialog> using native API instead of ModalManager
    const dialogParent = closest(form, "dialog") as HTMLDialogElement | null;
    if (dialogParent && dialogParent.open) {
      dialogParent.close();
    }

    if (!hasAttribute(form, "lvt-form:preserve")) {
      this.resetFields(form, first);
      // A control the render moved into a rebuilt form is no longer this
      // form's, so form.reset() above missed it. A removed one is gone, and
      // a control the server sent anew has its rendered value already.
      for (const control of controls) {
        if (isInPage(control) && get(control as HTMLInputElement, "form") !== form && !this.user.isNewer(control, first)) {
          this.user.reset(control);
        }
      }
    }
  }

  /** What the user changed after the submit stays. */
  private resetFields(form: HTMLFormElement, first: number): void {
    const controls = Array.from(formElements(form));
    const isNewer = new Set(controls.filter((control) => this.user.isNewer(control, first)));
    if (!isNewer.size) return resetForm(form);
    if (!dispatch(form, new Event("reset", { bubbles: true, cancelable: true }))) return;
    for (const control of controls) if (!isNewer.has(control)) this.user.reset(control);
  }

  private find(fits: (s: Submission) => boolean): number {
    for (const [n, s] of this.submissions) if (fits(s)) return n;
    return 0;
  }

  private releaseEach(fits: (s: Submission, n: number) => boolean): void {
    for (const [n, s] of this.submissions) {
      if (!fits(s, n)) continue;
      this.submissions.delete(n);
      if (s.isLocked) this.unlock(s);
      this.released(n);
    }
  }

  private unlock({ form, fieldset: locked, button, originalButtonText, waitingText }: Submission): void {
    if (this.submissions.size === 0) {
      const inPage = form ?? button;
      if (inPage) documentOf(inPage).removeEventListener("lvt:disconnected", this.onDisconnected, true);
    }
    // `aria-busy` on a submitting form belongs to the framework: always removed at the end.
    // `disabled` goes back to what the server last rendered; an element with no hold (a
    // fieldset the server swapped in mid-submit, say) is enabled directly.
    if (form) {
      releaseAttr(form, "aria-busy");
      removeAttribute(form, "aria-busy");
      // The locked fieldset is not always in this form any more: a render that rebuilds
      // the form moves a keyed fieldset into the new one.
      for (const fieldset of new Set([locked, findOne<HTMLFieldSetElement>(form, "fieldset")])) {
        if (fieldset && !releaseAttr(fieldset, "disabled")) {
          fieldset.disabled = false;
        }
      }
    }

    if (button && originalButtonText !== null) {
      if (!releaseAttr(button, "disabled")) {
        button.disabled = false;
      }
      // An update can have written a newer text of the server.
      if (button.textContent === waitingText) button.textContent = originalButtonText;
    }
    this.user.unlocked();
  }
}
