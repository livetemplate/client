import type { Logger } from "../utils/logger";
import { KEY_ATTRIBUTES, nodeKey } from "../utils/node-key";

export const KEYED_SELECTOR = KEY_ATTRIBUTES.map((attr) => `[${attr}]`).join(", ");

/**
 * Warns for each key that two or more descendants of `root` share: one warning
 * per key per call, so a duplicate that stays on the page warns on every patch.
 *
 * morphdom indexes the keyed elements of the whole patch root by key, so a
 * later element overwrites an earlier one and the earlier one can be left on
 * the page. The cost grows with the number of keyed elements, so callers run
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
        `Each data-key / data-lvt-key must be unique, or a patch can leave a stale element on the page.`
    );
  });
}
