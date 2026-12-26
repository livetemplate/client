import { closest, formElements, matches } from "../dom/form-methods";
import { isRedacted } from "../dom/redact";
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
  // With `commandfor` or `popovertarget` too: a button with type="submit" sends its form, and does nothing else.
  const sends =
    (el instanceof HTMLButtonElement && el.type === "submit") ||
    (el instanceof HTMLInputElement && (el.type === "submit" || el.type === "image"));
  return sends ? el.form : null;
}

/** `form.elements` does not have these. */
const imagesOf = (form: HTMLFormElement): HTMLInputElement[] =>
  Array.from(document.querySelectorAll<HTMLInputElement>("input[type=image]")).filter((el) => el.form === form);

/** The first button in the page that sends the form. */
function firstSubmitter(form: HTMLFormElement): Submitter | null {
  const elements = formElements(form);
  let i = 0;
  while (i < elements.length && !sentForm(elements[i])) i++;
  const button = elements[i] as Submitter | undefined;
  const [image] = imagesOf(form);
  if (!button || !image) return button ?? image ?? null;
  return button.compareDocumentPosition(image) & Node.DOCUMENT_POSITION_PRECEDING ? image : button;
}

/** On these inputs, Enter does not send the form. */
const ENTER_SENDS_NOTHING = new Set(["submit", "button", "reset", "image", "file", "color", "hidden"]);
/** Without a button, the browser does not send a form with two of these. */
const TEXTS = new Set(["text", "search", "tel", "url", "email", "password", "number"]);
/** The HTML standard counts these too, but Chrome does not. */
const DATES = new Set(["date", "month", "week", "time", "datetime-local"]);

interface SentByEnter {
  form: HTMLFormElement;
  /** The browser clicks it for the Enter. */
  button: Submitter | null;
  /** Does each browser send it? */
  isSure: boolean;
}

/** The form that Enter in this field sends. */
export function sentByEnter(field: Element): SentByEnter | null {
  if (!(field instanceof HTMLInputElement) || !field.form || ENTER_SENDS_NOTHING.has(field.type)) return null;
  const { form } = field;
  const button = firstSubmitter(form);
  if (button) return matches(button, ":disabled") ? null : { form, button, isSure: true };
  const others = Array.from(formElements(form), (el) => (el === field ? "" : (el as HTMLInputElement).type));
  if (others.some((type) => TEXTS.has(type))) return null;
  return { form, button: null, isSure: TEXTS.has(field.type) && !others.some((type) => DATES.has(type)) };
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

/** Two addresses can show the same page: with a slash at the end, with index.html, or with a coded letter. */
function pageOf(path: string): string {
  const page = path.replace(/\/(index\.html)?$/, "");
  try {
    return decodeURI(page);
  } catch {
    return page;
  }
}

/** The page of the server. A script can change the address with pushState later. */
let firstPage: string | undefined;
export const startsAt = (path: string): void => void (firstPage = pageOf(path));

/** Where the browser sends the form: to this page, to a different one, or to a different server. */
function goesTo(form: HTMLFormElement, submitter: Element | null): "here" | "page" | "server" | "nowhere" {
  const action = setting(form, submitter, "action");
  // With <base>, the browser sends "#" to a different page. The author means this one.
  if (!action || action.startsWith("#")) return "here";
  let url: URL;
  try {
    url = new URL(action, document.baseURI);
  } catch {
    return "here"; // the browser does not send this form
  }
  if (url.protocol === "javascript:") return "nowhere"; // it says that the browser does nothing
  if (url.origin !== location.origin) return "server";
  const page = pageOf(url.pathname);
  return page === pageOf(location.pathname) || page === firstPage ? "here" : "page";
}

/**
 * Does the form belong to the browser, and not to an action? It goes to a different server, or
 * it names no action and opens a page.
 */
export function opensPage(form: HTMLFormElement, submitter: Element | null): boolean {
  const target = goesTo(form, submitter);
  if (target === "server" || target === "nowhere") return target === "server";
  return !submitName(form, submitter) && (target === "page" || methodOf(form, submitter) === "get");
}

/** Does the client never send the fields of this form? A search form with GET to this page still searches while the user types. */
export function isOfBrowser(form: HTMLFormElement): boolean {
  if (has(form, "lvt-form:no-intercept")) return true;
  const leaves = (submitter: Element | null) => opensPage(form, submitter) && goesTo(form, submitter) !== "here";
  // Each typed character asks this, so the quick answers come first. Mostly, the first button is enough.
  const first: Element | null = Element.prototype.querySelector.call(form, "button");
  if (first && sentForm(first) === form && !leaves(first)) return false;
  const elements = formElements(form);
  // Without such an attribute in the page, all buttons do what the form says. This is quicker than to look at many fields.
  if (elements.length > 500 && !leaves(null) && !document.querySelector("[formaction], [formmethod]")) return false;
  const submitters = [...Array.from(elements).filter(sentForm), ...imagesOf(form)];
  return (submitters.length ? submitters : [null]).every(leaves);
}

/** Does the form have a field whose value must stay in the browser? */
export const isPrivate = (form: HTMLFormElement): boolean =>
  Array.from(formElements(form)).some(isRedacted);

/** An element that listens to the window can also have the event `submit`. */
export const isSubmit = ({ event, element }: Pick<Act, "event" | "element">): boolean =>
  event === "submit" && element instanceof HTMLFormElement;

/** The key of the row that the element is in. */
export const keyAround = (el: Element): string | null => closest(el, "[data-key]")?.getAttribute("data-key") ?? null;
