import { findAll } from "../utils/read-node";

// These also work for a form with a control named "matches", for example.
export { closest, matches, parentElementOf, parentOf } from "../utils/read-node";

/** Like `el.querySelectorAll`, also for a form with a control named "querySelectorAll". */
export const queryAll = (el: Element, selector: string): Element[] => Array.from(findAll(el, selector));

/**
 * Resets a form's fields. A control named "reset" shadows `form.reset` in the
 * DOM (it becomes the control), so this calls the prototype's method.
 */
export function resetForm(form: HTMLFormElement): void {
  HTMLFormElement.prototype.reset.call(form);
}

/**
 * A form's controls, read through the prototype so a control named "elements"
 * cannot shadow it. The lookup runs on call, so this module loads without a DOM.
 */
export function formElements(form: HTMLFormElement): HTMLFormControlsCollection {
  const getter = Object.getOwnPropertyDescriptor(HTMLFormElement.prototype, "elements")!.get!;
  return getter.call(form) as HTMLFormControlsCollection;
}

/** The file inputs of a form, also one outside it with form="...". */
export function fileInputs(form: HTMLFormElement): HTMLInputElement[] {
  return Array.from(formElements(form)).filter(
    (el): el is HTMLInputElement => el instanceof HTMLInputElement && el.type === "file"
  );
}

/**
 * Set one control back to its default, as form.reset() does for every
 * control of its form: the value or checked state the server rendered.
 */
export function resetControl(el: Element): void {
  if (el instanceof HTMLInputElement) {
    if (el.type === "checkbox" || el.type === "radio") {
      el.checked = el.defaultChecked;
    } else {
      el.value = el.type === "file" ? "" : el.defaultValue;
    }
  } else if (el instanceof HTMLTextAreaElement) {
    el.value = el.defaultValue;
  } else if (el instanceof HTMLSelectElement) {
    for (const option of Array.from(el.options)) {
      option.selected = option.defaultSelected;
    }
  }
}
