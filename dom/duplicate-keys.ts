import type { Logger } from "../utils/logger";
import type { NodeKeys } from "../utils/node-key";
import { findAll, nameOf } from "../utils/read-node";

/**
 * Warns for each key that two or more descendants of `root` share: one warning
 * per key per call, so a duplicate that stays on the page warns on every patch.
 *
 * The page stays right, because a repeated key is scoped by its place (see
 * state/pairing.ts), but an element that moves to another parent is then made anew,
 * and focus and typed text in it are lost. The cost grows with the number of
 * keyed elements, so callers run this only in debug mode.
 */
export function warnDuplicateKeys(root: Element, logger: Logger, nodeKeys: NodeKeys): void {
  const tagsByKey = new Map<string, string[]>();
  for (const el of Array.from(findAll(root, nodeKeys.selector))) {
    const key = nodeKeys.of(el);
    if (!key) continue;
    const tag = `<${nameOf(el).toLowerCase()}>`;
    const tags = tagsByKey.get(key);
    if (tags) tags.push(tag);
    else tagsByKey.set(key, [tag]);
  }

  tagsByKey.forEach((tags, key) => {
    if (tags.length < 2) return;
    logger.warn(
      `Duplicate key "${key}" on ${tags.length} elements (${tags.join(", ")}). ` +
        `Each data-key, and each id, should be unique, or an element that moves can lose its state.`
    );
  });
}
