/**
 * Makes each Merge of a test file check its promises: it changes neither the old tree
 * nor the message, and a row that stays equal is the same object in the new tree.
 * Import this file before the client.
 */
import type * as Merge from "../../state/merge";

/** Stops at a frozen part, so an update costs only what is new in it. */
export function freeze<T>(value: T): T {
  if (value && typeof value === "object" && !Object.isFrozen(value)) {
    Object.values(Object.freeze(value)).forEach(freeze);
  }
  return value;
}

jest.mock("../../state/merge", () => {
  const actual = jest.requireActual<typeof Merge>("../../state/merge");
  const merge: typeof Merge.merge = (tree, message, rules) => {
    const merged = actual.merge(freeze(tree), freeze(message), rules);
    for (const [list, { old, from }] of merged.lists) {
      from.forEach((place, i) => {
        const [row, was] = [(list as any).d[i], old.d[place]];
        if (place >= 0 && row !== was && JSON.stringify(row) === JSON.stringify(was)) {
          throw new Error(`row ${i} stays equal, and is a new object`);
        }
      });
    }
    return merged;
  };
  return { ...actual, merge };
});
