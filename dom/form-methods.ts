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
