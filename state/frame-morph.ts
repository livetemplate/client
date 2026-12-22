import { KEY_ATTRIBUTES } from "../utils/node-key";
import { morphByKey } from "../utils/repeated-keys";
import { keepChoice, unpickDefault } from "../utils/select-choice";

/**
 * An element that holds live rows, or holds an element that does: the live one
 * and, as the map key in `Frames`, its copy in the rebuilt HTML.
 */
export interface Frame {
  live: Element;
  /** The first and last live row of each range here, by placeholder. */
  rows: Map<Node, { first: ChildNode; last: ChildNode }>;
}

export type Frames = Map<Node, Frame>;

/** Everything that can have a morph key: see getNodeKey in updateDOM. */
const KEYED = [...KEY_ATTRIBUTES.map((attr) => `[${attr}]`), "input", "textarea"].join(",");

/** What can change or ask in an element that looks the same: see updateDOM. */
const NEEDS_A_LOOK = "[data-lvt-force-update],[lvt-guard],input,textarea,select";

function needsALook(n: ChildNode): boolean {
  if (n.nodeType !== Node.ELEMENT_NODE) return false;
  const el = n as Element;
  return el.matches(NEEDS_A_LOOK) || within(n, NEEDS_A_LOOK).length > 0;
}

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
 * Such an update is compared in full, and so is one with the same key twice in
 * what changes: morphdom needs a key to name one element.
 */
export function planFrames(
  wrapper: Element,
  newWrapper: Element,
  frames: Frames,
  options: any
): (() => void) | undefined {
  const pairs = new Map<Node, ChildNode>();
  const same = new Set<Node>();
  const unpaired = new Map<Frame, ChildNode[]>();
  const owners = new Map<string, ChildNode>();
  const rebuilt: ChildNode[] = [];

  for (const [to, frame] of frames) {
    const live = splitLive(frame, frames);
    const wanted = splitRebuilt(to, frame, frames);
    if (live.fixed.length !== wanted.fixed.length) return undefined;
    if (!wanted.fixed.every((n, i) => n === live.fixed[i])) return undefined;

    const changed: ChildNode[] = [];
    const gone: ChildNode[] = [];
    const simple = (to as Element).querySelector(NEEDS_A_LOOK) === null;
    wanted.gaps.forEach((gap, i) => {
      // Most children look the same as before: pair those from both ends first.
      const isSame = (a: ChildNode | undefined, b: ChildNode | undefined): boolean => {
        if (!a || !b || !a.isEqualNode(b) || (!simple && needsALook(b))) return false;
        pairs.set(b, a);
        same.add(b);
        return true;
      };
      const from = live.gaps[i];
      let start = 0;
      while (isSame(from[start], gap[start])) start++;
      let end = 0;
      const most = Math.min(from.length, gap.length) - start;
      while (end < most && isSame(from[from.length - 1 - end], gap[gap.length - 1 - end])) end++;
      const liveRest = from.slice(start, from.length - end);
      const wantedRest = gap.slice(start, gap.length - end);
      const used = pairInOrder(liveRest, wantedRest, pairs, options);
      for (const n of liveRest) {
        changed.push(n);
        if (!used.has(n)) gone.push(n);
      }
      for (const n of wantedRest) rebuilt.push(n);
    });
    unpaired.set(frame, gone);
    for (const n of changed) {
      for (const key of keysIn(n, options)) {
        if (owners.has(key)) return undefined;
        owners.set(key, n);
      }
    }
  }
  const wantedKeys = new Set<string>();
  for (const to of rebuilt) {
    for (const key of keysIn(to, options)) {
      if (wantedKeys.has(key)) return undefined;
      wantedKeys.add(key);
      const owner = owners.get(key);
      if (owner && owner !== pairs.get(to)) return undefined;
    }
  }

  const plan = { frames, pairs, same, unpaired, options: { ...options, childrenOnly: false } };
  return () => updateChildren(frames.get(newWrapper)!, newWrapper, plan);
}

interface Plan {
  frames: Frames;
  /** The live node for each rebuilt node beside the rows, if it has one. */
  pairs: Map<Node, ChildNode>;
  /** The rebuilt nodes whose live node needs no update. */
  same: Set<Node>;
  /** The live nodes that go. */
  unpaired: Map<Frame, ChildNode[]>;
  options: any;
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
 * Pairs never cross, so no live node has to move. Returns the live nodes used.
 */
function pairInOrder(
  live: ChildNode[],
  wanted: ChildNode[],
  pairs: Map<Node, ChildNode>,
  options: any
): Set<ChildNode> {
  const used = new Set<ChildNode>();
  const kind = (n: ChildNode) => `${n.nodeName} ${options.getNodeKey(n) ?? ""}`;
  const places = new Map<string, number[]>();
  for (let i = live.length - 1; i >= 0; i--) {
    const k = kind(live[i]);
    const at = places.get(k);
    if (at) at.push(i);
    else places.set(k, [i]);
  }
  let next = 0;
  for (const to of wanted) {
    const at = places.get(kind(to)); // the first place is last
    while (at && at.length > 0 && at[at.length - 1] < next) at.pop();
    const i = at?.pop();
    if (i === undefined) continue;
    pairs.set(to, live[i]);
    used.add(live[i]);
    next = i + 1;
  }
  return used;
}

/** The descendants that match. Most rows are leaves, which need no query. */
function within(node: ChildNode, selector: string): Element[] {
  const el = node as Element;
  return el.firstElementChild ? Array.from(el.querySelectorAll(selector)) : [];
}

function keysIn(node: ChildNode, options: any): string[] {
  const keys: string[] = [];
  const own = options.getNodeKey(node);
  if (own) keys.push(own);
  for (const el of within(node, KEYED)) {
    const key = options.getNodeKey(el);
    if (key) keys.push(key);
  }
  return keys;
}

/** Remove a node, with the hooks that morphdom runs: its own and its keyed ones. */
function discard(node: ChildNode, options: any): void {
  options.onBeforeNodeDiscarded(node);
  for (const el of within(node, KEYED)) {
    if (options.getNodeKey(el)) options.onBeforeNodeDiscarded(el);
  }
  node.remove();
}

function updateChildren(frame: Frame, toParent: Node, plan: Plan): void {
  const { frames, pairs, same, unpaired, options } = plan;
  for (const n of unpaired.get(frame) ?? []) discard(n, options);
  let before: ChildNode | null = null;
  for (const to of Array.from(toParent.childNodes)) {
    const rows = frame.rows.get(to);
    const inner = frames.get(to);
    const from = pairs.get(to);
    if (rows) {
      before = rows.last;
    } else if (inner) {
      updateFrame(inner, to as Element, plan);
      before = inner.live;
    } else if (from && same.has(to)) {
      before = from;
    } else if (from) {
      if (from.nodeType === Node.ELEMENT_NODE) {
        morphByKey(from as Element, to as Element, options);
      } else if (from.nodeValue !== to.nodeValue) {
        from.nodeValue = to.nodeValue;
      }
      before = from;
    } else {
      frame.live.insertBefore(to, before ? before.nextSibling : frame.live.firstChild);
      options.onNodeAdded(to);
      for (const el of within(to, "*")) options.onNodeAdded(el);
      before = to;
    }
  }
}

/** What morphdom does for an element, without a walk over the rows in it. */
function updateFrame(frame: Frame, to: Element, plan: Plan): void {
  const { live } = frame;
  const { options } = plan;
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
  const select = live.closest("select");
  if (to instanceof HTMLSelectElement && !to.multiple) unpickDefault(to);
  keepChoice(select, () => updateChildren(frame, to, plan));
}
