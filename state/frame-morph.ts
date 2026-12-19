import morphdom from "morphdom";
import { KEY_ATTRIBUTES } from "../utils/node-key";

/**
 * An element that holds live rows, or holds an element that does: the live one
 * and, as the map key in `Frames`, its copy in the rebuilt HTML.
 */
export interface Frame {
  live: Element;
  /** The first and last live row of each range here, by placeholder. */
  rows: Map<Node, { first: ChildNode; last: ChildNode }>;
  /** Its rows are all it has, so there is nothing beside them to update. */
  rowsOnly: boolean;
}

export type Frames = Map<Node, Frame>;

/** Everything that can have a morph key: see getNodeKey in updateDOM. */
const KEYED = [...KEY_ATTRIBUTES.map((attr) => `[${attr}]`), "input", "textarea"].join(",");

/**
 * Plan how to bring the live page to the state of the rebuilt HTML without
 * touching the rows in `frames`. Returns the work to do, or undefined if the
 * page has to be compared in full. Planning changes nothing.
 *
 * morphdom can't do this alone: it has no way to leave a run of siblings as
 * they are, and it moves them when the number of elements before them changes.
 * So the children of each frame are paired here, in order, between the same
 * rows. morphdom then runs inside each pair and never sees the rows.
 *
 * Because each morphdom run sees only its own pair, an element with a key that
 * moves from one to another would be made anew and lose what the user typed.
 * Such an update is compared in full.
 */
export function planFrames(
  wrapper: Element,
  newWrapper: Element,
  frames: Frames,
  options: any
): (() => void) | undefined {
  const pairs = new Map<Node, ChildNode>();
  const unpaired: ChildNode[] = [];
  const owners = new Map<string, Set<ChildNode>>();
  const rebuilt: ChildNode[] = [];

  for (const [to, frame] of frames) {
    if (frame.rowsOnly) continue;
    const live = splitLive(frame, frames);
    const wanted = splitRebuilt(to, frame, frames);
    if (live.fixed.length !== wanted.fixed.length) return undefined;
    if (!wanted.fixed.every((n, i) => n === live.fixed[i])) return undefined;

    wanted.gaps.forEach((gap, i) => {
      pairInOrder(live.gaps[i], gap, pairs, options);
      rebuilt.push(...gap);
    });
    const used = new Set(pairs.values());
    for (const n of live.gaps.flat()) {
      if (!used.has(n)) unpaired.push(n);
      for (const key of keysIn(n, options)) {
        let of = owners.get(key);
        if (!of) owners.set(key, (of = new Set()));
        of.add(n);
      }
    }
  }
  for (const to of rebuilt) {
    for (const key of keysIn(to, options)) {
      const of = owners.get(key);
      if (of && !of.has(pairs.get(to)!)) return undefined;
    }
  }

  return () => {
    for (const n of unpaired) discard(n, options);
    updateChildren(frames.get(newWrapper)!, newWrapper, frames, pairs, options);
  };
}

/**
 * The children of a live frame: those that stay (a range's first row, an inner
 * frame) and, around them, the gaps that the morph updates.
 */
function splitLive(frame: Frame, frames: Frames) {
  const lastRow = new Map<Node, ChildNode>();
  frame.rows.forEach(({ first, last }) => lastRow.set(first, last));
  const inner = new Set<Node>(Array.from(frames.values(), ({ live }) => live));
  const fixed: Node[] = [];
  const gaps: ChildNode[][] = [[]];
  for (let n = frame.live.firstChild; n; n = n.nextSibling) {
    if (lastRow.has(n) || inner.has(n)) {
      fixed.push(n);
      gaps.push([]);
      n = lastRow.get(n) ?? n;
    } else {
      gaps[gaps.length - 1].push(n);
    }
  }
  return { fixed, gaps };
}

/** The same for the rebuilt copy. `fixed` has the live node for each. */
function splitRebuilt(to: Node, frame: Frame, frames: Frames) {
  const fixed: Node[] = [];
  const gaps: ChildNode[][] = [[]];
  to.childNodes.forEach((n) => {
    const live = frame.rows.get(n)?.first ?? frames.get(n)?.live;
    if (live) {
      fixed.push(live);
      gaps.push([]);
    } else {
      gaps[gaps.length - 1].push(n);
    }
  });
  return { fixed, gaps };
}

/**
 * Pair each rebuilt node with the next live one of the same kind and key.
 * Pairs never cross, so no live node has to move.
 */
function pairInOrder(
  live: ChildNode[],
  wanted: ChildNode[],
  pairs: Map<Node, ChildNode>,
  options: any
): void {
  let next = 0;
  for (const to of wanted) {
    const key = options.getNodeKey(to);
    for (let i = next; i < live.length; i++) {
      if (live[i].nodeName === to.nodeName && options.getNodeKey(live[i]) === key) {
        pairs.set(to, live[i]);
        next = i + 1;
        break;
      }
    }
  }
}

function keysIn(node: ChildNode, options: any): string[] {
  if (node.nodeType !== Node.ELEMENT_NODE) return [];
  return [node, ...Array.from((node as Element).querySelectorAll(KEYED))]
    .map((el) => options.getNodeKey(el))
    .filter(Boolean);
}

/** Remove a node, with the hooks that morphdom runs: its own and its keyed ones. */
function discard(node: ChildNode, options: any): void {
  options.onBeforeNodeDiscarded(node);
  if (node.nodeType === Node.ELEMENT_NODE) {
    (node as Element).querySelectorAll(KEYED).forEach((el) => {
      if (options.getNodeKey(el)) options.onBeforeNodeDiscarded(el);
    });
  }
  node.remove();
}

function updateChildren(
  frame: Frame,
  toParent: Node,
  frames: Frames,
  pairs: Map<Node, ChildNode>,
  options: any
): void {
  if (frame.rowsOnly) return;
  let before: ChildNode | null = null;
  for (const to of Array.from(toParent.childNodes)) {
    const rows = frame.rows.get(to);
    const inner = frames.get(to);
    const from = pairs.get(to);
    if (rows) {
      before = rows.last;
    } else if (inner) {
      updateFrame(inner, to as Element, frames, pairs, options);
      before = inner.live;
    } else if (from) {
      if (from.nodeType === Node.ELEMENT_NODE) {
        morphdom(from, to, { ...options, childrenOnly: false });
      } else if (from.nodeValue !== to.nodeValue) {
        from.nodeValue = to.nodeValue;
      }
      before = from;
    } else {
      frame.live.insertBefore(to, before ? before.nextSibling : frame.live.firstChild);
      options.onNodeAdded(to);
      if (to.nodeType === Node.ELEMENT_NODE) {
        (to as Element).querySelectorAll("*").forEach((el) => options.onNodeAdded(el));
      }
      before = to;
    }
  }
}

/** What morphdom does for an element, without a walk over the rows in it. */
function updateFrame(
  frame: Frame,
  to: Element,
  frames: Frames,
  pairs: Map<Node, ChildNode>,
  options: any
): void {
  const { live } = frame;
  if (options.onBeforeElUpdated(live, to) === false) return;
  for (const { namespaceURI: ns, localName, name, value } of Array.from(to.attributes)) {
    if (live.getAttributeNS(ns, localName) === value) continue;
    if (ns) live.setAttributeNS(ns, name, value);
    else live.setAttribute(name, value);
  }
  for (const { namespaceURI: ns, localName } of Array.from(live.attributes)) {
    if (!to.hasAttributeNS(ns, localName)) live.removeAttributeNS(ns, localName);
  }
  options.onElUpdated(live);
  updateChildren(frame, to, frames, pairs, options);
}
