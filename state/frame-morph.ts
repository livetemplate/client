import { controlKey, countControlKeys } from "../utils/control-key";
import type { NodeKeys } from "../utils/node-key";
import {
  findAll, findFrom, firstOf, insertBefore, isElement, isEqual, matches, nextOf, nodesIn, removeNode,
} from "../utils/read-node";
import { Pairing } from "./pairing";
import { patchElement, writeElement } from "./patch";
import { FIELDS, LOOK_INSIDE, type PageBefore } from "./patch-plan";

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

/** What can change or ask in an element that looks the same: see PageHooks. */
const NEEDS_A_LOOK = `[lvt-guard],${LOOK_INSIDE}`;

/**
 * Plan how to bring the live page to the state of the rebuilt HTML without
 * touching the rows in `frames`. Returns the work to do, or undefined if the
 * page has to be compared in full. Planning changes nothing.
 *
 * The children of each frame are paired here, in order, between the same rows.
 * Patch then runs inside each pair and never sees the rows.
 *
 * Because each run sees only its own pair, an element with a key that moves from
 * one to another would be made anew and lose what the user typed. Such an update
 * is compared in full, and so is one with the same key twice in what changes.
 */
export function planFrames(
  wrapper: Element,
  newWrapper: Element,
  frames: Frames,
  page: PageBefore
): (() => void) | undefined {
  const { keys } = page.memory;
  const pairing = new Pairing(keys);
  // It reads all fields of the page, and most updates change no field beside the rows.
  let controls: Map<string, number> | undefined;
  const isOnlyOne = (key: string) => (controls ??= countControlKeys(keys, wrapper, newWrapper)).get(key) === 1;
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
    const simple = findAll(to as Element, NEEDS_A_LOOK).length === 0;
    wanted.gaps.forEach((gap, i) => {
      // Most children look the same as before: pair those from both ends first.
      const isSame = (a: ChildNode | undefined, b: ChildNode | undefined): boolean => {
        if (!a || !b || !isEqual(a, b) || page.needsALook(a)) return false;
        if (!simple && isElement(b) && findFrom(b, NEEDS_A_LOOK).length > 0) return false;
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
      const used = pairInOrder(liveRest, wantedRest, pairs, pairing);
      for (const n of liveRest) {
        changed.push(n);
        if (!used.has(n)) gone.push(n);
      }
      for (const n of wantedRest) rebuilt.push(n);
    });
    unpaired.set(frame, gone);
    for (const n of changed) {
      for (const key of keysIn(n, keys, isOnlyOne)) {
        if (owners.has(key)) return undefined;
        owners.set(key, n);
      }
    }
  }
  const wantedKeys = new Set<string>();
  for (const to of rebuilt) {
    for (const key of keysIn(to, keys, isOnlyOne)) {
      if (wantedKeys.has(key)) return undefined;
      wantedKeys.add(key);
      const owner = owners.get(key);
      if (owner && owner !== pairs.get(to)) return undefined;
    }
  }

  const plan = { frames, pairs, same, unpaired, page };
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
  page: PageBefore;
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
  for (let n = firstOf(frame.live); n; n = nextOf(n)) {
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
  nodesIn(to).forEach((n) => {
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
  pairing: Pairing
): Set<ChildNode> {
  const used = new Set<ChildNode>();
  const kind = (n: ChildNode) => `${n.nodeName} ${n instanceof Element ? pairing.keyOf(n) ?? "" : ""}`;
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

/** The keys of a node and of what is in it. The name of a field is one if the page has it one time. */
function keysIn(node: ChildNode, keys: NodeKeys, isOnlyOne: (control: string) => boolean): string[] {
  const keyOf = (el: Element): string | undefined => {
    const key = keys.of(el);
    if (key) return key;
    const control = controlKey(el, keys);
    return control && isOnlyOne(control) ? control : undefined;
  };
  const els = isElement(node) ? findFrom(node, `${keys.selector},input,textarea`) : [];
  return els.map(keyOf).filter((key): key is string => key !== undefined);
}

function updateChildren(frame: Frame, toParent: Node, plan: Plan): void {
  const { frames, pairs, same, unpaired, page } = plan;
  unpaired.get(frame)?.forEach(removeNode);
  let before: ChildNode | null = null;
  for (const to of nodesIn(toParent)) {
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
      before = from;
      if (from instanceof Element) before = patchElement(from, to as Element, page);
      else if (from.nodeValue !== to.nodeValue) from.nodeValue = to.nodeValue;
    } else {
      insertBefore(frame.live, to, before ? nextOf(before) : firstOf(frame.live));
      if (to instanceof Element) page.hooks.added(to);
      before = to;
    }
  }
}

/** What Patch does for one element, without a walk over the rows in it. */
function updateFrame(frame: Frame, to: Element, plan: Plan): void {
  const { live } = frame;
  const { hooks, memory } = plan.page;
  const refused = !hooks.guard(live, () => to);
  if (!refused) {
    hooks.own(live, to);
    memory.took(live);
  }
  const change = { live, to, refused, differs: true, field: matches(to, FIELDS) };
  writeElement(change, plan.page, () => updateChildren(frame, to, plan));
}
