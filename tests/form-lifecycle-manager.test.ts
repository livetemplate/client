import { FormLifecycleManager } from "../state/form-lifecycle-manager";
import type { ResponseMetadata } from "../types";

describe("FormLifecycleManager", () => {
  beforeEach(() => {
    document.body.innerHTML = "";
  });

  afterEach(() => {
    document.body.innerHTML = "";
  });

  const createForm = () => {
    const dialog = document.createElement("dialog");
    dialog.id = "dialog-1";
    // JSDOM doesn't implement dialog.showModal() — polyfill
    if (!dialog.showModal) {
      dialog.showModal = function () { this.setAttribute("open", ""); };
    }
    if (!dialog.close) {
      dialog.close = function () { this.removeAttribute("open"); };
    }

    const form = document.createElement("form");
    dialog.appendChild(form);

    const button = document.createElement("button");
    button.textContent = "Submit";
    form.appendChild(button);

    document.body.appendChild(dialog);
    dialog.showModal();

    return { form, button, dialog };
  };

  it("dispatches success events, resets the form, and closes the dialog on success", () => {
    const { form, button, dialog } = createForm();
    const manager = new FormLifecycleManager();

    const doneListener = jest.fn();
    const successListener = jest.fn();
    form.addEventListener("lvt:done", doneListener);
    form.addEventListener("lvt:success", successListener);

    manager.setActiveSubmission(form, button, "Submit");

    const metadata: ResponseMetadata = { success: true, errors: {} };
    manager.handleResponse(metadata);

    expect(doneListener).toHaveBeenCalledWith(expect.any(CustomEvent));
    expect(successListener).toHaveBeenCalledWith(expect.any(CustomEvent));
    expect(dialog.open).toBe(false);
    expect(form.elements.length).toBeGreaterThan(0);
    expect(button.disabled).toBe(false);
    expect(button.textContent).toBe("Submit");
  });

  it("respects lvt-form:preserve and keeps the fields intact", () => {
    const { form, button } = createForm();
    form.setAttribute("lvt-form:preserve", "");

    const input = document.createElement("input");
    input.value = "Keep me";
    form.appendChild(input);

    const manager = new FormLifecycleManager();
    manager.setActiveSubmission(form, button, "Submit");

    const metadata: ResponseMetadata = { success: true, errors: {} };
    manager.handleResponse(metadata);

    expect(input.value).toBe("Keep me");
  });

  it("dispatches error events and keeps the form when the response fails", () => {
    const { form, button, dialog } = createForm();
    const manager = new FormLifecycleManager();

    const doneListener = jest.fn();
    const errorListener = jest.fn();
    form.addEventListener("lvt:done", doneListener);
    form.addEventListener("lvt:error", errorListener);

    manager.setActiveSubmission(form, button, "Submit");

    const metadata: ResponseMetadata = {
      success: false,
      errors: { title: "Required" },
    };
    manager.handleResponse(metadata);

    expect(doneListener).toHaveBeenCalledWith(expect.any(CustomEvent));
    expect(errorListener).toHaveBeenCalledWith(expect.any(CustomEvent));
    expect(dialog.open).toBe(true);
    expect(button.disabled).toBe(false);
    expect(button.textContent).toBe("Submit");
  });

  it("reset simply clears active submission state", () => {
    const { form, button, dialog } = createForm();
    const manager = new FormLifecycleManager();

    manager.setActiveSubmission(form, button, "Submit");
    manager.reset();

    const metadata: ResponseMetadata = { success: true, errors: {} };
    manager.handleResponse(metadata);

    // Dialog should still be open since reset was called before handleResponse
    expect(dialog.open).toBe(true);
  });
});

describe("FormLifecycleManager with controls named like form methods", () => {
  beforeEach(() => {
    document.body.innerHTML = "";
  });

  // A control named "reset" shadows form.reset in the DOM (form.reset is the
  // button). Calling it threw before the unlock, so the form stayed locked.
  it("unlocks a form that has a button named reset", () => {
    document.body.innerHTML =
      `<form><fieldset><button name="decrement">-1</button>` +
      `<button name="reset">Reset</button></fieldset></form>`;
    const form = document.querySelector("form") as HTMLFormElement;
    const fieldset = form.querySelector("fieldset") as HTMLFieldSetElement;
    // Browsers expose a named control as a form property; jsdom does not.
    Object.defineProperty(form, "reset", { value: form.querySelector('[name="reset"]') });
    const manager = new FormLifecycleManager();

    manager.setActiveSubmission(form, form.querySelector("button"), null);
    expect(form.getAttribute("aria-busy")).toBe("true");

    expect(() =>
      manager.handleResponse({ success: true, errors: {} } as ResponseMetadata)
    ).not.toThrow();
    expect(form.hasAttribute("aria-busy")).toBe(false);
    expect(fieldset.disabled).toBe(false);
  });

  it("still resets the fields of a form that has a control named reset", () => {
    document.body.innerHTML =
      `<form><input name="title"><button name="reset">Reset</button></form>`;
    const form = document.querySelector("form") as HTMLFormElement;
    const input = form.querySelector("input") as HTMLInputElement;
    Object.defineProperty(form, "reset", { value: form.querySelector('[name="reset"]') });
    input.value = "typed";
    const manager = new FormLifecycleManager();

    manager.setActiveSubmission(form, null, null);
    manager.handleResponse({ success: true, errors: {} } as ResponseMetadata);
    expect(input.value).toBe("");
  });

  it("unlocks the form even when resetting it throws", () => {
    document.body.innerHTML = `<form><fieldset><button>Go</button></fieldset></form>`;
    const form = document.querySelector("form") as HTMLFormElement;
    const manager = new FormLifecycleManager();
    manager.setActiveSubmission(form, null, null);
    // Make the reset step fail, standing in for any error in handleSuccess.
    const realReset = HTMLFormElement.prototype.reset;
    HTMLFormElement.prototype.reset = function () { throw new Error("boom"); };
    try {
      try {
        manager.handleResponse({ success: true, errors: {} } as ResponseMetadata);
      } catch {
        // the error may surface; the lock must still be gone
      }
    } finally {
      HTMLFormElement.prototype.reset = realReset;
    }
    expect(form.hasAttribute("aria-busy")).toBe(false);
  });
});
