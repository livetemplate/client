import type { Value } from "../state/user-edits";
import { cssEscape } from "../utils/css-escape";
import { call, copyAttributes, get, hasAttribute, isInPage, removeAttribute, setAttribute } from "../utils/read-node";
import { writeText } from "./caret";
import { formElements } from "./form-methods";

/** An element in which the user makes a value. */
export type ControlElement = HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement;

/**
 * "one" and "many" are the selects, for one choice or more. A field that changes between
 * text and password, for example, stays the same field.
 */
export type Kind = "text" | "tick" | "radio" | "one" | "many" | "file";

/** One field. A radio group is one field, and `el` is any of its buttons. */
export interface Control {
  readonly el: ControlElement;
  readonly kind: Kind;
  /** The buttons of a radio group. */
  readonly group?: readonly HTMLInputElement[];
}

/** The attributes that a control does not have yet. Null for one that goes. */
export type NewAttributes = ReadonlyMap<string, string | null>;

/** What the user can choose in a radio group or a select. */
type Item = HTMLInputElement | HTMLOptionElement;

/** The chosen items with their values. An update can give an item a different value. */
export type Choice = readonly (readonly [item: Item | undefined, value: string])[];

/** These show the text of their attribute, if it has no line break. */
const PLAIN = new Set(["text", "search", "tel", "password"]);

/** The user makes no value in these. */
const NO_VALUE = new Set(["hidden", "button", "submit", "reset", "image"]);

export function kindOf(el: Element): Kind | undefined {
  if (el instanceof HTMLTextAreaElement) return "text";
  if (el instanceof HTMLSelectElement) return el.multiple ? "many" : "one";
  if (!(el instanceof HTMLInputElement)) return undefined;
  const { type } = el;
  if (type === "checkbox") return "tick";
  if (type === "radio") return el.name ? "radio" : "tick"; // without a name, it has no group
  if (type === "file") return "file";
  return NO_VALUE.has(type) ? undefined : "text";
}

/** All buttons of the group of a radio button, in the sequence of the page. */
export function groupOf(radio: HTMLInputElement): HTMLInputElement[] {
  const { form, name } = radio;
  const selector = `input[type="radio" i][name="${cssEscape(name)}"]`;
  const all = form ? formElements(form) : call(radio.getRootNode() as ParentNode & Node, "querySelectorAll", selector);
  return Array.from(all as Iterable<Element>).filter((el): el is HTMLInputElement => isInGroup(el, radio));
}

export function isInGroup(el: Element, radio: HTMLInputElement): boolean {
  if (!(el instanceof HTMLInputElement) || el.type !== "radio" || !el.name) return false;
  return el.name === radio.name && el.form === radio.form && isInPage(el);
}

const itemsOf = ({ el, group }: Control): Item[] => (el instanceof HTMLSelectElement ? Array.from(el.options) : [...group!]);
const isMarked = (item: Item): boolean => hasAttribute(item, item instanceof HTMLOptionElement ? "selected" : "checked");
const isChosen = (item: Item): boolean => (item instanceof HTMLOptionElement ? item.selected : item.checked);

function setChosen(item: Item, chosen: boolean): void {
  if (isChosen(item) === chosen) return;
  if (item instanceof HTMLOptionElement) item.selected = chosen;
  else item.checked = chosen;
}

/** The value of a choice. A different sequence of the options is no different choice. */
function valueOf(kind: Kind, items: Item[]): Value {
  return kind === "many" ? items.map((item) => item.value).sort() : (items.pop()?.value ?? null);
}

/** What the browser chooses in a select without a mark. */
function firstChoice(select: HTMLSelectElement): HTMLOptionElement | undefined {
  if (select.size > 1) return undefined;
  return Array.from(select.options).find((o) => !o.disabled && !get(o.parentElement as HTMLOptGroupElement, "disabled"));
}

/**
 * What the control shows now. A select on its first choice, without a mark of the
 * server, is null: this choice comes from the browser.
 */
export function shownValue(control: Control): Value {
  const { el, kind } = control;
  if (kind === "text" || kind === "file") return el.value;
  if (kind === "tick") return (el as HTMLInputElement).checked;
  const items = itemsOf(control);
  const chosen = items.filter(isChosen);
  if (kind === "one" && chosen[0] === firstChoice(el as HTMLSelectElement) && !items.some(isMarked)) return null;
  return valueOf(kind, chosen);
}

/** What the attributes say: what the control shows in a new page. */
export function serverValue(control: Control, attributes?: NewAttributes): Value {
  const { el, kind } = control;
  if (kind === "tick") return (el as HTMLInputElement).defaultChecked;
  if (kind !== "text" && kind !== "file") return valueOf(kind, itemsOf(control).filter(isMarked));
  if (el instanceof HTMLTextAreaElement) return el.defaultValue.replace(/\r\n?/g, "\n");
  const text = (el as HTMLInputElement).defaultValue;
  if (!attributes && PLAIN.has(el.type) && !/[\r\n]/.test(text)) return text;
  // The browser changes some values itself, such as 1,000 in a number field.
  const fresh = el.ownerDocument.createElement("input");
  copyAttributes(fresh, el);
  if (attributes) setAttributes(fresh, attributes);
  return fresh.value;
}

/** Shows a value. False if the choice is not there any more, and then nothing changes. */
export function showValue(control: Control, value: Value, choice: Choice = choiceWith(value)): boolean {
  const { el, kind } = control;
  if (kind === "text") writeText(el as HTMLInputElement, value as string);
  else if (kind === "file") el.value = "";
  else if (kind === "tick") (el as HTMLInputElement).checked = value as boolean;
  else return choose(control, value, choice);
  return true;
}

function choiceWith(value: Value): Choice {
  const values = Array.isArray(value) ? (value as string[]) : value === null ? [] : [value as string];
  return values.map((v) => [undefined, v]);
}

export function choiceOf(control: Control): Choice {
  return itemsOf(control).filter(isChosen).map((item) => [item, item.value]);
}

/** Chooses the same items again, or others with their values. */
function choose(control: Control, value: Value, choice: Choice): boolean {
  const items = itemsOf(control);
  const wanted = new Set<Item>();
  for (const [item, wantedValue] of choice) {
    const same = items.filter((i) => i.value === wantedValue && !wanted.has(i));
    const found = same.find((i) => i === item) ?? same.filter(isMarked).pop() ?? same.find(isChosen) ?? same[0];
    if (!found) return false;
    wanted.add(found);
  }
  const first = value === null && control.kind === "one" && firstChoice(control.el as HTMLSelectElement);
  if (first) wanted.add(first);
  for (const item of items) setChosen(item, wanted.has(item));
  return true;
}

/** A select whose options came one after the other chooses as if it came from the parser. */
export function chooseAsNew(el: Element): void {
  const kind = kindOf(el);
  if (kind !== "one" && kind !== "many") return;
  const select = { el: el as HTMLSelectElement, kind };
  showValue(select, serverValue(select));
}

export function setAttributes(el: Element, attributes: NewAttributes): void {
  for (const [name, value] of attributes) {
    if (value === null) removeAttribute(el, name);
    else setAttribute(el, name, value);
  }
}
