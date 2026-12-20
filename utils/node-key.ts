/** Attributes that give an element its reconciliation key, in priority order. */
export const KEY_ATTRIBUTES = ["data-key", "data-lvt-key"] as const;

/**
 * The key morphdom matches this element by, or undefined if it has none.
 * An empty value counts as no key.
 */
export function nodeKey(el: Element): string | undefined {
  // Runs for every element of a page, and an index is faster than an iterator.
  for (let i = 0; i < KEY_ATTRIBUTES.length; i++) {
    const value = el.getAttribute(KEY_ATTRIBUTES[i]);
    if (value) return value;
  }
  return undefined;
}
