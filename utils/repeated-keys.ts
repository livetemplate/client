import morphdom from "morphdom";
import type { NodeKeys } from "./node-key";

/**
 * Keys for the elements whose own key is under a root more than once: two lists
 * of the same items, or a row and a button in it. morphdom knows one element per
 * key and leaves the others on the page, so each gets a key that says where it
 * is: in which keyed element, on which way from there, and which one of them.
 * Elements with a key of their own are not in the map.
 */
function scopeRepeatedKeys(live: Element, wanted: Element, nodeKeys: NodeKeys): Map<Node, string> {
  const roots = [live, wanted];
  const scoped = new Map<Node, string>();
  const trees = roots.map((root) => Array.from(root.querySelectorAll(nodeKeys.selector)));
  const repeated = new Set<string>();
  trees.forEach((els, i) => {
    const own = nodeKeys.of(roots[i]);
    const seen = new Set<string>(own ? [own] : []);
    for (const el of els) {
      const key = nodeKeys.of(el);
      if (!key) continue;
      if (seen.has(key)) repeated.add(key);
      else seen.add(key);
    }
  });
  if (repeated.size === 0) return scoped;

  // The parents of these elements in the order of the page, each with its tag
  // and the key that it is in. When both trees have the same ones, the nth
  // belongs to the nth, also if something came before them.
  const parents = trees.map((els) =>
    [...new Set(els.filter((el) => repeated.has(nodeKeys.of(el)!)).map((el) => el.parentNode!))].sort(
      (a, b) => (a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING ? -1 : 1)
    )
  );
  const places = parents.map((list) =>
    list.map((p) => [p.nodeName, nodeKeys.around(p)])
  );
  const samePlaces = JSON.stringify(places[0]) === JSON.stringify(places[1]);

  trees.forEach((els, i) => {
    const root = roots[i];
    const scopes = new Map<Node, string>(
      samePlaces ? parents[i].map((parent, n) => [parent, `#${n}`]) : []
    );
    const used = new Map<string, number>();
    // The scope of a parent: its keyed ancestor, and the way from there. An
    // ancestor comes before what is in it, so its own key is already scoped.
    const scopeOf = (parent: Node): string => {
      let scope = scopes.get(parent);
      if (scope === undefined) {
        const el = parent as Element;
        const key = parent === root ? "" : nodeKeys.of(el);
        if (key !== undefined) {
          scope = JSON.stringify([scoped.get(parent) ?? key]);
        } else {
          let n = 0;
          for (let e = el.previousElementSibling; e; e = e.previousElementSibling) {
            if (e.nodeName === el.nodeName) n++;
          }
          scope = `${scopeOf(parent.parentNode!)}/${el.nodeName}${n}`;
        }
        scopes.set(parent, scope);
      }
      return scope;
    };
    for (const el of els) {
      const key = nodeKeys.of(el);
      if (!key || !repeated.has(key)) continue;
      const place = JSON.stringify([scopeOf(el.parentNode!), key]);
      const n = used.get(place) ?? 0;
      used.set(place, n + 1);
      scoped.set(el, `${place}#${n}`);
    }
  });

  // An element whose place is new, because something came before its list, has
  // no partner yet. It gets the next one with the same key and tag, or it would
  // be made anew and lose what the user typed.
  const kind = (el: Element): string => `${el.nodeName} ${nodeKeys.of(el)}`;
  const [liveKeys, wantedKeys] = trees.map((els) => new Set(els.map((el) => scoped.get(el))));
  const alone = new Map<string, Element[]>();
  for (const el of trees[0]) {
    if (!scoped.has(el) || wantedKeys.has(scoped.get(el))) continue;
    const same = alone.get(kind(el));
    if (same) same.push(el);
    else alone.set(kind(el), [el]);
  }
  for (const el of trees[1]) {
    if (!scoped.has(el) || liveKeys.has(scoped.get(el))) continue;
    const partner = alone.get(kind(el))?.shift();
    if (partner) scoped.set(el, scoped.get(partner)!);
  }
  return scoped;
}

const REPEATED = new Error("a key is in the live tree twice");

function hasRepeatedKey(root: Element, nodeKeys: NodeKeys): boolean {
  const own = nodeKeys.of(root);
  const seen = new Set<string>(own ? [own] : []);
  for (const el of root.querySelectorAll(nodeKeys.selector)) {
    const key = nodeKeys.of(el);
    if (!key) continue;
    if (seen.has(key)) return true;
    seen.add(key);
  }
  return false;
}

/**
 * morphdom remembers the next child before it visits a child. When it moves
 * that next child into the one it visits, it goes on inside there, and leaves
 * the old children after it on the page. `morphByKey` throws this then, and the
 * caller has to compare again with a new copy of the wanted tree. The element is
 * in its new place by now, so the next run gets further.
 */
export const LOST_PLACE = new Error("an element moved into the one before it");

/**
 * morphdom, for trees that can hold a key more than once.
 *
 * A key that is twice in the new tree only, such as the first row of a second
 * list, would take the element of the other list. So the new tree is searched
 * first. For the live tree, morphdom asks for the key of each element before it
 * changes anything. If one comes twice, the run stops there and starts again
 * with scoped keys. `options` are those of morphdom, `nodeKeys`, and `beforeMorph`,
 * which gets the new tree while it is still complete.
 */
export function morphByKey(from: Element, to: Element, options: any): Node {
  const nodeKeys: NodeKeys = options.nodeKeys;
  options.beforeMorph?.(to);
  const keyOf: (node: Node) => string | undefined = options.getNodeKey ?? (() => undefined);
  if (!hasRepeatedKey(to, nodeKeys)) {
    try {
      return morphOnce(from, to, options, keyOf, true);
    } catch (err) {
      if (err !== REPEATED) throw err;
    }
  }
  const scoped = scopeRepeatedKeys(from, to, nodeKeys);
  return morphOnce(from, to, options, (node) => scoped.get(node) ?? keyOf(node), false);
}

/**
 * One morphdom run. morphdom leaves an element that needs no update as it is,
 * but still hands out the keyed elements in it to new elements with the same
 * keys, for example to the rows of a second list that now shows. Such a new
 * element gets no key here, so the one on the page stays where it is.
 */
function morphOnce(
  from: Element,
  to: Element,
  options: any,
  keyOf: (node: Node) => string | undefined,
  stopAtRepeat: boolean
): Node {
  const own = keyOf(from);
  const live = new Map<string, Node>(own ? [[own, from]] : []);
  const parentOf = new Map<Node, Node>();
  const movedDeeper = (node: Node): boolean => {
    const before = parentOf.get(node);
    const parent = node.parentNode;
    return !!before && !!parent && parent !== before && before.contains(parent);
  };
  let lostPlace = false;
  const kept = new Set<Node>();
  const isKept = (node: Node): boolean => {
    for (let n: Node | null = node; n && n !== from; n = n.parentNode) {
      if (kept.has(n)) return true;
    }
    return false;
  };
  let indexing = true;
  const morphed = morphdom(from, to, {
    ...options,
    getNodeKey: (node: Node) => {
      const key = keyOf(node);
      if (indexing) {
        if (node === to) {
          indexing = false;
        } else if (key) {
          const before = live.size;
          if (live.set(key, node).size === before && stopAtRepeat) throw REPEATED;
          if (node.parentNode) parentOf.set(node, node.parentNode);
        }
        return key;
      }
      if (!key || kept.size === 0) return key;
      const owner = live.get(key);
      return owner && owner !== node && isKept(owner) ? undefined : key;
    },
    onBeforeElUpdated: (fromEl: HTMLElement, toEl: HTMLElement) => {
      const update = options.onBeforeElUpdated?.(fromEl, toEl) ?? true;
      if (update === false && fromEl.firstElementChild) kept.add(fromEl);
      return update;
    },
    onBeforeNodeDiscarded: (node: Node) => {
      lostPlace ||= movedDeeper(node); // it moved, and goes after all
      return true;
    },
  });
  for (const node of parentOf.keys()) {
    if (lostPlace || movedDeeper(node)) throw LOST_PLACE;
  }
  return morphed;
}
