import type { Value } from "../state/user-edits";
import { copyAttributes, removeAttribute, setAttribute } from "../utils/read-node";
import { writeText } from "./caret";

/** An element in which the user makes a value. */
export type Control = HTMLInputElement | HTMLTextAreaElement;

/** A field that changes between text and password, for example, stays the same field. */
export type Kind = "text" | "file";

/** The attributes that a control does not have yet. Null for one that goes. */
export type NewAttributes = ReadonlyMap<string, string | null>;

/** The user types nothing in these. */
const NO_TEXT = new Set(["hidden", "button", "submit", "reset", "image", "checkbox", "radio"]);

export function kindOf(el: Element): Kind | undefined {
  if (el instanceof HTMLTextAreaElement) return "text";
  if (!(el instanceof HTMLInputElement) || NO_TEXT.has(el.type)) return undefined;
  return el.type === "file" ? "file" : "text";
}

/** What the control shows now. */
export function shownValue(el: Control): Value {
  return el.value;
}

/** What the control shows in a new page. */
export function serverValue(el: Control, attributes?: NewAttributes): Value {
  if (el instanceof HTMLTextAreaElement) return el.defaultValue.replace(/\r\n?/g, "\n");
  // The browser changes some values itself, such as 1,000 in a number field.
  const fresh = el.ownerDocument.createElement("input");
  copyAttributes(fresh, el);
  if (attributes) setAttributes(fresh, attributes);
  return fresh.value;
}

/** Shows the value of the server. */
export function showValue(el: Control, value: Value): void {
  writeText(el, value as string);
}

export function setAttributes(el: Element, attributes: NewAttributes): void {
  for (const [name, value] of attributes) {
    if (value === null) removeAttribute(el, name);
    else setAttribute(el, name, value);
  }
}
