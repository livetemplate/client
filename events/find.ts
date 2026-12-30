import { buttonAction } from "../dom/cancelled";
import { formElements, matches, parentElementOf } from "../dom/form-methods";
import { contains as holds, elementsFrom, namesOf } from "../utils/read-node";
import { actionNamesMatch } from "../utils/action-name";
import { attr, isBox, isField, sentForm, submitName } from "./forms";
import { isClickOfEnter, type Gesture } from "./gesture";
import { isCombo, keyFits } from "./keys";

/** An element that names an action for the event. */
export interface Named {
  element: Element;
  action: string;
  /** A button outside a form, which has the action as its name. */
  isButton?: boolean;
  /** It only listens, so its action goes beside the one of the act: a key without `lvt-key`. */
  beside?: boolean;
  /** A later event of the same act can beat it: "submit" has the same action, and "nearer" is nearer. If none comes, it goes. */
  waits?: "submit" | "nearer";
}

/** The rule that ended the search, for the tool, and what it found. */
export interface Found {
  rule: string;
  named?: Named;
}

/**
 * Asks each element from the target up to the root, and the first one with an answer has it. An empty `lvt-on:` ends the search.
 * `asked` are the elements that a click on the label already asked.
 */
export function find(e: Event, path: readonly Element[], gesture: Gesture, asked: readonly Element[]): Found {
  if (e.type === "click") return findForClick(e, path, gesture, asked);
  if (e.type === "keydown" || e.type === "keyup") return findForKey(e as KeyboardEvent, path);
  for (const element of path) {
    if (e.type === "submit" && element instanceof HTMLFormElement) {
      return { rule: "e4", named: { element, action: submitAction(element, (e as SubmitEvent).submitter) } };
    }
    const action = attr(element, `lvt-on:${e.type}`);
    if (action !== null) return { rule: "e2", named: { element, action } };
  }
  return { rule: "e8" };
}

const submitAction = (form: HTMLFormElement, submitter: Element | null): string => submitName(form, submitter) ?? "submit";

function findForClick(e: Event, path: readonly Element[], gesture: Gesture, asked: readonly Element[]): Found {
  for (const [i, element] of path.entries()) {
    const form = sentForm(element);
    // Enter in a field clicks the first submit button. It is no click of the user.
    if (form && isClickOfEnter(element, gesture) && !isOnlyAction(element, form, gesture)) return { rule: "e1" };
    const own = asked.includes(element) ? null : attr(element, "lvt-on:click");
    if (own) {
      const waits = waitsForMore(element, path.slice(0, i));
      if (waits === "never") return { rule: "e7" };
      const isSame = form && actionNamesMatch(own, submitAction(form, element));
      return { rule: "e2", named: { element, action: own, waits: isSame ? "submit" : waits } };
    }
    const name = buttonAction(element, e);
    if (name) return { rule: "e3", named: { element, action: name, isButton: true } };
    if (form) return { rule: "e5" }; // the submit follows, and the row around the button gets nothing
    if (own !== null) break;
  }
  return { rule: "e8" };
}

/**
 * If no name and no other button says what the submit does, Enter runs the action of the button. An action for the `keyup`
 * of the Enter still wins.
 */
function isOnlyAction(button: Element, form: HTMLFormElement, { key }: Gesture): boolean {
  const action = attr(button, "lvt-on:click");
  return !!action && submitName(form, button) === null && !hasPlainSubmit(form) && !hasKeyup(key!.target, form, action);
}

/** Has the form a button that only submits it? It can be outside the form, with the attribute `form`. */
const hasPlainSubmit = (form: HTMLFormElement): boolean =>
  Array.from(formElements(form)).some((el) => sentForm(el) === form && !matches(el, ":disabled") && !attr(el, "lvt-on:click"));

/** Can the browser make a nearer action from this click? `below` are the elements from the target up to this one. */
function waitsForMore(element: Element, below: Element[]): "nearer" | "never" | undefined {
  const path = [...below, element];
  const label = path.find((el): el is HTMLLabelElement => el instanceof HTMLLabelElement);
  const field = label && clicksField(label, path.slice(0, path.indexOf(label))) ? label.control : below[0];
  if (!field) return undefined;
  if (field !== below[0] && sentForm(field)) return element !== label && holds(element, field) ? "never" : undefined;
  const between: Element[] = [];
  for (let el: Element | null = field; el !== element; el = parentElementOf(el)) {
    if (!el) return undefined; // the field is not in this element
    between.push(el);
  }
  const names = (...types: string[]) => between.some((el) => types.some((type) => attr(el, `lvt-on:${type}`)));
  // The user opens the list. Its change can come much later.
  if (below.some((el) => el instanceof HTMLSelectElement)) return names("change", "input") ? "never" : undefined;
  if (field !== below[0] && names("click")) return "nearer";
  return isBox(field) && !field.disabled && names("change", "input") ? "nearer" : undefined;
}

/** In a label, a click on these does not go to its field. */
const INTERACTIVE = "a[href], button, input, select, textarea, details, audio[controls], video[controls]";

function clicksField({ control }: HTMLLabelElement, below: Element[]): boolean {
  return !!control && !matches(control, ":disabled") && !below.some((el) => matches(el, INTERACTIVE));
}

/** An element without `lvt-key` listens to all keys, and it ends the search too. */
function findForKey(e: KeyboardEvent, path: readonly Element[]): Found {
  for (const element of path) {
    const action = attr(element, `lvt-on:${e.type}`);
    const filter = attr(element, "lvt-key");
    if (action === null || !keyFits(e, filter)) continue;
    if (!filter) return { rule: "e2", named: { element, action, beside: true } };
    const waits = !e.defaultPrevented && !isCombo(filter) && canBeBeaten(e, path[0], { element, action });
    return { rule: "e2", named: { element, action, waits: waits ? "nearer" : undefined } };
  }
  return { rule: "e8" };
}

const BUTTONS = "button, summary, input[type=submit], input[type=image], input[type=button], input[type=reset]";
const CLICKED_BY_SPACE = `${BUTTONS}, input[type=checkbox], input[type=radio]`;

/**
 * Can the browser make a click or a submit from this key that wins against the element? It clicks
 * for Enter at its keydown, and for Space after its keyup.
 */
function canBeBeaten(e: KeyboardEvent, target: Element, { element, action }: Named): boolean {
  if (e.key === " ") return element !== target && matches(target, CLICKED_BY_SPACE);
  if (e.key !== "Enter" || e.type !== "keydown") return false;
  if (matches(target, `a[href], ${BUTTONS}`)) return element !== target;
  const form = target instanceof HTMLInputElement && target.form;
  if (!form) return false;
  const button = Array.from(formElements(form)).find((el) => sentForm(el) === form) ?? null;
  return (element !== form && holds(element, form)) || actionNamesMatch(action, submitAction(form, button));
}

/** Does an element from the field up to its form name Enter in `lvt-key` for keyup? Its action comes after the submit of the Enter. */
export function hasKeyup(field: Element | null, form: Element, action: string): boolean {
  for (let el = field; el && el !== form; el = parentElementOf(el)) {
    const later = attr(el, "lvt-key") === "Enter" && attr(el, "lvt-on:keyup");
    if (later) return !actionNamesMatch(later, action);
  }
  return false;
}

/**
 * The field that the event is about. Of the keys, only Enter in a field that names it sends the
 * text: a text in a message counts as sent, and an arrow key saves nothing.
 */
export function fieldOf(e: Event, { element }: Named): Element | undefined {
  if (!(e.target instanceof Element)) return undefined;
  if (e.type === "change" || e.type === "input" || e.type === "search") return e.target;
  return isKey(e) && e.key === "Enter" && element === e.target && isField(element) && attr(element, "lvt-key") ? element : undefined;
}

/** The events that `lvt-on:` names at an element or in it. CSS cannot look for the start of a name, and XPath makes an object for each attribute, which Chrome keeps. */
export function eventNames(el: Element, isAlone = false): Set<string> {
  const found = new Set<string>();
  for (const one of isAlone ? [el] : elementsFrom(el)) {
    for (const name of namesOf(one)) if (name.startsWith("lvt-on:")) found.add(name.slice("lvt-on:".length));
  }
  return found;
}

/** The elements that name an action for this event. The name can have each mark that HTML permits, such as a dot. */
export const eventSelector = (name: string): string => `[lvt-on\\:${name.replace(/[^\w-]/g, "\\$&")}]`;

export const isKey = (e: Event): e is KeyboardEvent => e.type === "keydown" || e.type === "keyup";
