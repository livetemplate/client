import { closest, formElements, matches } from "../dom/form-methods";
import type { Act, Submitter } from "./act";

/** These two also work for a form with a control named "getAttribute" or "hasAttribute". */
export const attr = (el: Element, name: string): string | null => Element.prototype.getAttribute.call(el, name);
export const has = (el: Element, name: string): boolean => Element.prototype.hasAttribute.call(el, name);

export type Field = HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement;

export const isField = (el: Element): el is Field =>
  el instanceof HTMLInputElement || el instanceof HTMLSelectElement || el instanceof HTMLTextAreaElement;

/** A checkbox, a radio button or a select: the user chooses, and does not type. */
export const isChoice = (el: Element): el is HTMLInputElement | HTMLSelectElement =>
  el instanceof HTMLSelectElement || (el instanceof HTMLInputElement && (el.type === "checkbox" || el.type === "radio"));

/** The form that this button sends, or null. */
export function sentForm(el: Element): HTMLFormElement | null {
  const sends =
    (el instanceof HTMLButtonElement && el.type === "submit" && !el.hasAttribute("commandfor")) ||
    (el instanceof HTMLInputElement && (el.type === "submit" || el.type === "image"));
  return sends ? el.form : null;
}

const submittersOf = (form: HTMLFormElement): Submitter[] =>
  Array.from(formElements(form)).filter((el): el is Submitter => sentForm(el) !== null);

/** On these inputs, Enter does not send the form. */
const ENTER_SENDS_NOTHING = new Set(["submit", "button", "reset", "image", "file", "color", "hidden"]);

/** The form that Enter in this field sends, with the button that the browser clicks for it. */
export function sentByEnter(field: Element): { form: HTMLFormElement; button: Submitter | null } | null {
  if (!(field instanceof HTMLInputElement) || !field.form || ENTER_SENDS_NOTHING.has(field.type)) return null;
  const { form } = field;
  const [button] = submittersOf(form);
  if (button) return matches(button, ":disabled") ? null : { form, button };
  // Without a button, the browser sends only a form with one text field.
  const texts = Array.from(formElements(form)).filter(
    (el) => el instanceof HTMLInputElement && !ENTER_SENDS_NOTHING.has(el.type) && el.type !== "checkbox" && el.type !== "radio"
  );
  return texts.length > 1 ? null : { form, button: null };
}

/** The name of the action that a submit has, or null if the app gave it none. */
export function submitName(form: HTMLFormElement, submitter: Element | null): string | null {
  return (
    attr(form, "lvt-on:submit") ||
    (submitter instanceof HTMLButtonElement && submitter.name) ||
    attr(form, "name") ||
    null
  );
}

/** What the button says about the form comes first. The properties of a form have a value also without an attribute. */
const setting = (form: HTMLFormElement, submitter: Element | null, name: "action" | "method"): string | null =>
  (submitter && attr(submitter, `form${name}`)) ?? attr(form, name);

export const methodOf = (form: HTMLFormElement, submitter: Element | null): string | undefined =>
  setting(form, submitter, "method")?.toLowerCase();

/**
 * Does the form belong to the browser, and not to an action? It goes to a different server, or
 * it names no action and opens a page.
 */
export function opensPage(form: HTMLFormElement, submitter: Element | null): boolean {
  const action = setting(form, submitter, "action");
  let url = new URL(location.href);
  try {
    if (action) url = new URL(action, document.baseURI);
  } catch {
    // The browser does not send this form.
  }
  if (url.origin !== location.origin) return true;
  return !submitName(form, submitter) && (methodOf(form, submitter) === "get" || url.pathname !== location.pathname);
}

/** Does the client never send the fields of this form? */
export function isOfBrowser(form: HTMLFormElement): boolean {
  const submitters = submittersOf(form);
  return has(form, "lvt-form:no-intercept") || (submitters.length ? submitters : [null]).every((s) => opensPage(form, s));
}

/** Does the form have a field whose value must stay in the browser? */
export const isPrivate = (form: HTMLFormElement): boolean =>
  Array.from(formElements(form)).some((el) => has(el, "data-lvt-redact"));

/** An element that listens to the window can also have the event `submit`. */
export const isSubmit = ({ event, element }: Pick<Act, "event" | "element">): boolean =>
  event === "submit" && element instanceof HTMLFormElement;

/** The key of the row that the element is in. */
export const keyAround = (el: Element): string | null => closest(el, "[data-key]")?.getAttribute("data-key") ?? null;
