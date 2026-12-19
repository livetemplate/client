import morphdom from "morphdom";
import { KEY_ATTRIBUTES, nodeKey } from "./node-key";

const KEYED_SELECTOR = KEY_ATTRIBUTES.map((attr) => `[${attr}]`).join(",");

/**
 * Keys for the elements whose own key is under a root more than once: two lists
 * of the same items, or a row and a button in it. morphdom knows one element per
 * key and leaves the others on the page, so each gets a key that says where it
 * is: in which keyed element, under which parent there, and which one of them.
 * Elements with a key of their own are not in the map.
 */
function scopeRepeatedKeys(...roots: ParentNode[]): Map<Node, string> {
  const scoped = new Map<Node, string>();
  const trees = roots.map((root) => Array.from(root.querySelectorAll(KEYED_SELECTOR)));
  const repeated = new Set<string>();
  for (const els of trees) {
    const seen = new Set<string>();
    for (const el of els) {
      const key = nodeKey(el);
      if (!key) continue;
      if (seen.has(key)) repeated.add(key);
      else seen.add(key);
    }
  }
  if (repeated.size === 0) return scoped;

  trees.forEach((els, i) => {
    const root = roots[i];
    const scopes = new Map<Node, string>();
    const parentsIn = new Map<string, number>();
    const used = new Map<string, number>();
    // The scope of a parent: its keyed ancestor, and a number within that. An
    // ancestor comes before what is in it, so its own key is already scoped.
    const scopeOf = (parent: Node): string => {
      let scope = scopes.get(parent);
      if (scope === undefined) {
        let above = "";
        for (let p: Node | null = parent; p && p !== root; p = p.parentNode) {
          const key = nodeKey(p as Element);
          if (key) {
            above = scoped.get(p) ?? key;
            break;
          }
        }
        const n = parentsIn.get(above) ?? 0;
        parentsIn.set(above, n + 1);
        scope = JSON.stringify([above, n]);
        scopes.set(parent, scope);
      }
      return scope;
    };
    for (const el of els) {
      const key = nodeKey(el);
      if (!key || !repeated.has(key)) continue;
      const place = JSON.stringify([scopeOf(el.parentNode!), key]);
      const n = used.get(place) ?? 0;
      used.set(place, n + 1);
      scoped.set(el, `${place}#${n}`);
    }
  });
  return scoped;
}

const REPEATED = new Error("a key is in the live tree twice");

/**
 * morphdom, for a live tree that can hold a key more than once.
 *
 * Before it changes anything, morphdom asks for the key of each element in the
 * live tree. If one comes twice, the run stops there and starts again with
 * scoped keys. So only a tree with a repeated key pays for the search. A key
 * that only the new tree repeats does no harm: the first element takes the live
 * one, and the others are added.
 */
export function morphByKey(from: Element, to: Element, options: any): Node {
  const seen = new Set<string>();
  let indexing = true;
  const getNodeKey = (node: Node): string | undefined => {
    const key = options.getNodeKey?.(node);
    if (indexing) {
      if (node === to) {
        indexing = false;
      } else if (key) {
        const before = seen.size;
        if (seen.add(key).size === before) throw REPEATED;
      }
    }
    return key;
  };
  try {
    return morphdom(from, to, { ...options, getNodeKey });
  } catch (err) {
    if (err !== REPEATED) throw err;
  }
  const scoped = scopeRepeatedKeys(from, to);
  return morphdom(from, to, {
    ...options,
    getNodeKey: (node: Node) => scoped.get(node) ?? options.getNodeKey?.(node),
  });
}
