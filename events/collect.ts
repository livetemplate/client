import { formElements, matches } from "../dom/form-methods";
import { redactActionData, redactOutgoingMessage } from "../dom/redact";
import type { Act } from "./act";
import { draggedKeys } from "./drag";
import type { Named } from "./find";
import { attr, has, isField, type Field } from "./forms";

type Data = Map<string, unknown>;

/** The client reads these itself. They are not data of an action. */
const isOfClient = (name: string): boolean =>
  name === "data-key" || name === "data-confirm" || name.startsWith("data-lvt-");

interface Collected {
  act: Pick<Act, "data" | "field" | "submitter">;
  /** The name of the value of the user in the data. */
  valueName?: string;
}

/**
 * Reads the values of now, for all ways to the server. Each text stays a text. If two sources have
 * one name, the button wins over the field, and the field wins over the data-* of its form. The
 * data-* of an element that is no form wins over the field: often it says which entry the user chose.
 */
export function collect(e: Event, named: Named): Collected {
  const { element, onWindow } = named;
  const values: Data = new Map();
  // For an element that listens to the window, the event is not about its fields.
  const form = element instanceof HTMLFormElement && !onWindow ? element : null;
  const field = fieldOf(e, named);
  const submitter = form ? ((e as SubmitEvent).submitter as Act["submitter"]) ?? undefined : undefined;
  let valueName: string | undefined;

  if (!named.change) addAttributes(values, element);
  if (form) addForm(values, form);
  if (field && (form || !hasOwnData(named, nameOf(field)))) {
    if (!form) values.set(nameOf(field), valueOf(field, named));
    if (!isEntry(field, named)) valueName = nameOf(field);
  }
  const button = submitter ?? (e.type === "click" && element instanceof HTMLButtonElement ? element : null);
  if (button) addButton(values, button);
  if (e.type === "drop") draggedKeys(e as DragEvent, element).forEach(([name, key]) => values.set(name, key));

  let data: Record<string, unknown> = Object.fromEntries(values);
  if (onWindow) data = redactOutgoingMessage({ data }).data;
  else redactActionData(form ?? field ?? element, data);
  return { act: { data, field, submitter }, valueName };
}

/** Does the element with the action have a data-* with this name? */
const hasOwnData = ({ element, change }: Named, name: string): boolean =>
  !change && has(element, `data-${name}`) && !isOfClient(`data-${name}`);

/** The key of a field in the data. */
const nameOf = (field: Element): string => attr(field, "name") || attr(field, "data-lvt-redact") || "value";

/**
 * The field whose value the event is about. With other keys than Enter, the text does not go: a text
 * in a message counts as sent, and an arrow key saves nothing.
 */
export function fieldOf(e: Event, { element, onWindow }: Named): Field | undefined {
  const { target } = e;
  if (onWindow || !(target instanceof Element) || !isField(target)) return undefined;
  if (e.type === "change" || e.type === "input" || e.type === "search") return target;
  const isEnter = (e.type === "keydown" || e.type === "keyup") && (e as KeyboardEvent).key === "Enter";
  return isEnter && element === target && attr(element, "lvt-key") ? target : undefined;
}

function addAttributes(values: Data, element: Element): void {
  for (const { name, value } of Array.from(element.attributes)) {
    if (name.startsWith("data-") && !isOfClient(name)) values.set(name.slice(5), value);
  }
}

function addButton(values: Data, button: HTMLButtonElement | HTMLInputElement): void {
  // The value of an <input> is its label. HTML sends it only with a name.
  if (button.value && (button instanceof HTMLButtonElement || button.name)) values.set("value", button.value);
  addAttributes(values, button);
}

function addForm(values: Data, form: HTMLFormElement): void {
  const boxes = new Map<string, HTMLInputElement[]>();
  const texts = new Map<string, string[]>();
  const lists = new Set<string>();
  for (const el of Array.from(formElements(form))) {
    if (isBox(el) && el.name) push(boxes, el.name, el);
    if (el instanceof HTMLSelectElement && el.multiple && el.name && isEnabled(el)) lists.add(el.name);
  }
  new FormData(form).forEach((value, name) => typeof value === "string" && push(texts, name, value));
  lists.forEach((name) => values.set(name, []));
  texts.forEach((all, name) => values.set(name, all.length > 1 || lists.has(name) ? all : all[0]));
  // A hidden field with the name of a checkbox is for browsers without JavaScript.
  boxes.forEach((group, name) => group.some(isEnabled) && values.set(name, choiceOf(group)));
}

function push<T>(lists: Map<string, T[]>, name: string, value: T): void {
  const list = lists.get(name);
  if (list) list.push(value);
  else lists.set(name, [value]);
}

const isBox = (el: Element): el is HTMLInputElement => el instanceof HTMLInputElement && el.type === "checkbox";

/** A <fieldset> around it can disable it too. */
const isEnabled = (el: Element): boolean => !matches(el, ":disabled");

/**
 * Checkboxes with one name are a list. One checkbox is its value or false, and without a value true
 * or false. As in HTML, a disabled one sends nothing.
 */
function choiceOf(boxes: HTMLInputElement[]): string[] | string | boolean {
  if (boxes.length > 1) return boxes.filter((box) => box.checked && isEnabled(box)).map((box) => box.value);
  const [box] = boxes;
  return box.checked && box.hasAttribute("value") ? box.value : box.checked;
}

/** With an action of its own, a checkbox with a value says which entry the user clicked, also without its tick. */
const isEntry = (field: Field, { element, change }: Named): boolean =>
  isBox(field) && field === element && !change && field.hasAttribute("value");

function valueOf(field: Field, named: Named): unknown {
  if (field instanceof HTMLSelectElement && field.multiple) return Array.from(field.selectedOptions, (o) => o.value);
  if (isBox(field)) return isEntry(field, named) ? field.value : choiceOf(groupOf(field, named));
  // After a reset, the form shows a different choice than the one of the event.
  if (field instanceof HTMLInputElement && field.type === "radio" && field.form && !field.checked) {
    return sameNameAs(field, named).find((el) => el.checked)?.value ?? "";
  }
  return field.value;
}

/** The checkboxes that are one list with this one. A checkbox without a value stands for itself, for example in a row. */
function groupOf(box: HTMLInputElement, named: Named): HTMLInputElement[] {
  if (!box.name || !box.hasAttribute("value")) return [box];
  const group = sameNameAs(box, named).filter((el) => el.hasAttribute("value"));
  return group.length ? group : [box];
}

function sameNameAs({ form, type, name, ownerDocument }: HTMLInputElement, { element, change }: Named): HTMLInputElement[] {
  const others = form ? formElements(form) : (change ? ownerDocument : element).querySelectorAll("input");
  return Array.from(others).filter(
    (el): el is HTMLInputElement => el instanceof HTMLInputElement && el.type === type && el.name === name
  );
}
