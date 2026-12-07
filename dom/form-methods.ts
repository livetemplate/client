/**
 * Resets a form's fields. A control named "reset" shadows `form.reset` in the
 * DOM (it becomes the control), so this calls the prototype's method.
 */
export function resetForm(form: HTMLFormElement): void {
  HTMLFormElement.prototype.reset.call(form);
}
