import { isRedacted } from "../dom/redact";
import type { Value } from "./user-edits";

type Control = HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement;

/**
 * What a message says about one field, or undefined if it does not have the field. An edit
 * counts as sent only if this is equal to what the field showed when the message went out,
 * so `shown` is from that moment. For a radio group, `control` is any of its buttons.
 * `wholeForm` says that the message has all fields of the form of `control`.
 *
 * If the input or change event of the field itself sent the message, use `shown`: a
 * checkbox then sends its `value` for both states.
 */
export function sentValue(
  control: Control,
  data: Readonly<Record<string, unknown>>,
  shown: Value,
  wholeForm: boolean
): Value | undefined {
  const key = control.name || control.getAttribute("data-lvt-redact") || "value";
  const isThere = Object.prototype.hasOwnProperty.call(data, key);
  if (!isThere && !wholeForm) return undefined;
  // The text never leaves the browser, and the server knows only that there is one.
  if (isThere && isRedacted(control)) return shown;

  // A name with one value has no list, also for a select with `multiple`.
  const sent = isThere ? data[key] : [];
  const values = (Array.isArray(sent) ? sent : [sent]).filter((v): v is string => typeof v === "string");
  switch (control.type) {
    case "checkbox":
      return typeof sent === "boolean" ? sent : values.includes(control.value);
    case "select-multiple":
      return values;
    case "radio":
    case "select-one":
      if (!values.length) return isThere ? undefined : null; // a form leaves out a field without a choice
  }
  return values.find((v) => v === shown) ?? values.pop();
}
