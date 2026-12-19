import type { Logger } from "../utils/logger";
import { KEY_ATTRIBUTES, nodeKey } from "../utils/node-key";

export const KEYED_SELECTOR = KEY_ATTRIBUTES.map((attr) => `[${attr}]`).join(", ");

/**
 * Warns for each key that two or more descendants of `root` share: one warning
 * per key per call, so a duplicate that stays on the page warns on every patch.
 *
 * The page stays right, because a repeated key is scoped by its place (see
 * scopeRepeatedKeys), but an element that moves to another parent is then made
 * anew, and focus and typed text in it are lost. The cost grows with the number of keyed elements, so callers run
 * this only in debug mode.
 */
export function warnDuplicateKeys(root: Element, logger: Logger): void {
  const tagsByKey = new Map<string, string[]>();
  for (const el of Array.from(root.querySelectorAll(KEYED_SELECTOR))) {
    const key = nodeKey(el);
    if (!key) continue;
    const tag = `<${el.tagName.toLowerCase()}>`;
    const tags = tagsByKey.get(key);
    if (tags) tags.push(tag);
    else tagsByKey.set(key, [tag]);
  }

  tagsByKey.forEach((tags, key) => {
    if (tags.length < 2) return;
    logger.warn(
      `Duplicate key "${key}" on ${tags.length} elements (${tags.join(", ")}). ` +
        `Each data-key / data-lvt-key should be unique, or an element that moves can lose its state.`
    );
  });
}
