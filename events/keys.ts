import { closest } from "../dom/form-methods";
import { shadowOf } from "../utils/read-node";

const MODIFIERS: Record<string, (e: KeyboardEvent) => boolean> = {
  mod: (e) => e.metaKey || e.ctrlKey,
  meta: (e) => e.metaKey,
  cmd: (e) => e.metaKey,
  ctrl: (e) => e.ctrlKey,
  control: (e) => e.ctrlKey,
  shift: (e) => e.shiftKey,
  alt: (e) => e.altKey,
  option: (e) => e.altKey,
};

/** Does `lvt-key` name a key together with others, such as "Mod+Enter"? The browser then does nothing with it. */
export const isCombo = (filter: string): boolean => filter.includes("+") && filter !== "+";

/**
 * Does the event fit `lvt-key`? Without it, each key fits. A key alone does not fit with Ctrl, Meta or Alt, so "c" leaves
 * Ctrl+C to the browser. Shift is a part of some keys, such as "?". More modifiers than a combo
 * names do not count.
 */
export function keyFits(e: KeyboardEvent, filter: string | null): boolean {
  if (!filter) return true;
  if (!isCombo(filter)) return e.key === filter && !e.ctrlKey && !e.metaKey && !e.altKey;
  const modifiers = filter.split("+");
  const key = modifiers.pop();
  return e.key === key && modifiers.every((name) => MODIFIERS[name.toLowerCase()]?.(e));
}

/** These take a click and no text, so a key can still be a shortcut there. */
const TAKES_NO_TEXT = ["button", "submit", "reset", "checkbox", "radio", "image", "file", "color"];
const TAKES_KEYS = [
  `input${TAKES_NO_TEXT.map((type) => `:not([type="${type}"])`).join("")}`,
  "textarea",
  "select",
  `[contenteditable=""]`,
  `[contenteditable="true"]`,
  `[contenteditable="plaintext-only"]`,
].join();

/** Is the focus in a field that takes the key itself? It can be in a shadow tree. */
export function isTyping(): boolean {
  let el = document.activeElement;
  for (let inner = el; inner; inner = shadowOf(inner)?.activeElement ?? null) el = inner;
  return !!el && !!closest(el, TAKES_KEYS);
}
