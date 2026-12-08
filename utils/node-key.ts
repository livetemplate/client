/** Attributes that give an element its reconciliation key, in priority order. */
export const KEY_ATTRIBUTES = ["data-key", "data-lvt-key"] as const;

/**
 * The key morphdom matches this element by, or undefined if it has none.
 * An empty value counts as no key.
 */
export function nodeKey(el: Element): string | undefined {
  for (const attr of KEY_ATTRIBUTES) {
    const value = el.getAttribute(attr);
    if (value) return value;
  }
  return undefined;
}
