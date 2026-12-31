import { formElements, matches } from "../dom/form-methods";
import { redactActionData } from "../dom/redact";
import { draggedKeys } from "./drag";
import { fieldOf, type Named } from "./find";
import { attr, has, isBox, isField } from "./forms";
import { call, findAll, get } from "../utils/read-node";

type Data = Record<string, unknown>;

/** The client reads these itself. They are not data of an action. */
const OF_CLIENT = new Set(["data-key", "data-lvt-id", "data-lvt-redact", "data-confirm"]);

const fields = new WeakMap<Data, string>();

/** The values of the fields of a form in its data, without those of its button. */
export const fieldsIn = (data: Data): string => fields.get(data) ?? "";

const PRESSES = /^((dbl|aux)?click|contextmenu|key(down|up|press)|(mouse|pointer)(down|up)|touch(start|end)|drag.*|drop)$/;

/** Did the user press the element that names the action? A checkbox sends its change for this. */
const isPressed = (e: Event, { element }: Named): boolean => PRESSES.test(e.type) || (e.target === element && isBox(element));

/**
 * The values of the event itself: the data-* and the value of the element that the user pressed. An
 * update can show a different row in this element. A form is no such element, but its button is.
 */
export function ownValues(e: Event, named: Named, submitter: HTMLButtonElement | null): Data {
  const { element } = named;
  const own: Data = {};
  if (element instanceof HTMLFormElement) {
    if (submitter) addButton(own, submitter);
  } else if (isPressed(e, named)) {
    addValues(own, e, named);
  }
  if (e.type === "drop") draggedKeys(e as DragEvent, element).forEach(([name, key]) => (own[name] = key));
  redact(e, named, own);
  return own;
}

/**
 * Reads the values of now, with those of the event. Each text stays a text. If two sources have one
 * name, the button wins over the field, and the field wins over the data-* of its form. The data-*
 * of an element that is no form wins over the field: often it says which entry the user chose.
 */
export function collect(e: Event, named: Named, submitter: HTMLButtonElement | null, own: Data): Data {
  const { element } = named;
  const data: Data = {};
  if (element instanceof HTMLFormElement) {
    addAttributes(data, element);
    const values = formValues(element, submitter);
    Object.assign(data, values);
    if (e.type === "submit") fields.set(data, JSON.stringify(values));
  } else if (!isPressed(e, named)) {
    addValues(data, e, named);
  }
  // An empty value names no record. It is the one of now, because a new record can have its id by then.
  const field = fieldOf(e, named);
  const now = Object.entries(ownValues(e, named, submitter));
  now.forEach(([name, value]) => (own[name] ?? "") === "" && !(field && name === nameOf(field)) && (own[name] = value));
  Object.assign(data, own);
  redact(e, named, data);
  return data;
}

const redact = (e: Event, named: Named, data: Data): void =>
  redactActionData(named.element instanceof HTMLFormElement ? named.element : fieldOf(e, named) ?? named.element, data);

/** The values of an element that is no form. */
function addValues(data: Data, e: Event, named: Named): void {
  const { element, isButton } = named;
  if (isButton) return addButton(data, element as HTMLButtonElement);
  const field = fieldOf(e, named);
  if (field && isField(field)) data[nameOf(field)] = valueOf(field, element);
  if (e.type === "click" && element instanceof HTMLButtonElement) addButtonValue(data, element);
  addAttributes(data, element);
}

/** The key of a field in the data. */
export const nameOf = (field: Element): string => attr(field, "name") || attr(field, "data-lvt-redact") || "value";

export function addAttributes(data: Data, element: Element): void {
  for (const name of call(element, "getAttributeNames")) {
    if (name.startsWith("data-") && !OF_CLIENT.has(name)) data[name.slice(5)] = attr(element, name);
  }
}

function addButton(data: Data, button: HTMLButtonElement): void {
  addButtonValue(data, button);
  addAttributes(data, button);
}

/** A custom button without a value makes a hidden button that has "undefined" as its value. */
function addButtonValue(data: Data, { value }: HTMLButtonElement): void {
  if (value && value !== "undefined") data.value = value;
}

function formValues(form: HTMLFormElement, submitter: HTMLButtonElement | null): Data {
  const data: Data = {};
  const boxes = new Map<string, HTMLInputElement[]>();
  /** The values of the hidden fields. */
  const hidden = new Map<string, string[]>();
  /** For each `<select multiple>`: how many of the hidden fields with its name come before it. */
  const selects = new Map<string, number>();
  for (const el of Array.from(formElements(form))) {
    // The type comes first, because most fields are texts, and a form can have hundreds.
    const type = get(el as HTMLInputElement, "type");
    if (type !== "checkbox" && type !== "hidden" && type !== "select-multiple") continue;
    if (!isField(el) || !el.name) continue;
    if (type === "checkbox") addTo(boxes, el.name, el as HTMLInputElement);
    else if (matches(el, ":disabled")) continue;
    else if (type === "hidden") addTo(hidden, el.name, el.value);
    else if (!selects.has(el.name)) selects.set(el.name, hidden.get(el.name)?.length ?? 0);
  }
  const texts = new Map<string, string[]>();
  selects.forEach((_, name) => texts.set(name, []));
  new FormData(form).forEach((value, name) => {
    // The client sends a file in its own way, and the name of the button is the action.
    if (value instanceof File || (submitter?.name && name === submitter.name)) return;
    addTo(texts, name, value);
  });
  texts.forEach((all, name) => {
    // A hidden field with the name of another field is for the case without a choice.
    const unshown = hidden.get(name) ?? [];
    const before = selects.get(name);
    if (before !== undefined) data[name] = choicesOf(all, unshown, before);
    else data[name] = all.length === 1 || all.length - unshown.length === 1 ? all[all.length - 1] : all;
  });
  boxes.forEach((group, name) => (data[name] = choiceOf(group)));
  return data;
}

/** What the user chose in a `<select multiple>`: all values but those of the hidden fields. Without a choice, the last hidden field says what to send, if it has a value. */
function choicesOf(all: string[], hidden: string[], before: number): string[] {
  const chosen = [...all];
  hidden.forEach((value, i) => {
    // A choice can have the same value.
    const at = i < before ? chosen.indexOf(value) : chosen.lastIndexOf(value);
    if (at >= 0) chosen.splice(at, 1);
  });
  return chosen.length > 0 ? chosen : hidden.slice(-1).filter(Boolean);
}

/** A copy of the list for each value takes too long in a table with 10,000 rows. */
function addTo<T>(lists: Map<string, T[]>, name: string, value: T): void {
  const list = lists.get(name);
  if (list) list.push(value);
  else lists.set(name, [value]);
}

const isCheckbox = (el: Element): el is HTMLInputElement => el instanceof HTMLInputElement && el.type === "checkbox";

/** Can this checkbox be one of a list? */
export const isListed = (el: Element): el is HTMLInputElement => isCheckbox(el) && !!el.name && has(el, "value");

/** What the user made in the field, to see if it is still there. A list has more in its value, and the value of a box is not from the user. */
export function shownBy(field: Element): string {
  const checked = get(field as HTMLInputElement, "checked");
  const value = get(field as HTMLInputElement, "value");
  if (field instanceof HTMLSelectElement) return JSON.stringify(chosenIn(field).map((option) => option.value));
  // The value of a custom element can be an object that JSON does not take.
  return isBox(field) ? `${checked}` : `${checked} ${value}`;
}

/**
 * The options that the user chose. An update can give them other values, for example the id of a new
 * entry. Not `selectedOptions`: jsdom does not clear it at the reset of a form.
 */
export const chosenIn = (field: Element): HTMLOptionElement[] => (field instanceof HTMLSelectElement ? Array.from(field.options).filter((option) => option.selected) : []);

/** Checkboxes with one name are a list. One checkbox is its value or false, and without a value true or false. */
function choiceOf(boxes: HTMLInputElement[]): string[] | string | boolean {
  if (boxes.length > 1) return boxes.filter((box) => box.checked).map((box) => box.value);
  const [box] = boxes;
  return box.checked && has(box, "value") ? box.value : box.checked;
}

/** `element` names the action, or it is the root for Change(). `isOurs`: whether a checkbox can be in a list with this field. */
export function valueOf(field: Element, element: Element, isOurs = (_box: Element): boolean => true): unknown {
  if (field instanceof HTMLSelectElement && field.multiple) return chosenIn(field).map((option) => option.value);
  if (!isCheckbox(field)) {
    const checked = get(field as HTMLInputElement, "checked");
    const value = get(field as HTMLInputElement, "value");
    // A custom checkbox or switch
    return !isField(field) && typeof checked === "boolean" ? checked && (value ?? true) : value;
  }
  // With an action of its own, its value says which entry the user clicked, also without its tick.
  if (field === element && has(field, "value")) return field.value;
  return choiceOf(groupOf(field, element).filter((box) => box === field || isOurs(box)));
}

/** The checkboxes that are one list with this one. One without a value stands for itself, for example in a row. */
function groupOf(box: HTMLInputElement, element: Element): HTMLInputElement[] {
  if (!isListed(box)) return [box];
  const others = box.form ? formElements(box.form) : findAll(element, "input");
  const group = Array.from(others).filter((el): el is HTMLInputElement => isListed(el) && el.name === box.name);
  return group.length ? group : [box]; // a script can have moved it out of the root
}
