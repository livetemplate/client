import { closest, formElements } from "../dom/form-methods";
import { call, get, getAttribute as attr, hasAttribute as has, localNameOf } from "../utils/read-node";

export { attr, has };

export type Field = HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement;

export const isField = (el: Element): el is Field =>
  el instanceof HTMLInputElement || el instanceof HTMLSelectElement || el instanceof HTMLTextAreaElement;

/** A checkbox or a radio button. The browser sends its change in the same task as the click. */
export const isBox = (el: Element): el is HTMLInputElement =>
  el instanceof HTMLInputElement && (el.type === "checkbox" || el.type === "radio");

/** The user chooses, and does not type. */
export const isChoice = (el: Element): boolean => el instanceof HTMLSelectElement || isBox(el);

/** For example <sl-input>. Its value can come later, when its script runs. */
export const isCustom = (el: Element): boolean => !(el instanceof HTMLFormElement) && localNameOf(el).includes("-");

/** The form that this button sends, or null. */
export function sentForm(el: Element): HTMLFormElement | null {
  const sends =
    (el instanceof HTMLButtonElement && el.type === "submit") ||
    (el instanceof HTMLInputElement && (el.type === "submit" || el.type === "image"));
  return sends ? el.form : null;
}

/** The buttons that send the form, in the sequence of the page. The browser clicks the first one for Enter in a field. */
export function submitButtons(form: HTMLFormElement): Element[] {
  const isOfForm = (el: Element): boolean => sentForm(el) === form;
  const buttons = Array.from(formElements(form)).filter(isOfForm);
  // `elements` has no picture buttons. One can be outside the form, with the attribute `form`.
  const all = call(call(form, "getRootNode") as ParentNode & Node, "querySelectorAll", "input[type=image]") as NodeListOf<Element>;
  const pictures = Array.from(all).filter(isOfForm);
  if (pictures.length === 0) return buttons;
  return buttons.concat(pictures).sort((a, b) => (call(a, "compareDocumentPosition", b) & Node.DOCUMENT_POSITION_FOLLOWING ? -1 : 1));
}

/** The name of the action that a submit has, or null if the app gave it none. */
export const submitName = (form: HTMLFormElement, submitter: Element | null): string | null =>
  attr(form, "lvt-on:submit") ||
  (submitter instanceof HTMLButtonElement && submitter.name) ||
  attr(form, "name") ||
  null;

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
function opensPage(form: HTMLFormElement, submitter: Element | null): boolean {
  const target = goesTo(form, submitter);
  if (target === "server" || target === "nowhere") return target === "server";
  return !submitName(form, submitter) && (target === "page" || methodOf(form, submitter) === "get");
}

/** Does each submit of this form open a different page, so that its fields never go to the app? A form with GET to this page can still search while the user types. */
function leavesPage(form: HTMLFormElement): boolean {
  const leaves = (submitter: Element | null) => goesTo(form, submitter) !== "here" && opensPage(form, submitter);
  // Each typed character asks this, so the quick answer comes first.
  if (!leaves(null) && !document.querySelector("[formaction]")) return false;
  const submitters = submitButtons(form);
  return (submitters.length ? submitters : [null]).every(leaves);
}

/** Does the client never send the fields of this form? */
export const isOfBrowser = (form: HTMLFormElement): boolean => has(form, "lvt-form:no-intercept") || leavesPage(form);

/** Does the form have a field whose value must stay in the browser? */
export const isPrivate = (form: HTMLFormElement): boolean =>
  Array.from(formElements(form)).some((el) => has(el, "data-lvt-redact"));

/** Does the browser send this form itself? One with a private value stays with the client. */
export function isForBrowser(form: HTMLFormElement, submitter: Element | null, isReady = true): boolean {
  const method = methodOf(form, submitter);
  const isLeftAlone = has(form, "lvt-form:no-intercept");
  if (!isLeftAlone && !opensPage(form, submitter)) {
    return !isReady && (method === "dialog" || !isPrivate(form));
  }
  if (!isPrivate(form)) return true;
  // The app asked for it, and the value does not go into the address.
  if (isLeftAlone && (method === "post" || method === "dialog")) return true;
  warnPrivate(form);
  return false;
}

export const warnPrivate = (form: Element): void =>
  console.warn("LiveTemplate: the browser does not send this form, because data-lvt-redact keeps a value of it in the browser.", form);

/** A custom element can have no `form`, or only the id of one. Then it is the form around it. */
export function formOf(field: Element): HTMLFormElement | null {
  const form: unknown = get(field as HTMLInputElement, "form");
  if (form === null || form instanceof HTMLFormElement) return form;
  const named = typeof form === "string" && form ? document.getElementById(form) : null;
  return named instanceof HTMLFormElement ? named : closest(field, "form") as HTMLFormElement | null;
}

export const isSubmit = ({ event, element }: { event: string; element: Element }): boolean =>
  event === "submit" && element instanceof HTMLFormElement;

/** A pause in ms, or undefined. */
export function msOf(el: Element, name: string): number | undefined {
  const ms = parseInt(attr(el, name) ?? "", 10);
  return ms >= 0 ? ms : undefined;
}
